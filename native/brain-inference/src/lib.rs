use codex_login::CodexAuth;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const INFERENCE_BODY_BYTES: usize = 128 * 1024 * 1024;
pub const INFERENCE_ENVELOPE_BYTES: usize = INFERENCE_BODY_BYTES + 64 * 1024;
pub const CODEX_VERSION: &str = "0.166.0-alpha.6";
pub const RESPONSES_URL: &str = "https://chatgpt.com/backend-api/codex/responses";
pub const MODELS_URL: &str = "https://chatgpt.com/backend-api/codex/models";

/// Pinned Codex ModelsClient uses GET /models?client_version=<whole version>,
/// with no request body (codex-api/src/endpoint/models.rs). Keep the same native
/// authentication and route, without exporting the catalog's instructions.
pub fn models_request(
    request: codex_http_client::RequestBuilder,
    auth_headers: http::HeaderMap,
) -> codex_http_client::RequestBuilder {
    request.headers(auth_headers).query(&[(
        "client_version",
        CODEX_VERSION.split('-').next().unwrap_or(CODEX_VERSION),
    )])
}

/// A bounded projection of the authenticated native ModelsResponse. Model and
/// effort identifiers are opaque; never fill them from a product-owned list.
pub fn normalize_models(value: Value) -> Result<Vec<Value>, &'static str> {
    use std::collections::HashSet;
    let invalid = "native_catalog_incompatible";
    let rows = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or(invalid)?;
    if rows.len() > 256 {
        return Err(invalid);
    }
    let text = |value: &Value, limit: usize| -> Result<String, &'static str> {
        let value = value.as_str().ok_or(invalid)?;
        if value.is_empty() || value.len() > limit || value.chars().any(char::is_control) {
            return Err(invalid);
        }
        Ok(value.to_owned())
    };
    let mut models = Vec::new();
    let mut ids = HashSet::new();
    for row in rows {
        match row.get("visibility").and_then(Value::as_str) {
            Some("hide" | "none") => continue,
            Some("list") => {}
            _ => return Err(invalid),
        }
        let id = text(&row["slug"], 256)?;
        if !ids.insert(id.clone()) {
            return Err(invalid);
        }
        let label = text(&row["display_name"], 256)?;
        let levels = row["supported_reasoning_levels"]
            .as_array()
            .ok_or(invalid)?;
        if levels.is_empty() || levels.len() > 10 {
            return Err(invalid);
        }
        let mut efforts = Vec::new();
        for level in levels {
            let effort = text(&level["effort"], 30)?;
            if efforts.contains(&effort) {
                return Err(invalid);
            }
            efforts.push(effort);
        }
        // Native ModelInfo -> ModelPreset uses None when the default is absent.
        // Accept that only if the authenticated catalog explicitly supports it.
        let default = if row["default_reasoning_level"].is_null() {
            "none".to_owned()
        } else {
            text(&row["default_reasoning_level"], 30)?
        };
        if !efforts.contains(&default) {
            return Err(invalid);
        }
        let priority = row["priority"].as_i64().ok_or(invalid)?;
        models.push((
            priority,
            serde_json::json!({"id":id,"label":label,"efforts":efforts,"defaultEffort":default}),
        ));
    }
    if models.is_empty() {
        return Err(invalid);
    }
    models.sort_by_key(|(priority, _)| *priority);
    Ok(models.into_iter().map(|(_, model)| model).collect())
}

/// Forward native authentication and the original body without adding a product
/// originator or User-Agent. This applies only to this inference request, not to
/// upstream Codex login/refresh traffic or the separate personal Agent runtime.
pub fn inference_request(
    request: codex_http_client::RequestBuilder,
    auth_headers: http::HeaderMap,
    body: &Value,
) -> Result<codex_http_client::RequestBuilder, &'static str> {
    use codex_http_client::{EncodedJsonBody, Request, RequestBody, RequestCompression};
    let encoded = EncodedJsonBody::encode(body).map_err(|_| "invalid_json")?;
    if encoded.as_bytes().len() > INFERENCE_BODY_BYTES {
        return Err("input_too_large");
    }
    let mut wire = Request::new(http::Method::POST, RESPONSES_URL.to_string());
    if encoded.as_bytes().len() > 8 * 1024 * 1024 {
        wire.compression = RequestCompression::Zstd;
    }
    wire.body = Some(RequestBody::EncodedJson(encoded));
    let prepared = wire.prepare_body_for_send().map_err(|_| "invalid_json")?;
    Ok(request
        .headers(auth_headers)
        .headers(prepared.headers)
        .header("Accept", "text/event-stream")
        .body(prepared.body.unwrap_or_default()))
}

