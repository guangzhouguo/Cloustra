import SwiftUI
import MobileBrowserUI
import WebKit

@main @MainActor struct ButlerMobileApp: App {
    // The trusted Butler control page is usable independently. Arbitrary site
    // browsing still awaits a qualified system route; no implicit fallback.
    @StateObject private var workspace: BrowserWorkspace
    init() {
        _ = NativeFileSyncController.shared
        let key = "butler.mobile.homeProfile.v1"
        let profile = UserDefaults.standard.string(forKey: key).flatMap(UUID.init(uuidString:)) ?? UUID()
        UserDefaults.standard.set(profile.uuidString, forKey: key)
        do {
            let home = try TrustedHome(home: URL(string: "https://124.222.223.85:8445/")!, store: WKWebsiteDataStore(forIdentifier: profile))
            _workspace = StateObject(wrappedValue: BrowserWorkspace(home: home))
        } catch { _workspace = StateObject(wrappedValue: BrowserWorkspace(startupMessage: error.localizedDescription)) }
    }
    var body: some Scene {
        WindowGroup {
            BrowserShell(workspace: workspace)
        }
    }
}
