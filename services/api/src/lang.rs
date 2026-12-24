use serde::{Deserialize, Serialize};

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

    /// Name the selected language explicitly. Short tags can also be ordinary words.
    pub fn name(&self) -> &str {
        match self.as_str() {
            "ar" => "Arabic",
            "bn" => "Bengali",
            "de" => "German",
            "el" => "Greek",
            "en" => "English",
            "es" => "Spanish",
            "fa" => "Persian",
            "fil" => "Filipino",
            "fr" => "French",
            "he" => "Hebrew",
            "hi" => "Hindi",
            "id" => "Indonesian",
            "it" => "Italian",
            "ja" => "Japanese",
            "km" => "Khmer",
            "ko" => "Korean",
            "lo" => "Lao",
            "mr" => "Marathi",
            "ms" => "Malay",
            "my" => "Burmese",
            "ne" => "Nepali",
            "nl" => "Dutch",
            "or" => "Odia",
            "pl" => "Polish",
            "pt" => "Portuguese",
            "ru" => "Russian",
            "si" => "Sinhala",
            "sv" => "Swedish",
            "sw" => "Swahili",
            "ta" => "Tamil",
            "th" => "Thai",
            "tr" => "Turkish",
            "uk" => "Ukrainian",
            "ur" => "Urdu",
            "vi" => "Vietnamese",
            "zh" => "Chinese",
            "af" => "Afrikaans",
            "sq" => "Albanian",
            "be" => "Belarusian",
            "bg" => "Bulgarian",
            "ca" => "Catalan",
            "hr" => "Croatian",
            "cs" => "Czech",
            "da" => "Danish",
            "eo" => "Esperanto",
            "et" => "Estonian",
            "fi" => "Finnish",
            "gl" => "Galician",
            "ka" => "Georgian",
            "gu" => "Gujarati",
            "ht" => "Haitian Creole",
            "hu" => "Hungarian",
            "is" => "Icelandic",
            "ga" => "Irish",
            "kn" => "Kannada",
            "lv" => "Latvian",
            "lt" => "Lithuanian",
            "mk" => "Macedonian",
            "mt" => "Maltese",
            "no" => "Norwegian",
            "ro" => "Romanian",
            "sk" => "Slovak",
            "sl" => "Slovenian",
            "te" => "Telugu",
            "cy" => "Welsh",
            other => other,
        }
    }

    /// A strong script conflict is evidence of a wrong translation. Script alone
    /// cannot distinguish languages like Hindi and Marathi, or English and French.
    pub fn conflicts(&self, text: &str) -> bool {
        let mut letters = 0;
        let mut foreign = 0;
        for ch in text.chars().filter(|ch| ch.is_alphabetic()) {
            letters += 1;
            let allowed = match ch as u32 {
                0x0b00..=0x0b7f => "or",
                0x0900..=0x097f => "hi mr ne",
                0x0980..=0x09ff => "bn as",
                0x0b80..=0x0bff => "ta",
                0x0d80..=0x0dff => "si",
                0x0e00..=0x0e7f => "th",
                0x0e80..=0x0eff => "lo",
                0x1000..=0x109f => "my",
                0x1780..=0x17ff => "km",
                0x3040..=0x30ff => "ja",
                0x3400..=0x9fff => "zh ja ko",
                0xac00..=0xd7af => "ko",
                0x0370..=0x03ff => "el",
                0x0400..=0x052f => "ru uk bg sr mk be kk",
                0x0590..=0x05ff => "he yi",
                0x0600..=0x06ff => "ar fa ur ps",
                _ => continue,
            };
            if !allowed.split_whitespace().any(|code| code == self.as_str()) {
                foreign += 1;
            }
        }
        foreign >= 2 && foreign * 4 >= letters * 3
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
    fn every_language_the_app_offers_has_a_name() {
        let picker = include_str!("../../../apps/mobile/src/lib/languages.ts");
        let mut seen = 0;
        for marker in ["export const LANGUAGES", "const OFFLINE_NAMES"] {
            let block = picker.split(marker).nth(1).unwrap();
            let block = block.split('{').nth(1).unwrap().split('}').next().unwrap();
            for (code, name) in block.split(',').filter_map(|e| e.trim().split_once(": '")) {
                let lang = Lang::parse(code).unwrap();
                assert_eq!(lang.name(), name.trim_end_matches('\''), "case {code}");
                seen += 1;
            }
        }
        assert!(seen > 60, "only {seen} languages read");
    }
}
