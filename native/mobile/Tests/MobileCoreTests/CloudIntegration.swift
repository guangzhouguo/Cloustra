import Foundation
import Security
import MobileCore

// The fixture anchor is used only by this test process; no system trust edits
// or production certificate exceptions. Redirects delegate to production code.
final class FixtureTrust: NSObject, URLSessionDelegate, URLSessionTaskDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
    let certificate: SecCertificate
    let redirects = CloudSessionDelegate()
    init(der: Data) { certificate = SecCertificateCreateWithData(nil, der as CFData)! }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else { completionHandler(.performDefaultHandling, nil); return }
        SecTrustSetAnchorCertificates(trust, [certificate] as CFArray)
        SecTrustSetAnchorCertificatesOnly(trust, true)
        var error: CFError?
        if SecTrustEvaluateWithError(trust, &error) { completionHandler(.useCredential, URLCredential(trust: trust)) }
        else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
        redirects.urlSession(session, webSocketTask: webSocketTask, didOpenWithProtocol: protocolName)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        redirects.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request, completionHandler: completionHandler)
    }
}

func cloudIntegration() async throws {
    guard let endpoint = ProcessInfo.processInfo.environment["BUTLER_MOBILE_TEST_ENDPOINT"],
          let anchor = ProcessInfo.processInfo.environment["BUTLER_MOBILE_TEST_ANCHOR"] else { return }
    let home = URL(string: endpoint)!
    let cookie = HTTPCookie(properties: [.name: "__Host-butler-public-fixture", .value: "fixture", .domain: home.host!, .path: "/", .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
    let connection = try CloudConnection(home: home, cookie: cookie)
    func open(_ host: String, path: String? = nil) async throws -> CloudStream {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        let session = URLSession(configuration: config, delegate: FixtureTrust(der: try Data(contentsOf: URL(fileURLWithPath: anchor))), delegateQueue: nil)
        var request = connection.request
        if let path { request.url = URL(string: path, relativeTo: request.url)!.absoluteURL }
        return try await CloudStream.connect(request: request, session: session, host: host, port: 443)
    }
    let stream = try await open("echo.example")
    let payload = Data((0..<16384).map { UInt8($0 % 251) })
    for _ in 0..<20 {
        try await stream.send(payload)
        try equal(try await stream.receive(), payload)
    }
    try await stream.finish()
    try equal(try await stream.receive(), Data("last bytes".utf8))
    try equal(try await stream.receive(), nil)
    await stream.cancel()
    print("PASS TLS websocket 320 KiB original bytes + half-close tail")

    for host in ["early.example", "oversize.example", "wrongcontrol.example"] {
        do {
            let invalid = try await open(host)
            _ = try await invalid.receive()
            await invalid.cancel()
            throw CheckFailure(description: "accepted invalid carrier \(host)")
        } catch is CheckFailure { throw CheckFailure(description: "invalid stream accepted") }
          catch { }
    }
    print("PASS malformed carrier closes")
    let pending = try await open("idle.example")
    let receiver = Task { try await pending.receive() }
    try await Task.sleep(nanoseconds: 30_000_000)
    receiver.cancel()
    do { _ = try await receiver.value; throw CheckFailure(description: "cancel did not interrupt receive") }
    catch is CheckFailure { throw CheckFailure(description: "cancel did not interrupt receive") }
    catch { }
    print("PASS cancellation interrupts pending receive")
    do {
        let redirected = try await open("echo.example", path: "/redirect")
        await redirected.cancel()
        throw CheckFailure(description: "followed credential redirect")
    } catch is CheckFailure { throw CheckFailure(description: "followed credential redirect") }
      catch { }
    print("PASS authenticated redirect denied")
    do {
        let rejected = try await open("127.0.0.1", path: "/gateway")
        await rejected.cancel()
        throw CheckFailure(description: "production gateway allowed loopback")
    } catch is CheckFailure { throw CheckFailure(description: "production gateway allowed loopback") } catch { }
    print("PASS production gateway public-destination policy rejects loopback")
    try await loopbackIntegration(open: { host, port in
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false; config.httpCookieStorage = nil
        let session = URLSession(configuration: config, delegate: FixtureTrust(der: try Data(contentsOf: URL(fileURLWithPath: anchor))), delegateQueue: nil)
        return try await CloudStream.connect(request: connection.request, session: session, host: host, port: port)
    })
    try await nativePageIntegration(open: { host, port in
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false; config.httpCookieStorage = nil
        let session = URLSession(configuration: config, delegate: FixtureTrust(der: try Data(contentsOf: URL(fileURLWithPath: anchor))), delegateQueue: nil)
        var request = connection.request; request.url = URL(string: "/gateway", relativeTo: request.url)!.absoluteURL
        return try await CloudStream.connect(request: request, session: session, host: host, port: port)
    }, anchor: Data(contentsOf: URL(fileURLWithPath: anchor)))
}
