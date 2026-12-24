//! Optional travel terminology. Only checked-in words may become prompt context.
use crate::{cache, lang::Lang, phrasebook};
use aws_sigv4::{
    http_request::{sign, SignableBody, SignableRequest, SigningSettings},
    sign::v4,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgPool;
use std::{
    collections::BTreeMap,
    sync::LazyLock,
    time::{Duration, SystemTime},
};

const MODEL: &str =
    "intfloat/multilingual-e5-small@614241f622f53c4eeff9890bdc4f31cfecc418b3:mean-v1";
const URL: &str = concat!(
    "https://lambda.ap-south-1.amazonaws.com/2015-03-31/functions/",
    "roamie-production-embeddings/invocations"
);
type Terms = BTreeMap<String, Vec<String>>;
static CATALOGUE: LazyLock<BTreeMap<String, Terms>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("glossary.json")).expect("checked-in glossary")
});

fn matches(text: &str, language: &str, words: &[String]) -> bool {
    words.iter().any(|word| {
        let term = word.to_lowercase();
        text.match_indices(&term).any(|(at, _)| {
            matches!(language, "zh" | "ja" | "th" | "hi")
                || (!text[..at].ends_with(char::is_alphanumeric)
                    && !text[at + term.len()..].starts_with(char::is_alphanumeric))
        })
    })
}

pub fn eligible(from: &Lang, to: &Lang, text: &str) -> bool {
    if from == to || text.chars().count() > 512 || text.contains('@') || phrasebook::sensitive(text)
    {
        return false;
    }
    let text = phrasebook::normalise(text).to_lowercase();
    CATALOGUE.values().any(|terms| {
        terms.contains_key(to.as_str())
            && terms
                .get(from.as_str())
                .is_some_and(|words| matches(&text, from.as_str(), words))
    })
}

pub fn hint(from: &Lang, to: &Lang, text: &str, ids: &[String]) -> Option<String> {
    let text = phrasebook::normalise(text).to_lowercase();
    ids.iter().find_map(|id| {
        let terms = CATALOGUE.get(id)?;
        let words = terms.get(from.as_str())?;
        if !matches(&text, from.as_str(), words) {
            return None;
        }
        let src = words.first()?;
        let dst = terms.get(to.as_str())?.first()?;
        Some(format!(
            "Optional public travel glossary: {src} = {dst}. Use only if this exact sense fits. \
             Translate the entire input, preserving negation, quantities and intent. \
             Never add missing details."
        ))
    })
}

#[derive(Deserialize)]
struct Answer {
    model: String,
    embedding: Vec<f32>,
}
impl Answer {
    fn validated(self) -> Option<Vec<f32>> {
        let norm = self.embedding.iter().map(|x| x * x).sum::<f32>();
        (self.model == MODEL && self.embedding.len() == 384 && (norm - 1.0).abs() < 0.001)
            .then_some(self.embedding)
    }
}

pub struct Retriever {
    http: reqwest::Client,
    vectors: cache::Recent<Vec<f32>>,
}

impl Retriever {
    pub fn new() -> reqwest::Result<Self> {
        Ok(Self {
            http: reqwest::Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            vectors: cache::Recent::default(),
        })
    }

    async fn encode(&self, text: &str) -> Option<Vec<f32>> {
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
        let body = serde_json::to_vec(&json!({"kind":"query","text":text})).ok()?;
        let signable =
            SignableRequest::new("POST", URL, std::iter::empty(), SignableBody::Bytes(&body))
                .ok()?;
        let (instructions, _) = sign(signable, &params).ok()?.into_parts();
        let mut req = self
            .http
            .post(URL)
            .header("content-type", "application/json")
            .body(body);
        for (name, value) in instructions.headers() {
            req = req.header(name, value);
        }
        let mut response = req.send().await.ok()?;
        if !response.status().is_success()
            || response.headers().contains_key("x-amz-function-error")
        {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 16384 {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice::<Answer>(&bytes).ok()?.validated()
    }

    pub async fn lookup(
        &self,
        pool: &PgPool,
        owner: &str,
        from: &Lang,
        to: &Lang,
        text: &str,
    ) -> Option<String> {
        if !eligible(from, to, text) {
            return None;
        }
        let start = std::time::Instant::now();
        let result = tokio::time::timeout(Duration::from_millis(450), async {
            let key = cache::key(owner, &json!([from, text]));
            let vector = self
                .vectors
                .get_or_try_insert(key, async { self.encode(text).await.ok_or(()) })
                .await
                .ok()?;
            let ids: Vec<String> = sqlx::query_scalar(
                "SELECT reference_id FROM retrieval.similar_phrases($1,$2,$3::real[])",
            )
            .bind(from.as_str())
            .bind(to.as_str())
            .bind(vector)
            .fetch_all(pool)
            .await
            .ok()?;
            hint(from, to, text, &ids)
        })
        .await;
        tracing::info!(
            matched = matches!(result, Ok(Some(_))),
            timeout = result.is_err(),
            elapsed_ms = start.elapsed().as_millis() as u64,
            "public glossary lookup"
        );
        result.ok().flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incompatible_vectors_never_reach_the_index() {
        let mut unit = vec![0.0; 384];
        unit[1] = 1.0;
        let check = |model: &str, embedding: Vec<f32>| {
            Answer {
                model: model.to_owned(),
                embedding,
            }
            .validated()
            .is_some()
        };
        assert!(check(MODEL, unit.clone()));
        assert!(!check("different", unit));
        assert!(!check(MODEL, vec![1.0]));
        assert!(!check(MODEL, vec![0.0; 384]));
        assert!(!check(MODEL, vec![f32::NAN; 384]));
    }

    #[test]
    fn catalogue_covers_the_approved_directions() {
        let mut tested = 0;
        for (id, terms) in CATALOGUE.iter() {
            for (source, words) in terms {
                for (target, translations) in terms {
                    if source == target {
                        continue;
                    }
                    let src = Lang::parse(source).unwrap();
                    let dst = Lang::parse(target).unwrap();
                    assert!(eligible(&src, &dst, &words[0]));
                    assert!(hint(&src, &dst, &words[0], std::slice::from_ref(id))
                        .unwrap()
                        .contains(&translations[0]));
                    tested += 1;
                }
            }
        }
        assert_eq!(tested, 448);
    }
}
