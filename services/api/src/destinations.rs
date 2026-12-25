use crate::{
    error::{Error, Result},
    AppState,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use ts_rs::TS;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Search {
    query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Destination {
    pub place_id: String,
    pub name: String,
    pub label: String,
    pub country_code: String,
    pub country: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub latitude: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub longitude: Option<f64>,
}

fn area(parts: &[Value], level: u8, key: &str) -> Option<String> {
    let kind = format!("administrative_area_level_{level}");
    let part = parts.iter().find(|part| {
        part["types"]
            .as_array()
            .is_some_and(|types| types.iter().any(|t| t == kind.as_str()))
    })?;
    part[key].as_str().filter(|v| !v.is_empty()).map(Into::into)
}

// Postcodes are ignored, so "NSW 2481" and "Byron Bay NSW 2481" both name NSW.
fn mentions(segment: &str, name: &str) -> bool {
    let words = segment
        .split_whitespace()
        .filter(|word| !word.chars().any(|c| c.is_ascii_digit()))
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let name = name.to_lowercase();
    words == name || words.starts_with(&format!("{name} ")) || words.ends_with(&format!(" {name}"))
}

// Google often omits the district or state, so same-named places look alike.
fn label_with_district(label: &str, code: &str, parts: &[Value]) -> String {
    let mut segments: Vec<String> = label.split(", ").map(Into::into).collect();
    let state = [area(parts, 1, "longText"), area(parts, 1, "shortText")];
    let find_state = |segments: &[String]| {
        segments
            .iter()
            .position(|s| state.iter().flatten().any(|name| mentions(s, name)))
    };
    let mut at = find_state(&segments).unwrap_or(segments.len() - 1);
    // India's level 2 is often a revenue division, so level 3 comes first.
    let district = if code == "IN" {
        area(parts, 3, "longText")
            .or_else(|| area(parts, 2, "longText"))
            .filter(|name| !name.ends_with(" Division"))
            .map(|name| format!("{} district", name.trim_end_matches(" District")))
    } else {
        // Councils and numbered districts are not places travellers recognise.
        area(parts, 2, "longText")
            .filter(|name| !name.contains("Council") && !name.contains(" No. "))
    };
    if let Some(district) = district {
        if !segments.iter().any(|s| mentions(s, &district)) {
            segments.insert(at, district);
            at += 1;
        }
    }
    if find_state(&segments).is_none() {
        if let Some(name) = &state[0] {
            segments.insert(at, name.clone());
        }
    }
    let full = segments.join(", ");
    if full.len() > 160 {
        label.into()
    } else {
        full
    }
}

pub async fn search(
    State(state): State<Arc<AppState>>,
    Json(input): Json<Search>,
) -> Result<Json<Vec<Destination>>> {
    let query = input.query.trim();
    if query.chars().count() < 2 || query.len() > 160 || query.chars().any(char::is_control) {
        return Err(Error::Invalid(
            "Enter a destination of 2–160 characters.".into(),
        ));
    }
    let config = state
        .places
        .as_ref()
        .ok_or(Error::Unavailable("Destination search"))?;
    let response = state
        .http
        .post(format!("{}/places:searchText", config.base))
        .timeout(std::time::Duration::from_secs(10))
        .header("X-Goog-Api-Key", &config.key)
        .header(
            "X-Goog-FieldMask",
            "places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location",
        )
        .json(&json!({"textQuery":query,"pageSize":5,"languageCode":"en"}))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(Error::Upstream("destination search unavailable".into()));
    }
    let data: Value = response.json().await?;
    let mut destinations = Vec::new();
    for place in data["places"].as_array().into_iter().flatten().take(5) {
        let country = place["addressComponents"].as_array().and_then(|parts| {
            parts.iter().find(|part| {
                part["types"]
                    .as_array()
                    .is_some_and(|types| types.iter().any(|kind| kind == "country"))
            })
        });
        let Some(country) = country else { continue };
        let (Some(id), Some(name), Some(label), Some(code), Some(country_name)) = (
            place["id"].as_str(),
            place["displayName"]["text"].as_str(),
            place["formattedAddress"].as_str(),
            country["shortText"].as_str(),
            country["longText"].as_str(),
        ) else {
            continue;
        };
        if id.is_empty()
            || id.len() > 200
            || name.is_empty()
            || name.len() > 160
            || label.is_empty()
            || label.len() > 160
            || code.len() != 2
            || !code.bytes().all(|b| b.is_ascii_uppercase())
            || country_name.is_empty()
            || country_name.len() > 100
        {
            continue;
        }
        if destinations.iter().any(|d: &Destination| d.place_id == id) {
            continue;
        }
        destinations.push(Destination {
            place_id: id.into(),
            name: name.into(),
            label: label_with_district(
                label,
                code,
                place["addressComponents"]
                    .as_array()
                    .map_or(&[], Vec::as_slice),
            ),
            country_code: code.into(),
            country: country_name.into(),
            latitude: place["location"]["latitude"]
                .as_f64()
                .filter(|v| (-90.0..=90.0).contains(v)),
            longitude: place["location"]["longitude"]
                .as_f64()
                .filter(|v| (-180.0..=180.0).contains(v)),
        });
    }
    Ok(Json(destinations))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(levels: &[(u8, &str)]) -> Vec<Value> {
        levels
            .iter()
            .map(|(level, name)| json!({"longText":name,"types":[format!("administrative_area_level_{level}")]}))
            .collect()
    }

    #[test]
    fn indian_labels_name_the_district_before_the_state() {
        let khordha = parts(&[(3, "Khordha"), (2, "Central Division"), (1, "Odisha")]);
        assert_eq!(
            label_with_district("Jatni, Odisha 752050, India", "IN", &khordha),
            "Jatni, Khordha district, Odisha 752050, India"
        );
        let level_two = parts(&[(2, "Puri District"), (1, "Odisha")]);
        assert_eq!(
            label_with_district("Konark, Odisha, India", "IN", &level_two),
            "Konark, Puri district, Odisha, India"
        );
    }

    #[test]
    fn other_countries_gain_a_missing_county_and_state() {
        let california = json!([
            {"longText":"Napa County","shortText":"Napa County","types":["administrative_area_level_2"]},
            {"longText":"California","shortText":"CA","types":["administrative_area_level_1"]}
        ]);
        let california = california.as_array().unwrap();
        assert_eq!(
            label_with_district("Yountville, CA 94599, USA", "US", california),
            "Yountville, Napa County, CA 94599, USA"
        );
        let tuscany = parts(&[(2, "Province of Siena"), (1, "Tuscany")]);
        assert_eq!(
            label_with_district("Pienza, Italy", "IT", &tuscany),
            "Pienza, Province of Siena, Tuscany, Italy"
        );
        let byron = json!([{"longText":"New South Wales","shortText":"NSW","types":["administrative_area_level_1"]}]);
        assert_eq!(
            label_with_district(
                "Byron Bay NSW 2481, Australia",
                "AU",
                byron.as_array().unwrap()
            ),
            "Byron Bay NSW 2481, Australia"
        );
        for noise in ["City of Parramatta Council", "Improvement District No. 9"] {
            let area = parts(&[(2, noise), (1, "Alberta")]);
            assert_eq!(
                label_with_district("Banff, Alberta, Canada", "CA", &area),
                "Banff, Alberta, Canada"
            );
        }
        let kyoto = parts(&[(1, "Kyoto")]);
        assert_eq!(
            label_with_district("Kyoto, Japan", "JP", &kyoto),
            "Kyoto, Japan"
        );
    }

    #[test]
    fn labels_stay_as_google_wrote_them_when_a_district_is_unknown_or_present() {
        let division = parts(&[(2, "Central Division"), (1, "Odisha")]);
        let khordha = parts(&[(3, "Khordha"), (1, "Odisha")]);
        for (label, code, components) in [
            ("Jatni, Odisha, India", "IN", &division),
            ("Jatni, Khordha District, Odisha, India", "IN", &khordha),
            ("Odisha, India", "IN", &parts(&[(1, "Odisha")])),
        ] {
            assert_eq!(label_with_district(label, code, components), label);
        }
        let long = format!("{}, Odisha, India", "a".repeat(140));
        assert_eq!(label_with_district(&long, "IN", &khordha), long);
    }
}
