import Foundation
import BrowserCore
import MobileBrowserUI
import MobileCore
import WebKit

@MainActor func workspaceChecks() throws {
    let unavailable = BrowserWorkspace()
    unavailable.address.text = "https://example.com/"
    unavailable.submitAddress()
    try equal(unavailable.tabs.count, 0)
    try equal(unavailable.activeView, nil)
    try isFalse(unavailable.canBrowse)
    try isTrue(unavailable.message != nil)
    print("PASS unqualified route cannot create or load website")

    let home = try TrustedHome(home: URL(string: "https://127.0.0.1:9/")!, store: .nonPersistent())
    let engine = home.engine
    engine.webView(engine.view, didFailProvisionalNavigation: nil, withError: URLError(.notConnectedToInternet))
    try isTrue(engine.view.url == nil && engine.failure != nil)
    try engine.reload(fallback: home.homeURL)
    try equal(engine.failure, nil)
    engine.view.stopLoading()
    let homeOnly = BrowserWorkspace(home: home)
    try isTrue(homeOnly.canOpenHome)
    try isFalse(homeOnly.canBrowse)
    // Opening the trusted app is independent of website route qualification.
    homeOnly.showHome()
    try isTrue(homeOnly.activeView === home.engine.view)
    try isFalse(homeOnly.canBrowse)
    homeOnly.address.text = "https://untrusted.example/"
    homeOnly.submitAddress()
    try isTrue(homeOnly.activeView === home.engine.view)
    try equal(homeOnly.tabs.count, 0)
    home.engine.view.stopLoading()
    print("PASS trusted Butler home is available without enabling unqualified websites")

    let session = try BrowserSession(proxy: ProxyEndpoint(host: "127.0.0.1", port: 9, username: "fixture", password: "fixture"), websiteProfile: UUID(), homeProfile: UUID(), homeURL: URL(string: "https://butler.example/")!)
    let workspace = BrowserWorkspace(session: session)
    workspace.newTab()
    let first = session.selected!, firstView = workspace.activeView
    try equal(first.engine.view.configuration.defaultWebpagePreferences.preferredContentMode, .desktop)
    workspace.newTab()
    let second = session.selected!
    workspace.address.beginEditing(); workspace.address.text = "unfinished"
    workspace.select(first.id)
    try isTrue(workspace.activeView === firstView)
    try equal(session.tabs.count, 2)
    try equal(workspace.address.text, "")
    try isFalse(workspace.address.isEditing)
    workspace.select(second.id)
    workspace.close(second.id)
    try isTrue(workspace.activeView === firstView)
    try equal(session.tabs.count, 1)
    workspace.close(first.id)
    try equal(session.tabs.count, 0)
    print("PASS real WKWebView retained on tab switching and closing")
    let paired = BrowserWorkspace(session: session, home: home)
    paired.showHome()
    paired.address.text = "https://127.0.0.1:9/"
    paired.submitAddress()
    try isTrue(paired.activeView === session.selected?.engine.view)
    try isFalse(paired.activeView === home.engine.view)
    try equal(session.tabs.count, 1)
    let selected = session.selected!.engine
    selected.webView(selected.view, didFailProvisionalNavigation: nil, withError: URLError(.notConnectedToInternet))
    try isTrue(paired.message != nil)
    paired.reload()
    try equal(paired.message, nil)
    selected.webView(selected.view, didFail: nil, withError: URLError(.cancelled))
    try equal(paired.message, nil)
    session.close(session.selected!.id)
    print("PASS address submission leaves trusted home, navigation failure is visible, cancellation is quiet")
}
