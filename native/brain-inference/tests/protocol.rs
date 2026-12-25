use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn invoke(input: Value, extra_env: Option<(&str, &str)>) -> (Value, Value) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_cloustra-native-inference"));
    command
        .env_clear()
        .env("CODEX_HOME", "/fixture/nonexistent-cloustra-native-home")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some((key, value)) = extra_env {
        command.env(key, value);
    }
    let mut child = command.spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(!text.contains("fixture-private-key"));
    let (header, body) = text.split_once('\n').unwrap();
    (
        serde_json::from_str(header).unwrap(),
        serde_json::from_str(body).unwrap(),
    )
}

#[test]
fn process_has_no_task_execution_or_login_operation() {
    for operation in ["exec", "write_file", "login", "logout"] {
        let (header, body) = invoke(json!({"operation":operation,"cmd":"never execute"}), None);
        assert_eq!(
            header,
            json!({"protocol":1,"status":503,"contentType":"application/json"})
        );
        assert_eq!(body["error"]["code"], "unsupported_operation");
    }
}
#[test]
fn process_rejects_inference_before_loading_auth_when_identity_is_absent() {
    let (_, body) = invoke(
        json!({"operation":"responses","body":{"model":"fixture","stream":true,"store":false}}),
        None,
    );
    assert_eq!(body["error"]["code"], "unsupported_operation");
}
#[test]
fn process_rejects_catalog_without_identity_or_with_an_injected_endpoint_before_auth() {
    for request in [
        json!({"operation":"models"}),
        json!({"operation":"models","expectedIdentity":"a".repeat(64),"url":"https://untrusted.invalid"}),
    ] {
        let (_, body) = invoke(request, None);
        assert_eq!(body["error"]["code"], "unsupported_operation");
    }
}
#[test]
fn process_cannot_fall_back_to_an_environment_api_key() {
    let (_, body) = invoke(
        json!({"operation":"status"}),
        Some(("OPENAI_API_KEY", "fixture-private-key")),
    );
    assert!(matches!(
        body["error"]["code"].as_str(),
        Some(
            "external_auth_not_supported"
                | "managed_configuration_not_qualified"
                | "native_policy_unavailable"
        )
    ));
}

#[test]
fn large_native_context_reaches_the_same_credential_boundary() {
    let request = json!({"operation":"responses","expectedIdentity":"a".repeat(64),
        "body":{"model":"fixture","stream":true,"store":false,"input":"x".repeat(9_000_048)}});
    let (_, body) = invoke(request, Some(("OPENAI_API_KEY", "fixture-private-key")));
    assert_eq!(body["error"]["code"], "external_auth_not_supported");
}
