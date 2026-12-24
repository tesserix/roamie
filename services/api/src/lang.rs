use serde::{Deserialize, Serialize};

// Mirrors the mobile picker; a bare code can read as a word ("or") to a model.
const NAMES: &[(&str, &str)] = &[
    ("af", "Afrikaans"),
    ("ar", "Arabic"),
    ("be", "Belarusian"),
    ("bg", "Bulgarian"),
    ("bn", "Bengali"),
    ("ca", "Catalan"),
    ("cs", "Czech"),
    ("cy", "Welsh"),
    ("da", "Danish"),
    ("de", "German"),
    ("el", "Greek"),
    ("en", "English"),
    ("eo", "Esperanto"),
    ("es", "Spanish"),
    ("et", "Estonian"),
    ("fa", "Persian"),
    ("fi", "Finnish"),
    ("fil", "Filipino"),
    ("fr", "French"),
    ("ga", "Irish"),
    ("gl", "Galician"),
    ("gu", "Gujarati"),
    ("he", "Hebrew"),
    ("hi", "Hindi"),
    ("hr", "Croatian"),
    ("ht", "Haitian Creole"),
    ("hu", "Hungarian"),
    ("id", "Indonesian"),
    ("is", "Icelandic"),
    ("it", "Italian"),
    ("ja", "Japanese"),
    ("ka", "Georgian"),
    ("km", "Khmer"),
    ("kn", "Kannada"),
    ("ko", "Korean"),
    ("lo", "Lao"),
    ("lt", "Lithuanian"),
    ("lv", "Latvian"),
    ("mk", "Macedonian"),
    ("mr", "Marathi"),
    ("ms", "Malay"),
    ("mt", "Maltese"),
    ("my", "Burmese"),
    ("ne", "Nepali"),
    ("nl", "Dutch"),
    ("no", "Norwegian"),
    ("or", "Odia"),
    ("pl", "Polish"),
    ("pt", "Portuguese"),
    ("ro", "Romanian"),
    ("ru", "Russian"),
    ("si", "Sinhala"),
    ("sk", "Slovak"),
    ("sl", "Slovenian"),
    ("sq", "Albanian"),
    ("sv", "Swedish"),
    ("sw", "Swahili"),
    ("ta", "Tamil"),
    ("te", "Telugu"),
    ("th", "Thai"),
    ("tr", "Turkish"),
    ("uk", "Ukrainian"),
    ("ur", "Urdu"),
    ("vi", "Vietnamese"),
    ("zh", "Chinese"),
];

/// A primary BCP-47 language subtag, lowercased: `en`, `ja`, `zh`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String", into = "String")]
pub struct Lang(String);

impl Lang {
    pub fn parse(raw: &str) -> Option<Self> {
        let primary = raw.trim().split(['-', '_']).next()?.to_ascii_lowercase();
        // Use the mobile language picker codes for all providers and regional variants.
        let primary = match primary.as_str() {
            "tl" => "fil".to_owned(),
            "iw" => "he".to_owned(),
            "in" => "id".to_owned(),
            _ => primary,
        };
        let valid =
            (2..=3).contains(&primary.len()) && primary.bytes().all(|b| b.is_ascii_lowercase());
        valid.then_some(Self(primary))
    }

    pub fn label(&self) -> String {
        match NAMES.iter().find(|(code, _)| *code == self.0) {
            Some((code, name)) => format!("{name} ({code})"),
            None => self.0.clone(),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for Lang {
    type Error = String;

    fn try_from(raw: String) -> Result<Self, Self::Error> {
        Self::parse(&raw).ok_or_else(|| format!("invalid language code {raw:?}"))
    }
}

impl From<Lang> for String {
    fn from(lang: Lang) -> Self {
        lang.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_primary_subtag() {
        let cases = [
            ("en", Some("en")),
            ("en-AU", Some("en")),
            ("ZH_Hant", Some("zh")),
            ("fil", Some("fil")),
            ("tl-PH", Some("fil")),
            ("IW_il", Some("he")),
            ("in-ID", Some("id")),
            ("", None),
            ("e", None),
            ("english", None),
            ("1a", None),
        ];
        for (raw, want) in cases {
            assert_eq!(
                Lang::parse(raw).as_ref().map(Lang::as_str),
                want,
                "case {raw:?}"
            );
        }
    }

    #[test]
    fn labels_name_every_language_the_app_offers() {
        let picker = include_str!("../../../apps/mobile/src/lib/languages.ts");
        let offline = picker.split("OFFLINE_NAMES").nth(1).unwrap();
        let listed = picker.split("export const LANGUAGES").nth(1).unwrap();
        let entries = [listed, offline]
            .into_iter()
            .flat_map(|block| {
                block
                    .split('{')
                    .nth(1)
                    .unwrap()
                    .split('}')
                    .next()
                    .unwrap()
                    .split(',')
            })
            .filter_map(|entry| entry.trim().split_once(": '"));
        let mut seen = 0;
        for (code, name) in entries {
            let name = name.trim_end_matches('\'');
            let lang = Lang::parse(code).unwrap();
            assert_eq!(
                lang.label(),
                format!("{name} ({})", lang.as_str()),
                "case {code}"
            );
            seen += 1;
        }
        assert!(seen > 60, "only {seen} languages read");
        assert_eq!(Lang::parse("zz").unwrap().label(), "zz");
    }
}
