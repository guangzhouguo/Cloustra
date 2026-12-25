import Foundation
import WebKit
import BrowserCore
import MobileCore
import Security

@MainActor private final class PageFixtureDelegate: NSObject, WKNavigationDelegate {
    let anchor: Data
    var failure: Error?
    init(anchor: Data) { self.anchor = anchor }
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           challenge.protectionSpace.host == "mobile-origin.test", let trust = challenge.protectionSpace.serverTrust,
           let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
           SecCertificateCopyData(leaf) as Data == anchor {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else { completionHandler(.performDefaultHandling, nil) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failure = error }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failure = error }
}

@MainActor func nativePageIntegration(open: @escaping @Sendable (String, Int) async throws -> CloudStream, anchor: Data) async throws {
    // The runner owns this unique profile and removes it in a fresh process
    // after WebKit has released it; removing a live network store is rejected.
    let profile = UUID(uuidString: ProcessInfo.processInfo.environment["BUTLER_MOBILE_TEST_PROFILE"]!)!
    try await runNativePageIntegration(open: open, anchor: anchor, store: WKWebsiteDataStore(forIdentifier: profile))
}

@MainActor func cleanupTestProfile(_ profile: UUID) async throws {
    let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
    let bootstrap = WKWebView(frame: .zero, configuration: config)
    try await WKWebsiteDataStore.remove(forIdentifier: profile)
    withExtendedLifetime(bootstrap) { }
}

@MainActor private func runNativePageIntegration(open: @escaping @Sendable (String, Int) async throws -> CloudStream, anchor: Data, store: WKWebsiteDataStore) async throws {
    let proxy = LoopbackProxy { host, port in try await open(host, port) }
    let endpoint = try await proxy.start()
    let engine = BrowserEngine(proxy: ProxyEndpoint(host: "127.0.0.1", port: endpoint.port, username: endpoint.username, password: endpoint.password), store: store)
    let delegate = PageFixtureDelegate(anchor: anchor)
    engine.view.navigationDelegate = delegate
    func waitForPage(_ path: String) async throws {
        for _ in 0..<200 {
            if let failure = delegate.failure { throw failure }
            if engine.view.url?.path == path, !engine.view.isLoading, engine.view.title == "Native mobile fixture" { return }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw CheckFailure(description: "native page timed out at \(path)")
    }
    do {
        try engine.open(URL(string: "https://mobile-origin.test/start")!)
        try await waitForPage("/start")
        for _ in 0..<2 {
            let text = try await engine.view.callAsyncJavaScript("return await (await fetch('/cached.txt')).text()", arguments: [:], in: nil, contentWorld: .page) as? String
            try equal(text, "cached original bytes")
        }
        // Runs an ordinary original-page form submission, not a browser URL
        // rewrite or a synthetic special case for any real search website.
        _ = try await engine.view.evaluateJavaScript("document.querySelector('input').value='gravity & waves';document.querySelector('form').requestSubmit();void 0")
        try await waitForPage("/search")
        try equal(try await engine.view.evaluateJavaScript("document.body.textContent") as? String, "SEARCH:gravity & waves")
        engine.view.goBack(); try await waitForPage("/start")
        try isTrue(engine.view.canGoForward)
        engine.view.goForward(); try await waitForPage("/search")
        try engine.open(URL(string: "http://mobile-origin.test/plaintext")!)
        try await waitForPage("/plaintext")
        print("PASS real WebKit → Swift CONNECT → WSS → original HTTP/TLS page, native form/history/cache")
        engine.view.stopLoading(); await proxy.stop()
    } catch { engine.view.stopLoading(); await proxy.stop(); throw error }
}
