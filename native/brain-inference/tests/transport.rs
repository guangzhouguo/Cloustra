use cloustra_native_inference::send_inference;
use codex_http_client::HttpClientBuilder;
use std::{io::{Read,Write},net::TcpListener,thread,time::Duration};

#[tokio::test]
async fn original_inference_survives_slow_headers_without_restarting_first_event_budget() {
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let url=format!("http://{}/responses",listener.local_addr().unwrap());
    let server=thread::spawn(move||{
        let (mut socket,_)=listener.accept().unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let mut input=Vec::new();
        loop {
            let mut part=[0;1024];let n=socket.read(&mut part).unwrap();
            assert!(n>0);input.extend_from_slice(&part[..n]);
            if input.ends_with(b"original"){break;}
        }
        thread::sleep(Duration::from_secs(55));
        let _=socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
        String::from_utf8(input).unwrap()
    });
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let result=cloustra_native_inference::start_native_inference(client.post(url).body("original")).await;
    assert!(server.join().unwrap().ends_with("original"));
    let (mut response,deadline)=result.expect("one original slow request must remain alive");
    assert_eq!(response.status().as_u16(),200);
    assert_eq!(response.chunk().await.unwrap().unwrap().as_ref(),b"ok");
    let remaining=deadline.saturating_duration_since(tokio::time::Instant::now());
    assert!(remaining>Duration::from_secs(200)&&remaining<Duration::from_secs(249),"headers must not restart the five-minute first-event budget");
}

#[tokio::test]
async fn refused_connection_is_proven_not_submitted() {
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let address=listener.local_addr().unwrap();
    drop(listener);
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let result=send_inference(client.post(format!("http://{address}/responses")).body("original"),Duration::from_secs(2)).await;
    assert_eq!(result.err().map(|e| e.code),Some("native_connect_failed"));
}

#[tokio::test]
async fn stalled_tls_handshake_is_a_connection_timeout() {
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let address=listener.local_addr().unwrap();
    let server=thread::spawn(move||{
        let (_socket,_)=listener.accept().unwrap();
        thread::sleep(Duration::from_millis(300));
    });
    let client=HttpClientBuilder::new().without_request_logging().connect_timeout(Duration::from_millis(60)).build_direct().unwrap();
    let result=send_inference(client.post(format!("https://{address}/responses")).body("original"),Duration::from_secs(2)).await;
    assert_eq!(result.err().map(|e| e.code),Some("native_connect_timeout"));
    server.join().unwrap();
}

#[tokio::test]
async fn headers_timeout_after_sending_is_uncertain_and_not_connect_timeout() {
    let (url,server)=accept_request_and_stop(Duration::from_millis(300));
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let result=send_inference(client.post(url).body("original"),Duration::from_millis(100)).await;
    assert_eq!(result.err().map(|e| e.code),Some("native_request_timeout"));
    assert!(server.join().unwrap().ends_with("original"));
}

#[tokio::test]
async fn connection_lost_after_sending_does_not_claim_safe_replay() {
    let (url,server)=accept_request_and_stop(Duration::ZERO);
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let result=send_inference(client.post(url).body("original"),Duration::from_secs(2)).await;
    let value=serde_json::to_value(result.err().unwrap()).unwrap();
    assert_eq!(value["code"],"native_request_uncertain");
    assert_eq!(value["transport"]["preSend"],false);
    assert!(server.join().unwrap().ends_with("original"));
}

#[tokio::test]
async fn closed_tls_handshake_records_presend_evidence_without_exporting_request_details() {
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let address=listener.local_addr().unwrap();
    let server=thread::spawn(move||{
        let (mut socket,_)=listener.accept().unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut hello=[0;8192];let n=socket.read(&mut hello).unwrap();
        assert!(n>0);assert_eq!(hello[0],22); // TLS ClientHello, no HTTP POST.
    });
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let failure=send_inference(client.post(format!("https://{address}/responses?token=secret")).body("original"),Duration::from_secs(2)).await.err().unwrap();
    server.join().unwrap();
    let value=serde_json::to_value(failure).unwrap();
    assert_eq!(value["transport"]["preSend"],true,"{value}");
    assert_eq!(value["code"],"native_tls_error","{value}");
    assert_eq!(value["transport"]["causes"],serde_json::json!(["tls_handshake_eof"]),"{value}");
    for secret in ["127.0.0.1","token","original"] {assert!(!value.to_string().contains(secret));}
}

#[tokio::test]
async fn lost_response_retains_bounded_diagnostics_without_url_or_input() {
    let (url,server)=accept_request_and_stop(Duration::from_millis(30));
    let client=HttpClientBuilder::new().without_request_logging().build_direct().unwrap();
    let failure=send_inference(client.post(format!("{url}?token=private-token")).body("original"),Duration::from_secs(2)).await.err().unwrap();
    assert!(server.join().unwrap().ends_with("original"));
    let value=serde_json::to_value(failure).unwrap();
    assert_eq!(value["code"],"native_request_uncertain");
    assert_eq!(value["transport"]["stage"],"response_headers");
    assert_eq!(value["transport"]["kind"],"request");
    assert!(value["transport"]["elapsedMs"].as_u64().unwrap()>=20);
    assert!(value["transport"]["causes"].as_array().unwrap().iter().any(|v| v=="incomplete_message"));
    let encoded=value.to_string();
    for secret in ["127.0.0.1","private-token","original","responses"] {assert!(!encoded.contains(secret));}
}

fn accept_request_and_stop(delay:Duration)->(String,thread::JoinHandle<String>){
    let listener=TcpListener::bind("127.0.0.1:0").unwrap();
    let url=format!("http://{}/responses",listener.local_addr().unwrap());
    let server=thread::spawn(move||{
        let (mut socket,_)=listener.accept().unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut bytes=Vec::new();
        loop {
            let mut chunk=[0;1024];
            let n=socket.read(&mut chunk).unwrap();
            assert!(n>0);bytes.extend_from_slice(&chunk[..n]);
            if bytes.ends_with(b"original"){break;}
        }
        thread::sleep(delay);
        String::from_utf8(bytes).unwrap()
    });
    (url,server)
}

#[test]
fn setup_errors_do_not_request_transient_network_retries_or_expose_private_paths() {
    use cloustra_native_inference::client_build_failure;
    use codex_http_client::{BuildRouteAwareHttpClientError as Build,BuildCustomCaTransportError,ClientRouteClass};
    assert_eq!(client_build_failure(Build::InvalidProxyConfig {route_class:ClientRouteClass::Api}),"native_proxy_unavailable");
    assert_eq!(client_build_failure(Build::CustomCa(BuildCustomCaTransportError::InvalidCaFile {
        source_env:"SSL_CERT_FILE",path:"/private/never-expose.pem".into(),detail:"secret configuration".into()
    })),"native_tls_error");
}
