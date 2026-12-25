use cloustra_native_inference::{inference_request, models_request};
use codex_http_client::HttpClientBuilder;
use http::{HeaderMap, HeaderValue};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
    time::Duration,
};

#[tokio::test]
async fn catalog_wire_uses_native_version_query_and_auth_without_body_or_client_identification() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/models", listener.local_addr().unwrap());
    let captured = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut bytes = Vec::new();
        loop {
            let mut chunk = [0; 4096];
            let n = socket.read(&mut chunk).unwrap();
            assert!(n > 0);
            bytes.extend_from_slice(&chunk[..n]);
            if bytes.windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
            assert!(bytes.len() < 16384);
        }
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"models\":[]}").unwrap();
        String::from_utf8(bytes).unwrap()
    });
    let client = HttpClientBuilder::new()
        .without_redirects()
        .without_request_logging()
        .build_direct()
        .unwrap();
    let mut auth = HeaderMap::new();
    auth.insert(
        "authorization",
        HeaderValue::from_static("Bearer fixture-only"),
    );
    auth.insert(
        "chatgpt-account-id",
        HeaderValue::from_static("fixture-account"),
    );
    assert_eq!(
        models_request(client.get(url), auth)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let request = captured.join().unwrap().to_lowercase();
    assert!(request.starts_with("get /models?client_version=0.166.0 http/1.1\r\n"));
    assert!(request.contains("authorization: bearer fixture-only\r\n"));
    assert!(request.contains("chatgpt-account-id: fixture-account\r\n"));
    assert!(!request.contains("originator:"));
    assert!(!request.contains("user-agent:"));
    assert_eq!(request.split_once("\r\n\r\n").unwrap().1, "");
    assert!(!request.contains("content-length:"));
}

#[tokio::test]
async fn wire_request_omits_client_identification_and_preserves_auth_and_body() {
    check_wire_request("wire check".into(), false).await;
}

#[tokio::test]
async fn large_wire_request_uses_the_pinned_native_zstd_encoding_with_original_auth() {
    check_wire_request("a".repeat(33 * 1024 * 1024), true).await;
}

async fn check_wire_request(content: String, compress: bool) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/responses", listener.local_addr().unwrap());
    let captured = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut bytes = Vec::new();
        let (boundary, size) = loop {
            let mut chunk = [0; 4096];
            let n = socket.read(&mut chunk).unwrap();
            assert!(n > 0);
            bytes.extend_from_slice(&chunk[..n]);
            if let Some(boundary) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..boundary]).to_lowercase();
                let size: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:"))
                    .unwrap()
                    .trim()
                    .parse()
                    .unwrap();
                if bytes.len() >= boundary + 4 + size {
                    break (boundary, size);
                }
            }
            assert!(bytes.len() < 16384);
        };
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
            .unwrap();
        (
            String::from_utf8(bytes[..boundary].to_vec()).unwrap(),
            bytes[boundary + 4..boundary + 4 + size].to_vec(),
        )
    });
    // The capture server is loopback-only; ignore proxies in this transport test.
    let client = HttpClientBuilder::new()
        .without_redirects()
        .without_request_logging()
        .connect_timeout(Duration::from_secs(5))
        .build_direct()
        .unwrap();
    let mut auth = HeaderMap::new();
    auth.insert(
        "authorization",
        HeaderValue::from_static("Bearer fixture-only"),
    );
    auth.insert(
        "chatgpt-account-id",
        HeaderValue::from_static("fixture-account"),
    );
    let body = json!({"model":"fixture","stream":true,"store":false,"input":[{"role":"user","content":content}],"client_metadata":{"session_id":"fixture-session"}});
    let response = inference_request(client.post(&url), auth, &body)
        .unwrap()
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let (headers, received) = captured.join().unwrap();
    let headers = headers.to_lowercase();
    assert!(
        !headers.lines().any(|line| line.starts_with("originator:")),
        "originator must be absent on the wire"
    );
    assert!(
        !headers.lines().any(|line| line.starts_with("user-agent:")),
        "user-agent must be absent on the wire"
    );
    assert!(headers.contains("authorization: bearer fixture-only"));
    assert!(headers.contains("chatgpt-account-id: fixture-account"));
    assert!(headers.contains("accept: text/event-stream"));
    assert_eq!(headers.contains("content-encoding: zstd"), compress);
    if compress {
        let expected = codex_http_client::Request::new(http::Method::POST, url)
            .with_json(&body)
            .with_compression(codex_http_client::RequestCompression::Zstd)
            .prepare_body_for_send()
            .unwrap()
            .body_bytes();
        assert!(received.len() < 16384);
        assert_eq!(received.as_slice(), expected.as_ref());
    } else {
        assert_eq!(serde_json::from_slice::<Value>(&received).unwrap(), body);
    }
}
