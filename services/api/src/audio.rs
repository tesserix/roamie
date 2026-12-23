use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use ort::{session::Session, value::Tensor};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::error::{Error, Result};

const MAX_ENCODED_BYTES: usize = 2 * 1024 * 1024;
const MAX_PCM_BYTES: usize = 60 * 16000 * 2;
const DECODE_TIMEOUT: Duration = Duration::from_secs(16);

pub struct Gate {
    slots: Arc<Semaphore>,
}

impl Gate {
    pub fn new() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(2)),
        }
    }

    pub async fn verify(&self, audio: &mut crate::talk::Audio, platform: bool) -> Result<()> {
        if audio.data.len() > MAX_ENCODED_BYTES * 4 / 3 + 4 {
            return Err(invalid_audio());
        }
        let data = base64::engine::general_purpose::STANDARD
            .decode(&audio.data)
            .map_err(|_| invalid_audio())?;
        if data.is_empty() || data.len() > MAX_ENCODED_BYTES {
            return Err(invalid_audio());
        }
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::Unavailable("Speech detection"))?;
        let samples = decode_with_timeout(decode(data)).await?;
        let (_slot, samples) = tokio::task::spawn_blocking(move || {
            if !has_speech(&samples)? {
                return Err(Error::NoSpeech);
            }
            Ok((slot, samples))
        })
        .await
        .map_err(|_| Error::Unavailable("Speech detection"))??;
        if platform {
            // Encode only the validated mono samples, never the original file or metadata.
            let pcm = samples.into_iter().flat_map(i16::to_le_bytes).collect();
            let mp3 = tokio::time::timeout(
                Duration::from_secs(10),
                transcode(
                    pcm,
                    &[
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-f",
                        "s16le",
                        "-ar",
                        "16000",
                        "-ac",
                        "1",
                        "-i",
                        "pipe:0",
                        "-codec:a",
                        "libmp3lame",
                        "-b:a",
                        "32k",
                        "-f",
                        "mp3",
                        "pipe:1",
                    ],
                    270_000,
                ),
            )
            .await
            .map_err(|_| Error::Unavailable("Speech encoding"))??;
            audio.data = base64::engine::general_purpose::STANDARD.encode(mp3);
            audio.mime_type = "audio/mpeg".into();
        }
        Ok(())
    }
}

pub fn check_runtime() -> Result<()> {
    has_speech(&[0; 1536]).map(|_| ())
}

fn invalid_audio() -> Error {
    Error::Invalid("Use a valid audio recording shorter than one minute.".into())
}

async fn decode_with_timeout(
    decoder: impl std::future::Future<Output = Result<Vec<i16>>>,
) -> Result<Vec<i16>> {
    tokio::time::timeout(DECODE_TIMEOUT, decoder)
        .await
        .map_err(|_| {
            tracing::warn!(
                timeout_seconds = DECODE_TIMEOUT.as_secs(),
                "audio decoding timed out"
            );
            Error::Unavailable("Speech detection")
        })?
}

// RoamieCapture already writes mono 16 kHz signed 16-bit PCM on both platforms.
// Only this exact layout can skip the external decoder. VAD and MP3 encoding still run.
fn native_pcm(data: &[u8]) -> Option<Vec<i16>> {
    let pcm = data.get(44..)?;
    if pcm.is_empty()
        || pcm.len() > MAX_PCM_BYTES
        || pcm.len() % 2 != 0
        || &data[..4] != b"RIFF"
        || data[4..8] != ((data.len() - 8) as u32).to_le_bytes()
        || &data[8..20] != b"WAVEfmt \x10\0\0\0"
        || data[20..24] != [1, 0, 1, 0]
        || data[24..28] != 16000_u32.to_le_bytes()
        || data[28..32] != 32000_u32.to_le_bytes()
        || data[32..36] != [2, 0, 16, 0]
        || &data[36..40] != b"data"
        || data[40..44] != (pcm.len() as u32).to_le_bytes()
    {
        return None;
    }
    Some(samples_from_pcm(pcm))
}

fn samples_from_pcm(bytes: &[u8]) -> Vec<i16> {
    bytes
        .chunks_exact(2)
        .map(|v| i16::from_le_bytes([v[0], v[1]]))
        .collect()
}

async fn decode(data: Vec<u8>) -> Result<Vec<i16>> {
    if let Some(samples) = native_pcm(&data) {
        return Ok(samples);
    }
    let bytes = transcode(
        data,
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "pipe",
            "-i",
            "pipe:0",
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-t",
            "61",
            "-f",
            "s16le",
            "pipe:1",
        ],
        MAX_PCM_BYTES,
    )
    .await?;
    if bytes.len() % 2 != 0 {
        return Err(invalid_audio());
    }
    Ok(samples_from_pcm(&bytes))
}

