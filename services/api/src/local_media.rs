use crate::error::{Error, Result};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

pub async fn run(args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
    let unavailable = |_| Error::Unavailable("Local media processor");
    let task = async {
        let mut child = Command::new("/usr/local/bin/python")
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("OCR_LANGS", "eng+hin+jpn+tha")
            .args(["-I", "/app/local_media.py"])
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(unavailable)?;
        child
            .stdin
            .take()
            .ok_or(Error::Unavailable("Media input"))?
            .write_all(input)
            .await
            .map_err(unavailable)?;
        let out = child.wait_with_output().await.map_err(unavailable)?;
        if !out.status.success() || out.stdout.is_empty() {
            return Err(if args[0] == "ocr" {
                Error::Unreadable
            } else {
                Error::Invalid("Choose a supported voice or use a shorter phrase.".into())
            });
        }
        Ok(out.stdout)
    };
    tokio::time::timeout(Duration::from_secs(18), task)
        .await
        .map_err(|_| Error::Unavailable("Media processing deadline"))?
}
