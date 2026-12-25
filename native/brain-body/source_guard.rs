//! Owner-source gate used immediately before native tool dispatch.
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const DENIED: &str = "Cloustra owner source is unavailable; tool execution stopped.";

pub async fn check(endpoint: Option<String>, token: Option<String>) -> Result<(), &'static str> {
    let endpoint = endpoint.ok_or(DENIED)?;
    let token = token.ok_or(DENIED)?;
    let url = url::Url::parse(&endpoint).map_err(|_| DENIED)?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1")
        || !url.username().is_empty() || url.password().is_some()
        || url.path() != "/v1/authorize" || url.query().is_some() || url.fragment().is_some()
        || token.len() != 43 || !token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    { return Err(DENIED); }
    let port = url.port().filter(|p| *p > 0).ok_or(DENIED)?;
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut socket = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await.map_err(|_| DENIED)?;
        let request = format!("POST /v1/authorize HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        socket.write_all(request.as_bytes()).await.map_err(|_| DENIED)?;
        let mut response = Vec::new();
        loop {
            if response.len() >= 4096 { return Err(DENIED); }
            response.push(socket.read_u8().await.map_err(|_| DENIED)?);
            if response.ends_with(b"\r\n\r\n") { break; }
        }
        let response = std::str::from_utf8(&response).map_err(|_| DENIED)?;
        let mut status = response.split("\r\n").next().ok_or(DENIED)?.splitn(3, ' ');
        if !matches!(status.next(), Some("HTTP/1.1") | Some("HTTP/1.0")) || status.next() != Some("204") { return Err(DENIED); }
        Ok(())
    }).await.map_err(|_| DENIED)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn endpoint(status: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = server.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let mut request = Vec::new();
            loop {
                let byte = socket.read_u8().await.unwrap();
                request.push(byte);
                if request.ends_with(b"\r\n\r\n") { break; }
            }
            socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            String::from_utf8(request).unwrap()
        });
        (format!("http://{address}/v1/authorize"), task)
    }

    #[tokio::test]
    async fn rejected_or_unreachable_source_never_authorizes_a_tool() {
        let (url, server) = endpoint("403 Forbidden").await;
        assert_eq!(check(Some(url), Some("x".repeat(43))).await, Err(DENIED));
        server.await.unwrap();
        assert_eq!(check(Some("http://127.0.0.1:1/v1/authorize".into()), Some("x".repeat(43))).await, Err(DENIED));
    }

    #[tokio::test]
    async fn accepts_only_authenticated_loopback_no_content_receipt() {
        let (url, server) = endpoint("204 No Content").await;
        assert_eq!(check(Some(url), Some("x".repeat(43))).await, Ok(()));
        let request = server.await.unwrap();
        assert!(request.starts_with("POST /v1/authorize HTTP/1.1\r\n"));
        assert!(request.contains(&format!("Authorization: Bearer {}\r\n", "x".repeat(43))));
    }

    #[tokio::test]
    async fn missing_partial_or_redirected_binding_is_rejected() {
        assert_eq!(check(None, None).await, Err(DENIED));
        assert_eq!(check(Some("http://127.0.0.1:1/v1/authorize".into()), None).await, Err(DENIED));
        assert_eq!(check(None, Some("x".repeat(43))).await, Err(DENIED));
        for url in ["https://example.com/v1/authorize", "http://127.0.0.1:1/v1/responses", "http://user@127.0.0.1:1/v1/authorize", "http://127.0.0.1:1/v1/authorize?q=1"] {
            assert_eq!(check(Some(url.into()), Some("x".repeat(43))).await, Err(DENIED));
        }
        let (url, server) = endpoint("302 Found").await;
        assert_eq!(check(Some(url), Some("x".repeat(43))).await, Err(DENIED));
        server.await.unwrap();
    }
}