async fn transcode(data: Vec<u8>, args: &[&str], limit: usize) -> Result<Vec<u8>> {
    let mut child = Command::new("ffmpeg")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Error::Unavailable("Speech detection"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or(Error::Unavailable("Speech detection"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or(Error::Unavailable("Speech detection"))?;
    let write = async {
        stdin.write_all(&data).await.map_err(|_| invalid_audio())?;
        drop(stdin);
        Ok::<_, Error>(())
    };
    let read = async {
        let mut bytes = Vec::new();
        stdout
            .take((limit + 2) as u64)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| invalid_audio())?;
        if bytes.len() > limit {
            return Err(invalid_audio());
        }
        Ok::<_, Error>(bytes)
    };
    let (_, bytes) = tokio::try_join!(write, read)?;
    let status = child.wait().await.map_err(|_| invalid_audio())?;
    if !status.success() || bytes.is_empty() {
        return Err(invalid_audio());
    }
    Ok(bytes)
}

fn has_speech(samples: &[i16]) -> Result<bool> {
    let unavailable = |_| Error::Unavailable("Speech detection");
    let mut session = Session::builder()
        .map_err(unavailable)?
        .with_intra_threads(1)
        .map_err(unavailable)?
        .with_inter_threads(1)
        .map_err(unavailable)?
        .commit_from_memory(include_bytes!("../models/silero-vad-v6.2.onnx"))
        .map_err(unavailable)?;
    let mut state = vec![0_f32; 256];
    let mut context = vec![0_f32; 64];
    let mut consecutive = 0;
    for frame in samples.chunks(512) {
        let mut input = context.clone();
        input.extend(frame.iter().map(|sample| *sample as f32 / 32768.0));
        input.resize(576, 0.0);
        context.copy_from_slice(&input[512..576]);
        let outputs = session.run(ort::inputs![
            "input" => Tensor::from_array(([1, 576], input)).map_err(unavailable)?,
            "state" => Tensor::from_array(([2, 1, 128], state)).map_err(unavailable)?,
            "sr" => Tensor::from_array((Vec::<usize>::new(), vec![16000_i64])).map_err(unavailable)?,
        ]).map_err(unavailable)?;
        let (_, next_state) = outputs
            .get("stateN")
            .ok_or(Error::Unavailable("Speech detection"))?
            .try_extract_tensor::<f32>()
            .map_err(unavailable)?;
        state = next_state.to_vec();
        let (_, probability) = outputs
            .get("output")
            .ok_or(Error::Unavailable("Speech detection"))?
            .try_extract_tensor::<f32>()
            .map_err(unavailable)?;
        if probability.first().copied().unwrap_or(0.0) >= 0.5 {
            consecutive += 1;
            if consecutive >= 3 {
                return Ok(true);
            }
        } else {
            consecutive = 0;
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_pcm_is_limited_to_exact_native_wav_layout() {
        let mut file = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x04\0\0\0\x01\0\xff\xff".to_vec();
        assert_eq!(native_pcm(&file), Some(vec![1, -1]));
        for index in 0..44 {
            file[index] ^= 1;
            assert!(native_pcm(&file).is_none());
            file[index] ^= 1;
        }
        assert!(native_pcm(&file[..43]).is_none());
        file.push(0);
        assert!(native_pcm(&file).is_none());
    }

    #[tokio::test]
    #[cfg(media_tests)]
    async fn mobile_recordings_become_bounded_mp3_for_vertex() {
        for data in [
            include_bytes!("../testdata/speech-en.m4a").as_slice(),
            include_bytes!("../testdata/speech-hi.m4a").as_slice(),
        ] {
            let mut audio = crate::talk::Audio {
                mime_type: "audio/mp4".into(),
                data: base64::engine::general_purpose::STANDARD.encode(data),
            };
            Gate::new().verify(&mut audio, true).await.unwrap();
            assert!(audio.data.starts_with("SUQz") && audio.data.len() < 360_001);
            assert_eq!(audio.mime_type, "audio/mpeg");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn slow_decoder_finishes_instead_of_interrupting_a_conversation() {
        let samples = decode_with_timeout(async {
            tokio::time::sleep(Duration::from_secs(13)).await;
            Ok(vec![120, -120])
        })
        .await
        .expect("valid decoded speech");
        assert_eq!(samples, vec![120, -120]);
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_decoder_is_cancelled_after_sixteen_seconds() {
        let started = tokio::time::Instant::now();
        let result = decode_with_timeout(std::future::pending()).await;
        assert!(matches!(
            result,
            Err(Error::Unavailable("Speech detection"))
        ));
        assert_eq!(started.elapsed(), Duration::from_secs(16));
    }

    #[tokio::test]
    async fn invalid_audio_is_rejected_without_waiting_for_the_deadline() {
        let result = decode_with_timeout(std::future::ready(Err(invalid_audio()))).await;
        assert!(matches!(result, Err(Error::Invalid(_))));
    }
}
