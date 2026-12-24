use std::sync::Arc;

use axum::{extract::State, Json};
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::{
    error::{Error, Result},
    lang::Lang,
    AppState,
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    text: String,
    language: Lang,
    #[serde(default)]
    voice: Voice,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Voice {
    #[default]
    Female,
    Male,
}

impl Voice {
    /// Gemini studio voices chosen for a calm, reassuring tone.
    pub fn studio_name(self) -> &'static str {
        match self {
            Voice::Female => "Sulafat",
            Voice::Male => "Algieba",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Audio {
    data: String,
    mime_type: &'static str,
}

pub async fn synthesize(
    State(state): State<Arc<AppState>>,
    Json(request): Json<Request>,
) -> Result<Json<Audio>> {
    if request.text.trim().is_empty() || request.text.chars().count() > 1000 {
        return Err(Error::Invalid(
            "Speak a short message of up to 1,000 characters.".into(),
        ));
    }
    let ai = state
        .ai
        .as_ref()
        .ok_or(Error::Unavailable("Speech playback"))?;
    render(ai, &request.text, &request.language, request.voice)
        .await
        .map(Json)
}

pub async fn render(
    ai: &crate::gemini::Gemini,
    text: &str,
    language: &Lang,
    voice: Voice,
) -> Result<Audio> {
    let response = ai.speech(text, language, voice).await?;
    let parts = response["candidates"][0]["content"]["parts"]
        .as_array()
        .ok_or(Error::Unavailable("Speech playback"))?;
    let inline = parts
        .iter()
        .find_map(|part| part.get("inlineData"))
        .ok_or(Error::Unavailable("Speech playback"))?;
    let data = inline["data"]
        .as_str()
        .ok_or(Error::Unavailable("Speech playback"))?;
    const MAX_AUDIO: usize = 2 * 1024 * 1024;
    if data.len() > MAX_AUDIO.div_ceil(3) * 4 {
        return Err(Error::Unavailable("Speech playback"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| Error::Unavailable("Speech playback"))?;
    let data = match inline["mimeType"].as_str() {
        Some("audio/wav")
            if (44..=MAX_AUDIO).contains(&bytes.len())
                && &bytes[..4] == b"RIFF"
                && &bytes[8..12] == b"WAVE" =>
        {
            data.to_owned()
        }
        // Vertex can return raw little-endian mono samples instead of a WAV.
        Some("audio/L16;codec=pcm;rate=24000")
            if !bytes.is_empty() && bytes.len() % 2 == 0 && bytes.len() <= MAX_AUDIO - 44 =>
        {
            let size = bytes.len() as u32;
            let mut wav = Vec::with_capacity(bytes.len() + 44);
            wav.extend_from_slice(b"RIFF");
            wav.extend_from_slice(&(36 + size).to_le_bytes());
            wav.extend_from_slice(b"WAVEfmt ");
            wav.extend_from_slice(&16_u32.to_le_bytes());
            wav.extend_from_slice(&1_u16.to_le_bytes());
            wav.extend_from_slice(&1_u16.to_le_bytes());
            wav.extend_from_slice(&24000_u32.to_le_bytes());
            wav.extend_from_slice(&48000_u32.to_le_bytes());
            wav.extend_from_slice(&2_u16.to_le_bytes());
            wav.extend_from_slice(&16_u16.to_le_bytes());
            wav.extend_from_slice(b"data");
            wav.extend_from_slice(&size.to_le_bytes());
            wav.extend_from_slice(&bytes);
            base64::engine::general_purpose::STANDARD.encode(wav)
        }
        _ => return Err(Error::Unavailable("Speech playback")),
    };

    Ok(Audio {
        data,
        mime_type: "audio/wav",
    })
}
