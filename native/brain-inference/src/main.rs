//! Private one-request helper. Native Codex owns auth; this binary has no Agent
//! loop, task executor, shell dispatcher, MCP server, login or logout operation.
use cloustra_native_inference::{
    CODEX_VERSION, INFERENCE_ENVELOPE_BYTES, MODELS_URL, RESPONSES_URL, StreamPrefix, inference_request, models_request,
    client_build_failure, normalize_models, restored_config, start_native_inference, subscription_identity, validate_request, NATIVE_RESPONSE_WAIT,
};
use codex_http_client::{ClientRouteClass, HttpClientBuilder};
use codex_login::AuthManager;
use serde_json::{Value, json};
use std::{io::Write, path::PathBuf, sync::Arc, time::Duration};
use tokio::io::AsyncReadExt;

struct Output {
    started: bool,
    transport: Option<cloustra_native_inference::TransportDiagnostic>,
}
impl Output {
    fn header(&mut self, status: u16, content_type: &str) -> Result<(), &'static str> {
        println!(
            "{}",
            json!({"protocol":1,"status":status,"contentType":content_type})
        );
        std::io::stdout().flush().map_err(|_| "output_closed")?;
        self.started = true;
        Ok(())
    }
    fn json(&mut self, status: u16, value: Value) -> Result<(), &'static str> {
        self.header(status, "application/json")?;
        print!("{value}");
        std::io::stdout().flush().map_err(|_| "output_closed")
    }
}
async fn run(out: &mut Output) -> Result<(), &'static str> {
    if std::env::args_os().len() != 1 {
        return Err("arguments_not_supported");
    }
    // Private configuration may expand to six bytes per character in JSON.
    const ENVELOPE_BYTES: usize = INFERENCE_ENVELOPE_BYTES + 6 * 1024 * 1024;
    let mut bytes = Vec::new();
    tokio::time::timeout(
        Duration::from_secs(10),
        tokio::io::stdin()
            .take(ENVELOPE_BYTES as u64 + 1)
            .read_to_end(&mut bytes),
    )
    .await
    .map_err(|_| "input_timeout")?
    .map_err(|_| "input_error")?;
    if bytes.len() > ENVELOPE_BYTES {
        return Err("input_too_large");
    }
    let mut envelope: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid_json")?;
    let qualified = envelope.as_object_mut().and_then(|v| v.remove("qualification"));
    let qualified_text = match qualified.as_ref() {
        Some(v) if v.as_object().is_some_and(|o| o.len() == 1) =>
            Some(v["config"].as_str().filter(|s| s.len() <= 1024 * 1024).ok_or("invalid_qualification")?),
        Some(_) => return Err("invalid_qualification"),
        None => None,
    };
    if serde_json::to_vec(&envelope).map_err(|_| "invalid_json")?.len() > INFERENCE_ENVELOPE_BYTES {
        return Err("input_too_large");
    }
    let request = validate_request(envelope)?;
    let qualify = qualified_text.is_none() || request["operation"] == "status";
    drop(bytes);
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".codex")))
        .ok_or("native_home_missing")?;
    if !home.is_absolute() {
        return Err("native_home_invalid");
    }
    if qualify && (codex_config::loader::has_local_managed_configuration(&home)
        .map_err(|_| "native_policy_unavailable")?
        || codex_config::loader::system_config_toml_file()
            .map_err(|_| "native_policy_unavailable")?
            .as_path()
            .try_exists()
            .map_err(|_| "native_policy_unavailable")?)
    {
        return Err("managed_configuration_not_qualified");
    }
    for key in [
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "OPENAI_FEDERATION_RULE_ID",
        "OPENAI_IDENTITY_TOKEN_FILE",
        "OPENAI_WORKLOAD_IDENTITY_CONTEXT",
    ] {
        if qualify && std::env::var_os(key).is_some() {
            return Err("external_auth_not_supported");
        }
    }
    let text = if !qualify { qualified_text.unwrap().to_owned() } else { match std::fs::read_to_string(home.join("config.toml")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(_) => return Err("native_config_unavailable"),
    }
    };
    let config = restored_config(&text, home, qualify)?;
    let manager = AuthManager::shared_from_auth_config(config, false)
        .await
        .map_err(|_| "native_auth_unavailable")?;
    let cached = manager.auth_cached().ok_or("native_signed_out")?;
    let identity = if qualify { subscription_identity(&cached)? } else { request["expectedIdentity"].as_str().unwrap().to_owned() };
    if request["operation"] == "status" {
        return out.json(200,json!({"nativeVersion":CODEX_VERSION,"loginState":"subscription","identity":identity,"email":cached.get_account_email(),"planType":cached.account_plan_type(),"qualification":{"config":text}}));
    }
    if qualify && request["expectedIdentity"].as_str() != Some(identity.as_str()) {
        return Err("native_account_changed");
    }
    let auth = manager.auth().await.ok_or("native_auth_unavailable")?;
    // Compare only the credentials already loaded to form the request. This
    // does not query login state again; it closes the event/child-start race.
    if subscription_identity(&auth)? != identity {
        return Err("native_account_changed");
    }
    let provider =
        codex_model_provider::auth_provider_from_auth_manager(Arc::clone(&manager), &auth);
    let headers = provider
        .apply_auth_headers(http::HeaderMap::new())
        .await
        .map_err(|_| "native_auth_unavailable")?;
    let factory = manager.http_client_factory();
    let catalog_request = request["operation"] == "models";
    let url = if catalog_request {
        MODELS_URL
    } else {
        RESPONSES_URL
    };
    let client = HttpClientBuilder::new()
        .without_redirects()
        .without_request_logging()
        .connect_timeout(Duration::from_secs(20))
        .build_respecting_outbound_proxy_policy(&factory, url, ClientRouteClass::Api)
        .map_err(client_build_failure)?;
    if catalog_request {
        let bytes = tokio::time::timeout(Duration::from_secs(50), async {
            let mut response = models_request(client.get(MODELS_URL), headers)
                .send()
                .await
                .map_err(|_| "native_catalog_unavailable")?;
            if response.status().as_u16() != 200 {
                return Err("native_catalog_unavailable");
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "native_catalog_unavailable")?
            {
                if bytes.len() + chunk.len() > 8 * 1024 * 1024 {
                    return Err("native_catalog_too_large");
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(bytes)
        })
        .await
        .map_err(|_| "native_catalog_unavailable")??;
        let models = normalize_models(
            serde_json::from_slice(&bytes).map_err(|_| "native_catalog_incompatible")?,
        )?;
        return out.json(
            200,
            json!({"nativeVersion":CODEX_VERSION,"identity":identity,"models":models}),
        );
    }
    // Exactly one POST. No fallback provider, retry, auth export, or body rewrite.
    let (mut response, first_event_deadline) = start_native_inference(
        inference_request(client.post(RESPONSES_URL), headers, &request["body"])?,
    ).await.map_err(|failure| {
        out.transport = Some(failure.transport);
        failure.code
    })?;
    let status = response.status().as_u16();
    if status != 200 {
        return out.json(
            if (400..600).contains(&status) {
                status
            } else {
                502
            },
            json!({"error":{"code":"native_upstream_rejected","upstreamStatus":status}}),
        );
    }
    // Match the native Responses client's event framing. Some upstream responses
    // omit Content-Type: validate the first real event instead of trusting MIME.
    let mut prefix = Vec::new();
    let mut parser = StreamPrefix::default();
    loop {
        // Headers and incomplete prefixes share one initial budget. Once a
        // valid event is flowing, only inactivity consumes the idle allowance.
        let deadline = if out.started {
            tokio::time::Instant::now() + NATIVE_RESPONSE_WAIT
        } else {
            first_event_deadline
        };
        let chunk = tokio::time::timeout_at(deadline, response.chunk())
        .await
        .map_err(|_| if out.started { "native_stream_interrupted" } else { "native_request_timeout" })?
        .map_err(|_| "native_stream_interrupted")?;
        let Some(chunk) = chunk else { break; };
        if !out.started {
            prefix.extend_from_slice(&chunk);
            if !parser.ready(&prefix)? {
                continue;
            }
            out.header(200, "text/event-stream")?;
            std::io::stdout()
                .write_all(&prefix)
                .map_err(|_| "output_closed")?;
            prefix.clear();
        } else {
            std::io::stdout()
                .write_all(&chunk)
                .map_err(|_| "output_closed")?;
        }
        std::io::stdout().flush().map_err(|_| "output_closed")?;
    }
    if !out.started {
        return Err("native_response_empty");
    }
    Ok(())
}
#[tokio::main]
async fn main() {
    let mut output = Output { started: false, transport: None };
    if let Err(code) = run(&mut output).await {
        if !output.started {
            let status = if code == "input_too_large" { 413 } else { 503 };
            let mut error = json!({"code":code});
            if let Some(transport) = output.transport.take() {
                error["transport"] = serde_json::to_value(transport).unwrap();
            }
            let _ = output.json(status, json!({"error":error}));
        } else {
            std::process::exit(1);
        }
    }
}
