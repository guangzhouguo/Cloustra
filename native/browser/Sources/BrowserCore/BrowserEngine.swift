import Foundation
import Network
import WebKit

public struct ProxyEndpoint: Codable, Sendable {
    public let host: String
    public let port: UInt16
    public let username: String
    public let password: String

    public init(host: String, port: UInt16, username: String, password: String) {
        self.host = host; self.port = port; self.username = username; self.password = password
    }
}

/// One engine owns one real page. There are no content scripts, custom schemes,
/// source URL rewrites or website-to-native message handlers in this view.
@MainActor public final class BrowserEngine: NSObject, WKNavigationDelegate {
    public let view: WKWebView
    public private(set) var failure: String?
    public var onFailure: ((String) -> Void)?
    public var navigationPolicy: ((WKNavigationAction) -> WKNavigationActionPolicy)?

    public static func configureProxy(_ proxy: ProxyEndpoint, store: WKWebsiteDataStore) {
        var route = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: .init(proxy.host), port: .init(rawValue: proxy.port)!))
        route.allowFailover = false
        route.applyCredential(username: proxy.username, password: proxy.password)
        store.proxyConfigurations = [route]
    }

    public convenience init(proxy: ProxyEndpoint, store: WKWebsiteDataStore) {
        Self.configureProxy(proxy, store: store)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        self.init(configuration: config)
    }

    public init(configuration config: WKWebViewConfiguration) {
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.defaultWebpagePreferences.preferredContentMode = .desktop
        #if os(iOS)
        config.allowsInlineMediaPlayback = true
        // Native pinch zoom, including pages that set user-scalable=no. Do not
        // inject viewport scripts or apply transforms to a reconstructed page.
        config.ignoresViewportScaleLimits = true
        #endif
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = true
    }

    public func open(_ url: URL) throws {
        guard ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.user == nil, url.password == nil else {
            throw NSError(domain: "ButlerBrowser", code: 1, userInfo: [NSLocalizedDescriptionKey: "请输入 HTTP(S) 网址。"])
        }
        failure = nil
        view.load(URLRequest(url: url))
    }

    public func reload(fallback: URL?) throws {
        if let fallback, view.url == nil { try open(fallback); return }
        if view.reload() == nil, let fallback { try open(fallback) }
    }

    /// Runs fixed read-only code in an isolated world. A CLI cannot supply its
    /// own script, invoke the Butler bridge or cause a second page load here.
    public func read(maxCharacters: Int = 40_000) async throws -> PageSnapshot {
        guard !view.isLoading, let url = view.url, ["http", "https"].contains(url.scheme) else {
            throw NSError(domain: "ButlerBrowser", code: 2, userInfo: [NSLocalizedDescriptionKey: "页面尚未就绪，请稍后读取。"])
        }
        let raw = try await view.callAsyncJavaScript("""
            const text = document.body?.innerText || '';
            return {title:document.title,text:text.slice(0,limit),truncated:text.length>limit,
              links:Array.from(document.querySelectorAll('a[href]')).slice(0,200)
                .map(a=>({text:(a.innerText||'').slice(0,500),url:a.href}))};
            """, arguments: ["limit": min(max(maxCharacters, 1), 50_000)], in: nil, contentWorld: .world(name: "Butler.ReadOnly"))
        guard !view.isLoading, view.url == url, var value = raw as? [String: Any] else {
            throw NSError(domain: "ButlerBrowser", code: 3, userInfo: [NSLocalizedDescriptionKey: "读取时页面发生跳转，请重新读取。"])
        }
        value["url"] = url.absoluteString
        return try JSONDecoder().decode(PageSnapshot.self, from: JSONSerialization.data(withJSONObject: value))
    }

    private func report(_ error: Error) {
        let value = error as NSError
        // A user's stop/back/navigation replacement is not a connection error.
        guard value.domain != NSURLErrorDomain || value.code != NSURLErrorCancelled else { return }
        failure = error.localizedDescription; onFailure?(error.localizedDescription)
    }
    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { report(error) }
    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { report(error) }
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        report(NSError(domain: "ButlerBrowser", code: 6, userInfo: [NSLocalizedDescriptionKey: "页面进程已停止，请重新加载此标签。"] ))
    }
    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { failure = nil }
    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationPolicy?(navigationAction) ?? .allow)
    }
}