/// Construction failures are configuration errors, not transient connections.
pub fn client_build_failure(error: codex_http_client::BuildRouteAwareHttpClientError) -> &'static str {
    use codex_http_client::BuildRouteAwareHttpClientError;
    match error {
        BuildRouteAwareHttpClientError::InvalidProxyConfig { .. } => "native_proxy_unavailable",
        BuildRouteAwareHttpClientError::CustomCa(_) | BuildRouteAwareHttpClientError::ExplicitTls(_) => "native_tls_error",
    }
}

/// Matches the pinned native provider's default stream idle allowance. This is
/// also the cumulative wait for headers and the first valid Responses event.
pub const NATIVE_RESPONSE_WAIT: std::time::Duration = std::time::Duration::from_secs(300);

/// Only fixed categories are serialized. Error Display/source messages may
/// contain URLs, proxy credentials or local paths and must never leave here.
#[derive(Debug, serde::Serialize)]
pub struct TransportFailure {
    pub code: &'static str,
    pub transport: TransportDiagnostic,
}
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportDiagnostic {
    pub stage: &'static str,
    pub kind: &'static str,
    pub elapsed_ms: u64,
    pub causes: Vec<&'static str>,
    pub pre_send: bool,
}
fn native_tls_cause(message: &str) -> &'static str {
    // Only classify a concrete native_tls::Error; never export its text. The
    // native backend does not expose typed platform error codes on every OS.
    let message=message.to_ascii_lowercase();
    if message.contains("hostname") || message.contains("host name") { "tls_hostname" }
    else if message.contains("certificate") || message.contains("cert chain") || message.contains("unknown ca") { "tls_certificate" }
    else if message.contains("protocol") || message.contains("cipher") { "tls_protocol" }
    else if ["connection closed abruptly","connection closed via error","closed abort","unexpected eof","connection reset"].iter().any(|s| message.contains(s)) { "tls_handshake_eof" }
    else { "tls_other" }
}
fn transport_causes(error: &(dyn std::error::Error + 'static)) -> Vec<&'static str> {
    let mut causes = Vec::new();
    let mut next = Some(error);
    for _ in 0..12 {
        let Some(error) = next else { break; };
        let cause = if let Some(tls) = error.downcast_ref::<rustls::Error>() {
            Some(match tls {
                rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForName)
                | rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForNameContext { .. })
                | rustls::Error::UnsupportedNameType => "tls_hostname",
                rustls::Error::InvalidCertificate(_) | rustls::Error::NoCertificatesPresented
                | rustls::Error::InvalidCertRevocationList(_) => "tls_certificate",
                rustls::Error::PeerIncompatible(_) | rustls::Error::PeerMisbehaved(_)
                | rustls::Error::InvalidMessage(_) | rustls::Error::NoApplicationProtocol => "tls_protocol",
                rustls::Error::AlertReceived(_) => "tls_alert",
                _ => "tls_other",
            })
        } else if let Some(tls) = error.downcast_ref::<native_tls::Error>() {
            Some(native_tls_cause(&tls.to_string()))
        } else if let Some(io) = error.downcast_ref::<std::io::Error>() {
            use std::io::ErrorKind;
            Some(match io.kind() {
                ErrorKind::ConnectionRefused => "connection_refused",
                ErrorKind::ConnectionReset => "connection_reset",
                ErrorKind::ConnectionAborted => "connection_aborted",
                ErrorKind::NotConnected => "not_connected",
                ErrorKind::BrokenPipe => "broken_pipe",
                ErrorKind::TimedOut => "timed_out",
                ErrorKind::UnexpectedEof => "unexpected_eof",
                _ => "io_other",
            })
        } else if error.to_string() == "connection closed before message completed" {
            // Pinned HTTP transport's incomplete-response error, not a claim
            // about whether the provider accepted or billed the original POST.
            Some("incomplete_message")
        } else { None };
        if let Some(cause) = cause { if !causes.contains(&cause) { causes.push(cause); } }
        next = error.source();
    }
    causes
}

