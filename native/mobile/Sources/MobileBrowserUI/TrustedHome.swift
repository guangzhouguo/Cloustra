import Foundation
import Combine
import WebKit
import BrowserCore
import MobileCore

/// The sole source of native pairing credentials is this trusted home's
/// separate WebKit cookie store. Passwords stay in its original login page.
/// Website views never receive this store or a native script bridge.
@MainActor public final class TrustedHome: NSObject, ObservableObject, WKHTTPCookieStoreObserver {
    public let homeURL: URL
    public let engine: BrowserEngine
    @Published public private(set) var hasCredentials = false
    public private(set) var connection: CloudConnection?
    private let store: WKWebsiteDataStore
    private var proxies: [LoopbackProxy] = []
    private var revision = 0
    private var stopped = false

    public init(home: URL, store: WKWebsiteDataStore) throws {
        guard home.scheme == "https", home.host != nil, home.user == nil, home.password == nil,
              home.query == nil, home.fragment == nil, home.path.isEmpty || home.absoluteString.hasSuffix("/"),
              home.standardized.path == home.path else { throw MobileBrowserError.invalidPairing }
        homeURL = home; self.store = store
        let config = WKWebViewConfiguration(); config.websiteDataStore = store
        engine = BrowserEngine(configuration: config)
        super.init()
        engine.navigationPolicy = { [weak self] action in
            guard let self, !self.stopped, let url = action.request.url else { return .cancel }
            // Embedded resources retain normal browser origin rules; only the
            // trusted control page may own the top-level view.
            if action.targetFrame?.isMainFrame == true { return self.permitsNavigation(url) ? .allow : .cancel }
            return .allow
        }
        store.httpCookieStore.add(self)
    }

    public func permitsNavigation(_ url: URL) -> Bool {
        guard url.scheme == "https", url.host?.lowercased() == homeURL.host?.lowercased(),
              (url.port ?? 443) == (homeURL.port ?? 443), url.user == nil, url.password == nil else { return false }
        let homePath = homeURL.path
        let base = homePath.isEmpty || homePath == "/" ? "/" : homePath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let directory = base == "/" ? "/" : "/" + base + "/"
        let decodedPath = URLComponents(url: url, resolvingAgainstBaseURL: true)?.path ?? ""
        let path = decodedPath.isEmpty ? "/" : (decodedPath as NSString).standardizingPath
        return directory == "/" || path == String(directory.dropLast()) || path.hasPrefix(directory)
    }

    public func open() throws {
        guard !stopped else { throw MobileBrowserError.unavailable }
        if engine.failure != nil { try engine.reload(fallback: homeURL) }
        else if engine.view.url == nil { try engine.open(homeURL) }
        Task { await refreshCredentials() }
    }

    public func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { await refreshCredentials() }
    }

    public func refreshCredentials() async {
        guard !stopped else { return }
        revision += 1; let generation = revision
        let cookies = await store.httpCookieStore.allCookies()
        guard !stopped, generation == revision else { return }
        let candidates = cookies.compactMap { try? CloudConnection(home: homeURL, cookie: $0) }
        // Ambiguous pairing identities require a normal login, not guessing
        // which Mac/preview authority is meant by a leftover Cookie.
        let next = candidates.count == 1 ? candidates.first : nil
        let changed = connection?.request.value(forHTTPHeaderField: "Cookie") != next?.request.value(forHTTPHeaderField: "Cookie")
        connection = next; hasCredentials = next != nil
        if changed {
            let old = proxies; proxies = []
            for proxy in old { await proxy.stop() }
        }
    }

    /// This establishes only the TCP adapter. Callers must still qualify the
    /// complete route before providing it to the shipping browser workspace.
    public func makeCloudProxy() async throws -> LoopbackProxy {
        await refreshCredentials()
        guard !stopped, let connection else { throw MobileBrowserError.invalidPairing }
        let proxy = LoopbackProxy { host, port in try await CloudStream.open(connection: connection, host: host, port: port) }
        proxies.append(proxy)
        return proxy
    }

    #if os(iOS)
    func fileSyncCredentials() async throws -> NativeSyncCredentials {
        guard !stopped else { throw MobileBrowserError.unavailable }
        let cookies = await store.httpCookieStore.allCookies()
        let host = homeURL.host?.lowercased() ?? ""
        let allowed = cookies.filter { cookie in
            cookie.isHTTPOnly && cookie.isSecure && cookie.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == host && ["__Host-butler-public", "__Host-butler-session", "__Host-cloustra-account"].contains(cookie.name) && (cookie.expiresDate == nil || cookie.expiresDate! > Date())
        }
        guard !allowed.isEmpty else { throw NativeSyncFailure.message(mobileText("请先在主机页面登录或配对", "Please log in or pair on the Host page first")) }
        let value = allowed.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        let api = try NativeSyncHTTP(home: homeURL.absoluteString, credentials: NativeSyncCredentials(cookie: value, csrf: ""), wifiOnly: false)
        defer { api.cancel() }
        struct Handshake: Decodable { let csrfToken: String; let protocolVersion: Int; enum CodingKeys: String, CodingKey { case csrfToken; case protocolVersion = "protocol" } }
        let result = try await api.get("files/sync/session", as: Handshake.self)
        guard result.protocolVersion == 1 else { throw NativeSyncFailure.message(mobileText("请更新主机的同步服务", "Please update the synchronization service of the Host")) }
        return NativeSyncCredentials(cookie: value, csrf: result.csrfToken)
    }
    #endif

    public func disconnect() async {
        guard !stopped else { return }; stopped = true; revision += 1
        store.httpCookieStore.remove(self)
        engine.view.stopLoading(); connection = nil; hasCredentials = false
        let old = proxies; proxies = []
        for proxy in old { await proxy.stop() }
    }
}
