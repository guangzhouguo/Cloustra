import Foundation
import WebKit

@MainActor public final class BrowserTab {
    public let id = UUID()
    public let engine: BrowserEngine
    public let isButler: Bool
    init(engine: BrowserEngine, isButler: Bool) { self.engine = engine; self.isButler = isButler }
}

/// Retains real page instances. The Butler home and websites never share a
/// website data store or a native script bridge. No application-center bridge
/// is installed by this development shell.
@MainActor public final class BrowserSession: NSObject, WKUIDelegate {
    public private(set) var tabs: [BrowserTab] = []
    public private(set) var selected: BrowserTab?
    public var onChange: (() -> Void)?
    public let homeURL: URL
    private let websiteStore: WKWebsiteDataStore
    private let homeStore: WKWebsiteDataStore

    public init(proxy: ProxyEndpoint, websiteProfile: UUID, homeProfile: UUID, homeURL: URL) throws {
        let emptyProfile = UUID(uuidString: "00000000-0000-0000-0000-000000000000")!
        guard websiteProfile != homeProfile, websiteProfile != emptyProfile, homeProfile != emptyProfile,
              ["http", "https"].contains(homeURL.scheme), homeURL.host != nil,
              homeURL.user == nil, homeURL.password == nil else { throw Self.invalidConfiguration }
        self.homeURL = homeURL
        websiteStore = WKWebsiteDataStore(forIdentifier: websiteProfile)
        homeStore = WKWebsiteDataStore(forIdentifier: homeProfile)
        // Set once before creating any tabs; repeatedly setting it can interrupt
        // requests in other WebViews using the same store.
        BrowserEngine.configureProxy(proxy, store: websiteStore)
        homeStore.proxyConfigurations = [] // The paired control-plane endpoint.
        super.init()
    }

    public static var invalidConfiguration: Error { NSError(domain: "ButlerBrowser", code: 4, userInfo: [NSLocalizedDescriptionKey: "浏览器配置无效。"] ) }

    @discardableResult public func newTab(url: URL? = nil) throws -> BrowserTab {
        if let url { try validate(url) }
        let config = WKWebViewConfiguration(); config.websiteDataStore = websiteStore
        let tab = try add(configuration: config, isButler: false)
        if let url { try tab.engine.open(url) }
        return tab
    }

    @discardableResult public func showHome() throws -> BrowserTab {
        if let tab = tabs.first(where: { $0.isButler }) {
            select(tab.id)
            if tab.engine.failure != nil { try tab.engine.reload(fallback: homeURL) }
            return tab
        }
        let config = WKWebViewConfiguration(); config.websiteDataStore = homeStore
        let tab = try add(configuration: config, isButler: true)
        try tab.engine.open(homeURL); return tab
    }

    public func reload() throws {
        guard let selected else { return }
        try selected.engine.reload(fallback: selected.isButler ? homeURL : nil)
    }

    public func navigate(_ url: URL) throws {
        try validate(url)
        if selected?.isButler == true && !sameHomeOrigin(url) { try newTab(url: url); return }
        if let tab = selected { try tab.engine.open(url) } else { try newTab(url: url) }
    }

    public func select(_ id: UUID) {
        guard let tab = tabs.first(where: { $0.id == id }) else { return }
        selected = tab; onChange?()
    }

    public func close(_ id: UUID) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        let tab = tabs.remove(at: index); tab.engine.view.stopLoading(); tab.engine.view.uiDelegate = nil
        if selected?.id == id { selected = tabs.isEmpty ? nil : tabs[min(index, tabs.count - 1)] }
        onChange?()
    }

    private func validate(_ url: URL) throws {
        guard ["http", "https"].contains(url.scheme), url.host != nil, url.user == nil, url.password == nil else { throw Self.invalidConfiguration }
    }

    private func sameHomeOrigin(_ url: URL) -> Bool {
        func port(_ value: URL) -> Int { value.port ?? (value.scheme == "https" ? 443 : 80) }
        return url.scheme == homeURL.scheme && url.host?.lowercased() == homeURL.host?.lowercased() && port(url) == port(homeURL)
    }

    private func add(configuration: WKWebViewConfiguration, isButler: Bool) throws -> BrowserTab {
        guard tabs.count < 32 else { throw NSError(domain: "ButlerBrowser", code: 5, userInfo: [NSLocalizedDescriptionKey: "请先关闭一些标签。"] ) }
        let engine = BrowserEngine(configuration: configuration), tab = BrowserTab(engine: engine, isButler: isButler)
        engine.view.uiDelegate = self
        engine.navigationPolicy = { [weak self] action in
            guard let self, let url = action.request.url else { return .cancel }
            guard ["http", "https", "about", "blob", "data"].contains(url.scheme) else { return .cancel }
            if isButler, action.targetFrame?.isMainFrame == true, !self.sameHomeOrigin(url) {
                if action.navigationType == .linkActivated { _ = try? self.newTab(url: url) }
                return .cancel
            }
            return .allow
        }
        tabs.append(tab); selected = tab; onChange?(); return tab
    }

    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil,
              let source = tabs.first(where: { $0.engine.view === webView }) else { return nil }
        if source.isButler {
            // Never let an untrusted popup inherit the Butler profile.
            if let url = navigationAction.request.url { _ = try? newTab(url: url) }
            return nil
        }
        // Use WebKit's supplied configuration to retain native opener semantics.
        return try? add(configuration: configuration, isButler: false).engine.view
    }

    public func webViewDidClose(_ webView: WKWebView) {
        if let tab = tabs.first(where: { $0.engine.view === webView }) { close(tab.id) }
    }
}