/// Start exactly one original inference and retain its first-event deadline.
pub async fn start_native_inference(
    request: codex_http_client::RequestBuilder,
) -> Result<(codex_http_client::HttpResponse, tokio::time::Instant), TransportFailure> {
    let first_event_deadline = tokio::time::Instant::now() + NATIVE_RESPONSE_WAIT;
    let response = send_inference(request, NATIVE_RESPONSE_WAIT).await?;
    Ok((response, first_event_deadline))
}

/// Send a single original request; diagnostics do not change retry eligibility.
pub async fn send_inference(
    request: codex_http_client::RequestBuilder,
    header_timeout: std::time::Duration,
) -> Result<codex_http_client::HttpResponse, TransportFailure> {
    let started = std::time::Instant::now();
    let failure = |code, kind, causes, pre_send| TransportFailure {
        code,
        transport: TransportDiagnostic {
            stage: "response_headers", kind,
            elapsed_ms: started.elapsed().as_millis().min(86_400_000) as u64,
            causes, pre_send,
        },
    };
    tokio::time::timeout(header_timeout, request.send())
        .await
        .map_err(|_| failure("native_request_timeout", "timeout", vec!["deadline"], false))?
        .map_err(|error| {
            use codex_http_client::RouteFailureClass;
            // is_connect is the SDK's pre-send guarantee. failure_class calls
            // all timeouts ConnectTimeout, including those after submission.
            let (code, kind) = if error.is_connect() && error.is_timeout() {
                ("native_connect_timeout", "connect_timeout")
            } else { match error.failure_class() {
                Some(RouteFailureClass::TlsError) => ("native_tls_error", "tls"),
                Some(RouteFailureClass::ProxyResolutionUnavailable
                    | RouteFailureClass::ProxyAuthenticationRequired
                    | RouteFailureClass::InvalidProxyConfig
                    | RouteFailureClass::UnsupportedProxyScheme
                    | RouteFailureClass::ResolverError) => ("native_proxy_unavailable", "proxy"),
                _ if error.is_connect() => ("native_connect_failed", "connect"),
                _ if error.is_timeout() => ("native_request_timeout", "timeout"),
                _ if error.is_builder() => ("native_request_uncertain", "builder"),
                _ if error.is_body() => ("native_request_uncertain", "body"),
                _ if error.is_request() => ("native_request_uncertain", "request"),
                _ => ("native_request_uncertain", "unknown"),
            }};
            failure(code, kind, transport_causes(&error), error.is_connect())
        })
}

// The opening Responses event may contain the desktop's complete tool catalog.
// Bound the validated prelude independently of network packet size.
const MAX_STREAM_PREFIX: usize = 8 * 1024 * 1024;

#[derive(Default)]
pub struct StreamPrefix {
    scanned: usize,
    line_start: usize,
    frame_start: usize,
}

impl StreamPrefix {
    /// Called with the same growing buffer until the first data event is complete.
    pub fn ready(&mut self, bytes: &[u8]) -> Result<bool, &'static str> {
        let prefix = &bytes[..bytes.len().min(MAX_STREAM_PREFIX)];
        for pos in self.scanned..prefix.len() {
            if prefix[pos] != b'\n' {
                continue;
            }
            let line = &prefix[self.line_start..pos];
            if line.is_empty() || line == b"\r" {
                let frame = &prefix[self.frame_start..self.line_start];
                if is_response_event(frame)? {
                    return Ok(true);
                }
                self.frame_start = pos + 1;
            }
            self.line_start = pos + 1;
        }
        self.scanned = prefix.len();
        if bytes.len() >= MAX_STREAM_PREFIX {
            return Err("native_response_frame_too_large");
        }
        Ok(false)
    }
}

