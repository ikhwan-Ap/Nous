//! Shared `nous_local_host/v1` fixture parity — Rust side.
//!
//! The TypeScript suite (`src/lib/host-contract-fixtures.test.ts`) drives the
//! same file through the production bridge and reducer. Here every fixture is
//! deserialized into the wire structs and re-serialized: a `roundtrip` fixture
//! must preserve JSON values; a `reject` fixture must fail to parse. Covered
//! renames/removals fail, but enum additions require new fixtures. Serde shape
//! proof is not semantic validation, admission, or a parse-time size gate.

use crate::contract::{EventEnvelope, Request, Response};
use crate::supervisor::OutputFrame;
use serde_json::Value;

fn fixture_file() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../docs/plans/contracts/fixtures/nous_local_host_v1/fixtures.json"
    );
    let raw = std::fs::read_to_string(path).expect("shared fixture file must exist");
    serde_json::from_str(&raw).expect("shared fixture file must be valid JSON")
}

fn check<T: serde::de::DeserializeOwned + serde::Serialize>(name: &str, rust: &str, value: &Value) {
    let parsed: Result<T, _> = serde_json::from_value(value.clone());
    match rust {
        "roundtrip" => {
            let parsed = match parsed {
                Ok(parsed) => parsed,
                Err(err) => panic!("{name}: expected round-trip, failed to parse: {err}"),
            };
            let reserialized = serde_json::to_value(&parsed).expect("serialization cannot fail");
            assert_eq!(
                &reserialized, value,
                "{name}: re-serialization drifted from the shared fixture"
            );
        }
        "reject" => {
            assert!(
                parsed.is_err(),
                "{name}: hostile fixture parsed instead of being refused"
            );
        }
        other => panic!("{name}: unknown rust expectation {other}"),
    }
}

#[test]
fn every_shared_fixture_holds_on_the_rust_wire_structs() {
    let file = fixture_file();
    assert_eq!(file["contract"], "nous_local_host/v1");
    let fixtures = file["fixtures"].as_array().expect("fixtures array");
    assert!(fixtures.len() >= 25, "the shared surface is not this small");

    for name in [
        "response.negative.unknown-refusal-token",
        "event.negative.unknown-event",
        "event.negative.free-text-detail",
        "output.negative.negative-sequence",
        "request.negative.unknown-operation",
    ] {
        assert!(
            fixtures
                .iter()
                .any(|fixture| fixture["name"] == name && fixture["rust"] == "reject"),
            "required hostile fixture missing: {name}"
        );
    }

    let mut kinds_seen = (0usize, 0usize, 0usize, 0usize);
    for fixture in fixtures {
        let name = fixture["name"].as_str().expect("fixture name");
        let rust = fixture["rust"].as_str().expect("rust expectation");
        let value = &fixture["value"];
        match fixture["kind"].as_str().expect("fixture kind") {
            "response" => {
                kinds_seen.0 += 1;
                check::<Response>(name, rust, value);
            }
            "event" => {
                kinds_seen.1 += 1;
                check::<EventEnvelope>(name, rust, value);
            }
            "output" => {
                kinds_seen.2 += 1;
                check::<OutputFrame>(name, rust, value);
            }
            "request" => {
                kinds_seen.3 += 1;
                check::<Request>(name, rust, value);
            }
            other => panic!("{name}: unknown fixture kind {other}"),
        }
    }
    // Every wire shape must be exercised; a fixture file that silently lost a
    // whole kind would pass vacuously otherwise.
    assert!(kinds_seen.0 >= 10, "response fixtures missing");
    assert!(kinds_seen.1 >= 8, "event fixtures missing");
    assert!(kinds_seen.2 >= 4, "output fixtures missing");
    assert!(kinds_seen.3 >= 2, "request fixtures missing");
}
