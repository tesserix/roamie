pub struct Runtime {
    pub ai: bool,
    pub workers: bool,
    pub inline_video: bool,
}

impl Runtime {
    pub fn from_env() -> anyhow::Result<Self> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    fn from_lookup(input: impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let flag = |key: &str| match input(key).as_deref().unwrap_or("true") {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => anyhow::bail!("{key} must be true or false"),
        };
        let ai = flag("AI_ENABLED")?;
        anyhow::ensure!(
            ai || (input("ROAMIE_STAGE").as_deref() == Some("development")
                && input("AUTH_ENABLED").as_deref().unwrap_or("true") == "true"),
            "AI_ENABLED=false requires authenticated development stage"
        );
        Ok(Self {
            ai,
            workers: flag("RUN_WORKERS")?,
            // The synchronous Lambda path has a 29s deadline and a 6 MiB response limit.
            inline_video: input("AWS_LAMBDA_FUNCTION_NAME").is_none(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(values: &[(&str, &str)]) -> anyhow::Result<Runtime> {
        Runtime::from_lookup(|key| {
            values
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.to_string())
        })
    }

    #[test]
    fn existing_deployments_keep_ai_and_workers_enabled() {
        let runtime = config(&[]).unwrap();
        assert!(runtime.ai);
        assert!(runtime.workers);
        assert!(runtime.inline_video);
    }

    #[test]
    fn lambda_cannot_offer_inline_video_even_with_ffmpeg_installed() {
        let runtime = config(&[("AWS_LAMBDA_FUNCTION_NAME", "roamie-production-api")]).unwrap();
        assert!(!runtime.inline_video);
    }

    #[test]
    fn development_can_defer_ai_without_disabling_authentication() {
        let runtime = config(&[
            ("ROAMIE_STAGE", "development"),
            ("AI_ENABLED", "false"),
            ("RUN_WORKERS", "false"),
        ])
        .unwrap();
        assert!(!runtime.ai);
        assert!(!runtime.workers);
    }

    #[test]
    fn ai_cannot_be_disabled_outside_explicit_development() {
        for stage in ["", "production", "prod", "Development"] {
            assert!(config(&[("ROAMIE_STAGE", stage), ("AI_ENABLED", "false")]).is_err());
        }
        assert!(config(&[
            ("ROAMIE_STAGE", "development"),
            ("AI_ENABLED", "false"),
            ("AUTH_ENABLED", "false"),
        ])
        .is_err());
    }

    #[test]
    fn invalid_flags_fail_startup_instead_of_silently_disabling_features() {
        for key in ["AI_ENABLED", "RUN_WORKERS"] {
            for value in ["", "TRUE", "0", "yes"] {
                assert!(config(&[(key, value)]).is_err());
            }
        }
    }
}