fn is_response_event(frame: &[u8]) -> Result<bool, &'static str> {
    let text = std::str::from_utf8(frame).map_err(|_| "native_response_incompatible")?;
    let mut data = Vec::new();
    for line in text.lines() {
        if line.starts_with(':')
            || line.starts_with("event:")
            || line.starts_with("id:")
            || line.starts_with("retry:")
        {
            continue;
        }
        let value = line
            .strip_prefix("data:")
            .ok_or("native_response_incompatible")?;
        data.push(value.trim_start());
    }
    if data.is_empty() {
        return Ok(false);
    }
    let event: Value =
        serde_json::from_str(&data.join("\n")).map_err(|_| "native_response_incompatible")?;
    match event.get("type").and_then(Value::as_str) {
        Some(kind) if kind.starts_with("response.") || kind == "error" => Ok(true),
        _ => Err("native_response_incompatible"),
    }
}

/// The body is an original receiver-engine request, not a task to execute here.
pub fn validate_request(value: Value) -> Result<Value, &'static str> {
    let input = value.as_object().ok_or("invalid_request")?;
    match input.get("operation").and_then(Value::as_str) {
        Some("status") if input.len() == 1 => {}
        Some("models") if input.len() == 2 => {
            let identity = input
                .get("expectedIdentity")
                .and_then(Value::as_str)
                .ok_or("missing_identity")?;
            if identity.len() != 64
                || !identity
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err("invalid_identity");
            }
        }
        Some("responses") if input.len() == 3 => {
            let identity = input
                .get("expectedIdentity")
                .and_then(Value::as_str)
                .ok_or("missing_identity")?;
            if identity.len() != 64
                || !identity
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err("invalid_identity");
            }
            let body = input
                .get("body")
                .and_then(Value::as_object)
                .ok_or("invalid_body")?;
            if body.get("stream") != Some(&Value::Bool(true))
                || body.get("store") != Some(&Value::Bool(false))
            {
                return Err("streaming_only");
            }
            if body
                .get("model")
                .and_then(Value::as_str)
                .is_none_or(|m| m.is_empty() || m.len() > 256)
            {
                return Err("invalid_model");
            }
        }
        _ => return Err("unsupported_operation"),
    }
    Ok(value)
}

pub fn subscription_identity(auth: &CodexAuth) -> Result<String, &'static str> {
    if !matches!(auth, CodexAuth::Chatgpt(_)) {
        return Err("subscription_required");
    }
    if auth.is_workspace_account() || auth.is_fedramp_account() {
        return Err("managed_account_not_qualified");
    }
    let account = auth
        .get_account_id()
        .filter(|s| !s.is_empty())
        .ok_or("missing_account_identity")?;
    let user = auth
        .get_chatgpt_user_id()
        .filter(|s| !s.is_empty())
        .ok_or("missing_account_identity")?;
    let bytes = serde_json::to_vec(&("cloustra-native-account-v1", account, user))
        .map_err(|_| "identity_error")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

/// Initially qualifies unmanaged personal auth only. Refuse unimplemented policy
/// layers rather than bypassing system/cloud/workspace restrictions.
pub fn personal_config(
    text: &str,
    home: std::path::PathBuf,
) -> Result<codex_login::AuthConfig, &'static str> {
    restored_config(text, home, true)
}

