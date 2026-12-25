import Foundation
import WebKit
import MobileBrowserUI
import MobileCore

@MainActor func trustedHomeChecks() async throws {
    let home = URL(string: "https://butler.example/computers/fixture/")!
    let store = WKWebsiteDataStore.nonPersistent()
    let pairing = try TrustedHome(home: home, store: store)
    try isTrue(pairing.permitsNavigation(URL(string: "https://butler.example/computers/fixture/api/mobile/access")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example.attacker.test/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example:8445/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "http://butler.example/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://user@butler.example/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example/computers/another/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example/computers/fixture-evil/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example/computers/fixture/../another/")!))
    try isFalse(pairing.permitsNavigation(URL(string: "https://butler.example/computers/fixture/%2e%2e/another/")!))
    try throwsError(TrustedHome(home: URL(string: "http://butler.example/")!, store: store))
    try throwsError(TrustedHome(home: URL(string: "https://user@butler.example/")!, store: store))
    await pairing.refreshCredentials()
    try equal(pairing.connection?.request.value(forHTTPHeaderField: "Cookie"), nil)
    let cookie = HTTPCookie(properties: [.name: "__Host-butler-public", .value: "fixture", .domain: "butler.example", .path: "/", .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
    await withCheckedContinuation { waiter in store.httpCookieStore.setCookie(cookie) { waiter.resume() } }
    await pairing.refreshCredentials()
    try equal(pairing.connection?.request.url?.absoluteString, "wss://butler.example/computers/fixture/events")
    try equal(pairing.connection?.request.value(forHTTPHeaderField: "Cookie"), "__Host-butler-public=fixture")
    let proxy = try await pairing.makeCloudProxy()
    let endpoint = try await proxy.start()
    let client = try await Task.detached { try TestTCP(port: endpoint.port) }.value
    // A page logout removes the Cookie via native WebKit; an in-flight local
    // client must close even before it sends a CONNECT or any website data.
    await withCheckedContinuation { waiter in store.httpCookieStore.delete(cookie) { waiter.resume() } }
    await pairing.refreshCredentials()
    try equal(pairing.connection?.request.value(forHTTPHeaderField: "Cookie"), nil)
    try await Task.detached { defer { client.close() }; try equal(try client.untilEOF(), Data()) }.value
    await pairing.disconnect()
    try isFalse(pairing.hasCredentials)
    print("PASS trusted-home origin/path isolation, native HttpOnly pairing, logout closes proxy")
}
