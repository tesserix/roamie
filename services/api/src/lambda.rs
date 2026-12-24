use aws_sigv4::{
    http_request::{sign, SignableBody, SignableRequest, SigningSettings},
    sign::v4,
};
use std::time::SystemTime;

pub async fn invoke(
    http: &reqwest::Client,
    url: &str,
    body: Vec<u8>,
    limit: usize,
) -> Option<Vec<u8>> {
    let identity = aws_credential_types::Credentials::new(
        std::env::var("AWS_ACCESS_KEY_ID").ok()?,
        std::env::var("AWS_SECRET_ACCESS_KEY").ok()?,
        Some(std::env::var("AWS_SESSION_TOKEN").ok()?),
        None,
        "Lambda",
    )
    .into();
    let params = v4::SigningParams::builder()
        .identity(&identity)
        .region("ap-south-1")
        .name("lambda")
        .time(SystemTime::now())
        .settings(SigningSettings::default())
        .build()
        .ok()?
        .into();
    let signable =
        SignableRequest::new("POST", url, std::iter::empty(), SignableBody::Bytes(&body)).ok()?;
    let (instructions, _) = sign(signable, &params).ok()?.into_parts();
    let mut req = http
        .post(url)
        .header("content-type", "application/json")
        .body(body);
    for (name, value) in instructions.headers() {
        req = req.header(name, value);
    }
    let mut response = req.send().await.ok()?;
    if !response.status().is_success() || response.headers().contains_key("x-amz-function-error") {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}