/// Reconstruct native auth transport from a configuration already qualified by
/// this backend connection. Credential loading/renewal remains native.
pub fn restored_config(
    text: &str,
    home: std::path::PathBuf,
    qualify: bool,
) -> Result<codex_login::AuthConfig, &'static str> {
    use codex_config::{ManagedAuthPolicy, config_toml::ConfigToml, types::AuthKeyringBackendKind};
    use codex_features::{Feature, FeatureConfigSource, FeatureOverrides, Features};
    use codex_http_client::{HttpClientFactory, OutboundProxyPolicy};
    use codex_login::{AuthConfig, AuthCredentialsStoreMode, AuthRouteConfig};
    let raw: toml::Value = toml::from_str(text).map_err(|_| "invalid_native_config")?;
    for key in [
        "config_server",
        "config_servers",
        "profile",
        "profiles_v2",
        "forced_chatgpt_workspace_id",
        "network",
    ] {
        if qualify && raw.get(key).is_some() {
            return Err("native_config_not_qualified");
        }
    }
    let config: ConfigToml = toml::from_str(text).map_err(|_| "invalid_native_config")?;
    if qualify && (config
        .model_provider
        .as_deref()
        .is_some_and(|p| p != "openai")
        || config.chatgpt_base_url.as_deref().is_some_and(|url| {
            url.trim_end_matches('/')
                != codex_model_provider::DEFAULT_CHATGPT_BASE_URL.trim_end_matches('/')
        })
        || config.openai_base_url.as_deref().is_some_and(|url| {
            Some(url.trim_end_matches('/')) != RESPONSES_URL.strip_suffix("/responses")
        })
        || config.model_providers.contains_key("openai"))
    {
        return Err("native_route_not_qualified");
    }
    let mode = config.cli_auth_credentials_store.unwrap_or_default();
    if qualify && (mode == AuthCredentialsStoreMode::Ephemeral
        || raw
            .get("forced_login_method")
            .and_then(toml::Value::as_str)
            .is_some_and(|s| s != "chatgpt"))
    {
        return Err("subscription_required");
    }
    let features = Features::from_sources(
        FeatureConfigSource {
            features: config.features.as_ref(),
            experimental_use_unified_exec_tool: config.experimental_use_unified_exec_tool,
        },
        FeatureConfigSource::default(),
        FeatureOverrides::default(),
    );
    let proxy = if features.enabled(Feature::RespectSystemProxy) {
        OutboundProxyPolicy::RespectSystemProxy
    } else {
        OutboundProxyPolicy::ReqwestDefault
    };
    let auth = AuthConfig {
        codex_home: home,
        auth_credentials_store_mode: mode,
        keyring_backend_kind: if features.enabled(Feature::SecretAuthStorage) {
            AuthKeyringBackendKind::Secrets
        } else {
            AuthKeyringBackendKind::Direct
        },
        forced_login_method: config.forced_login_method,
        chatgpt_base_url: None,
        forced_chatgpt_workspace_id: None,
        managed_auth_policy: ManagedAuthPolicy::default(),
        auth_route_config: AuthRouteConfig::from_http_client_factory(
            HttpClientFactory::new(proxy).with_sensitive_header_protection(),
        ),
    };
    if qualify { auth.validate().map_err(|_| "native_policy_denied")?; }
    Ok(auth)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn tls_diagnostics_distinguish_fatal_validation_from_transient_handshake_eof() {
        assert_eq!(transport_causes(&rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer)),vec!["tls_certificate"]);
        assert_eq!(transport_causes(&rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForName)),vec!["tls_hostname"]);
        assert_eq!(transport_causes(&rustls::Error::AlertReceived(rustls::AlertDescription::HandshakeFailure)),vec!["tls_alert"]);
        assert_eq!(native_tls_cause("connection closed abruptly (-9806)"),"tls_handshake_eof");
        assert_eq!(native_tls_cause("connection closed via error"),"tls_handshake_eof");
        assert_eq!(native_tls_cause("certificate verify failed: connection reset"),"tls_certificate");
        assert_eq!(native_tls_cause("bad protocol version"),"tls_protocol");
        assert_eq!(native_tls_cause("unrecognized /private/path?token=secret"),"tls_other");
    }
    #[test]
    fn accepts_only_identity_bound_read_only_catalog_requests() {
        let request = json!({"operation":"models","expectedIdentity":"a".repeat(64)});
        assert_eq!(validate_request(request.clone()).unwrap(), request);
        for request in [
            json!({"operation":"models"}),
            json!({"operation":"models","expectedIdentity":"invalid"}),
            json!({"operation":"models","expectedIdentity":"a".repeat(64),"body":{}}),
            json!({"operation":"models","expectedIdentity":"a".repeat(64),"url":"https://untrusted.invalid"}),
        ] {
            assert!(validate_request(request).is_err());
        }
    }
    fn catalog_model(slug: &str, priority: i64) -> Value {
        json!({"slug":slug,"display_name":slug,"visibility":"list","priority":priority,
            "default_reasoning_level":"high","supported_reasoning_levels":[{"effort":"low","description":"Fast"},{"effort":"high","description":"Deep"},{"effort":"ultra","description":"Extra"}],
            "base_instructions":"not exported","supported_in_api":false})
    }
    #[test]
    fn projects_actual_visible_native_catalog_without_inventing_efforts_or_exporting_instructions()
    {
        let first = catalog_model("first", 0);
        let mut hidden = catalog_model("hidden", -1);
        hidden["visibility"] = json!("hide");
        let mut second = catalog_model("second", 2);
        second["default_reasoning_level"] = json!("max");
        second["supported_reasoning_levels"] = json!([{"effort":"max","description":"Maximum"}]);
        assert_eq!(
            normalize_models(json!({"models":[second,hidden,first]})).unwrap(),
            vec![
                json!({"id":"first","label":"first","efforts":["low","high","ultra"],"defaultEffort":"high"}),
                json!({"id":"second","label":"second","efforts":["max"],"defaultEffort":"max"}),
            ]
        );
    }
    #[test]
    fn rejects_inconsistent_native_catalogs_without_synthetic_fallbacks() {
        for (key, value) in [
            ("default_reasoning_level", json!("invented")),
            ("supported_reasoning_levels", json!([])),
            (
                "supported_reasoning_levels",
                json!([{"effort":"high"},{"effort":"high"}]),
            ),
            ("slug", json!("invalid\nmodel")),
        ] {
            let mut model = catalog_model("fixture", 0);
            model[key] = value;
            assert!(normalize_models(json!({"models":[model]})).is_err());
        }
        let model = catalog_model("duplicate", 0);
        assert!(normalize_models(json!({"models":[model.clone(),model]})).is_err());
        assert!(normalize_models(json!({"models":[]})).is_err());
    }
    #[test]
    fn accepts_complete_response_events_without_requiring_a_mime_header() {
        assert!(
            !StreamPrefix::default()
                .ready(b"event: response.created\ndata: {\"type\":")
                .unwrap()
        );
        assert!(StreamPrefix::default().ready(b": connected\n\nevent: response.created\ndata: {\"type\":\"response.created\",\"response\":{}}\n\n").unwrap());
        assert!(
            StreamPrefix::default()
                .ready(b"<html>not inference</html>\n\n")
                .is_err()
        );
        assert!(
            StreamPrefix::default()
                .ready(b"data: {\"type\":\"exec\"}\n\n")
                .is_err()
        );
    }
    #[test]
    fn accepts_a_split_created_event_with_a_large_desktop_tool_catalog() {
        let response = json!({
            "type": "response.created",
            "response": {"tools": [{"type": "function", "description": "x".repeat(96 * 1024)}]}
        });
        let frame =
            format!(": connected\r\n\r\nevent: response.created\r\ndata: {response}\r\n\r\n");
        let mut parser = StreamPrefix::default();
        for end in (1024..frame.len()).step_by(1024) {
            assert!(!parser.ready(&frame.as_bytes()[..end]).unwrap());
        }
        assert!(parser.ready(frame.as_bytes()).unwrap());
        let oversize = vec![b'x'; MAX_STREAM_PREFIX];
        assert_eq!(
            StreamPrefix::default().ready(&oversize),
            Err("native_response_frame_too_large")
        );
    }
    #[test]
    fn permits_only_inference_or_status_not_a_task_executor() {
        assert!(validate_request(json!({"operation":"status"})).is_ok());
        for operation in ["exec", "read_file", "write_file", "login", "logout"] {
            assert!(
                validate_request(json!({"operation":operation,"cmd":"touch host-file"})).is_err()
            );
        }
    }
    #[test]
    fn preserves_original_agent_tools_history_and_parameters() {
        let input = json!({"operation":"responses","expectedIdentity":"a".repeat(64),"body":{
            "model":"example","stream":true,"store":false,"input":[{"type":"function_call_output","call_id":"c1","output":"receiver result"}],
            "tools":[{"type":"function","name":"receiver_write","parameters":{"type":"object"}}],"reasoning":{"effort":"high"}
        }});
        assert_eq!(validate_request(input.clone()).unwrap(), input);
    }
    #[test]
    fn rejects_missing_identity_nonstreaming_storage_and_endpoint_injection() {
        for input in [
            json!({"operation":"responses","body":{"model":"example","stream":true,"store":false}}),
            json!({"operation":"responses","expectedIdentity":"a".repeat(64),"body":{"model":"example","stream":false,"store":false}}),
            json!({"operation":"responses","expectedIdentity":"a".repeat(64),"body":{"model":"example","stream":true,"store":true}}),
            json!({"operation":"status","url":"https://untrusted.invalid"}),
        ] {
            assert!(validate_request(input).is_err());
        }
    }
    #[tokio::test]
    async fn refuses_api_key_and_returns_only_an_opaque_subscription_identity() {
        assert!(subscription_identity(&CodexAuth::from_api_key("fixture-not-a-real-key")).is_err());
        assert!(
            subscription_identity(&CodexAuth::create_dummy_chatgpt_auth_for_testing()).is_err()
        );
        // Synthetic native in-memory fixture; never reads or writes real credentials.
        let home = std::path::PathBuf::from("/fixture/cloustra-inference-test");
        let payload = "eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF91c2VyX2lkIjoiZml4dHVyZS11c2VyIiwiY2hhdGdwdF9hY2NvdW50X2lkIjoiZml4dHVyZS1hY2NvdW50IiwiY2hhdGdwdF9wbGFuX3R5cGUiOiJwcm8ifX0";
        let stored:codex_login::AuthDotJson=serde_json::from_value(json!({"auth_mode":"chatgpt","tokens":{"id_token":format!("e30.{payload}.fixture"),"access_token":"fixture-only","refresh_token":"fixture-only","account_id":"fixture-account"}})).unwrap();
        let mode = codex_login::AuthCredentialsStoreMode::Ephemeral;
        let backend = codex_login::AuthKeyringBackendKind::Direct;
        codex_login::save_auth(&home, &stored, mode, backend).unwrap();
        let auth = CodexAuth::from_auth_storage(
            &home,
            mode,
            None,
            backend,
            &codex_login::test_support::transport_default_auth_route_config(),
        )
        .await
        .unwrap()
        .unwrap();
        let identity = subscription_identity(&auth).unwrap();
        assert_eq!(identity.len(), 64);
        assert!(identity.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(identity, auth.get_account_id().unwrap());
    }
    #[test]
    fn accepts_explicit_native_endpoints_and_unused_provider_definitions() {
        let home = std::path::PathBuf::from("/fixture/codex");
        for text in [
            "chatgpt_base_url='https://chatgpt.com/backend-api/'",
            "openai_base_url='https://chatgpt.com/backend-api/codex'",
            "model_provider='openai'\n[model_providers.unused]\nname='Unused'\nbase_url='https://unused.invalid/v1'",
        ] {
            assert!(personal_config(text, home.clone()).is_ok(), "{text}");
        }
        for text in [
            "openai_base_url='https://chatgpt.com/backend-api/codex?upstream=elsewhere'",
            "chatgpt_base_url='https://chatgpt.com.invalid/backend-api/'",
            "[model_providers.openai]\nname='Replacement'\nbase_url='https://unused.invalid/v1'",
        ] {
            assert!(personal_config(text, home.clone()).is_err(), "{text}");
        }
    }

    #[test]
    fn keeps_native_store_and_rejects_unqualified_auth_routes() {
        let home = std::path::PathBuf::from("/fixture/codex");
        let config = personal_config(
            "cli_auth_credentials_store = 'keyring'\nforced_login_method = 'chatgpt'",
            home.clone(),
        )
        .unwrap();
        assert_eq!(config.codex_home, home);
        assert_eq!(
            config.auth_credentials_store_mode,
            codex_login::AuthCredentialsStoreMode::Keyring
        );
        for text in [
            "chatgpt_base_url='https://untrusted.invalid'",
            "openai_base_url='https://custom.invalid/v1'",
            "model_provider='custom'",
            "profile='work'",
            "forced_chatgpt_workspace_id='work'",
            "config_server='https://untrusted.invalid'",
            "forced_login_method='api'",
            "cli_auth_credentials_store='ephemeral'",
        ] {
            assert!(personal_config(text, home.clone()).is_err(), "{text}");
        }
    }
}
