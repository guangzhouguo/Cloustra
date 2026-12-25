// Development-only qualification driver. stdin/stdout belong to the test
// runner; no network control endpoint or message bridge is exposed to websites.
import AppKit
import BrowserCore
import WebKit

@MainActor final class Probe: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var session: BrowserSession!
    var engine: BrowserEngine { session.selected!.engine }
    var fixtureCertificate: Data?
    var navigationFailure: String?
    func applicationDidFinishLaunching(_ notification: Notification) {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--cleanup-profile", let id = UUID(uuidString: CommandLine.arguments[2]) {
            // Initialize WebKit before invoking its store-management API in a
            // fresh AppKit process; no page or persistent store is opened.
            let bootstrap = WKWebView(frame: .zero, configuration: {
                let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent(); return config
            }())
            Task { do { try await WKWebsiteDataStore.remove(forIdentifier: id); send(["removed": true]) }
                catch { send(["error": error.localizedDescription]) }; NSApp.terminate(nil) }
            window = NSWindow(); window.contentView = bootstrap
            return
        }
        do {
            guard CommandLine.arguments.count == 2 else { throw NSError(domain: "probe", code: 1) }
            let config = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
            let proxy = try JSONDecoder().decode(ProxyEndpoint.self, from: config)
            let options = try JSONSerialization.jsonObject(with: config) as? [String: Any]
            fixtureCertificate = (options?["fixtureCertificate"] as? String).flatMap { Data(base64Encoded: $0) }
            session = try BrowserSession(proxy: proxy, websiteProfile: UUID(uuidString: options?["fixtureProfileID"] as! String)!, homeProfile: UUID(uuidString: options?["fixtureHomeProfileID"] as! String)!, homeURL: URL(string: options?["homeURL"] as! String)!)
            try session.newTab()
            window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 800), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.title = "云舱原生浏览器 · 网络验收"
            window.contentView = engine.view
            window.center()
            window.makeKeyAndOrderFront(nil)
            session.onChange = { [weak self] in
                guard let self, let view = self.session.selected?.engine.view else { return }
                view.navigationDelegate = self
                self.window.contentView = view
            }
            session.onChange?()
            NSApp.activate(ignoringOtherApps: true)
            send(["ready": true])
            Task.detached { [weak self] in
                while let line = readLine() {
                    await self?.command(line)
                }
                await MainActor.run { NSApp.terminate(nil) }
            }
        } catch { send(["error": "Probe configuration failed"]); NSApp.terminate(nil) }
    }
    // The test driver alone trusts the exact ephemeral fixture leaf. The
    // shipping BrowserCore never overrides website TLS validation.
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           ["native-a.test", "native-b.test"].contains(challenge.protectionSpace.host),
           let expected = fixtureCertificate,
           let trust = challenge.protectionSpace.serverTrust,
           let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
           let leaf = chain.first, (SecCertificateCopyData(leaf) as Data) == expected {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else { completionHandler(.performDefaultHandling, nil) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { navigationFailure = error.localizedDescription }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { navigationFailure = error.localizedDescription }
    func send(_ value: [String: Any]) {
        guard let bytes = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return }
        FileHandle.standardOutput.write(bytes + Data([10]))
    }
    func command(_ line: String) async {
        guard let data = line.data(using: .utf8), let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = message["id"] as? Int else { return }
        do {
            switch message["op"] as? String {
            case "open": navigationFailure = nil; try engine.open(URL(string: message["url"] as! String)!); send(["id": id, "ok": true])
            case "evaluate":
                let value = try await engine.view.evaluateJavaScript(message["script"] as! String)
                send(["id": id, "value": value ?? NSNull()])
            case "read":
                let snapshot = try await engine.read()
                let value = try JSONSerialization.jsonObject(with: JSONEncoder().encode(snapshot))
                send(["id": id, "value": value])
            case "status": send(["id": id, "value": ["url": engine.view.url?.absoluteString ?? "", "title": engine.view.title ?? "", "loading": engine.view.isLoading, "error": navigationFailure ?? engine.failure ?? ""]])
            case "back": engine.view.goBack(); send(["id": id, "ok": true])
            case "forward": engine.view.goForward(); send(["id": id, "ok": true])
            case "tab-current": send(["id": id, "value": session.selected!.id.uuidString])
            case "tab-new": let tab = try session.newTab(url: URL(string: message["url"] as! String)!); send(["id": id, "value": tab.id.uuidString])
            case "tab-select": session.select(UUID(uuidString: message["tab"] as! String)!); send(["id": id, "ok": true])
            case "tab-close": session.close(UUID(uuidString: message["tab"] as! String)!); send(["id": id, "ok": true])
            case "quit": send(["id": id, "ok": true]); NSApp.terminate(nil)
            default: send(["id": id, "error": "Unknown probe operation"])
            }
        } catch { send(["id": id, "error": error.localizedDescription]) }
    }
}
MainActor.assumeIsolated {
    let delegate = Probe()
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
}
