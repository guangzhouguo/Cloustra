import Foundation
import Combine
import WebKit
import BrowserCore
import MobileCore

public struct BrowserTabItem: Identifiable {
    public let id: UUID
    public let title: String
}

/// The connection owner supplies a session only after its routing gate passes.
/// The universal application currently supplies none: no silent device-network
/// fallback while the Network Extension is still awaiting implementation.
@MainActor public final class BrowserWorkspace: ObservableObject {
    @Published public var address = AddressDraft()
    @Published public private(set) var tabs: [BrowserTabItem] = []
    @Published public private(set) var selectedID: UUID?
    @Published public private(set) var canGoBack = false
    @Published public private(set) var canGoForward = false
    @Published public private(set) var isLoading = false
    @Published public private(set) var progress = 0.0
    @Published public private(set) var message: String?
    private let session: BrowserSession?
    private let home: TrustedHome?
    private var showingHome = false
    private var observations: [NSKeyValueObservation] = []

    public var canBrowse: Bool { session != nil }
    public var canOpenHome: Bool { home != nil || session != nil }
    public var activeView: WKWebView? { showingHome ? home?.engine.view : session?.selected?.engine.view }

    public init(session: BrowserSession? = nil, home: TrustedHome? = nil, startupMessage: String? = nil) {
        self.session = session; self.home = home; message = startupMessage
        session?.onChange = { [weak self] in self?.bindPages() }
        bindPages()
    }

    public func submitAddress() {
        guard let session else { message = MobileBrowserError.unavailable.localizedDescription; return }
        do {
            let url = try BrowserAddress.resolve(address.text)
            address.endEditing()
            if showingHome {
                try session.newTab(url: url); showingHome = false; refresh()
            } else { try session.navigate(url) }
            message = nil
        } catch { message = error.localizedDescription }
    }

    public func newTab() { showingHome = false; perform { try $0.newTab() } }
    public func showHome() {
        if let home {
            do { try home.open(); showingHome = true; message = nil; refresh() }
            catch { message = error.localizedDescription }
        } else { perform { try $0.showHome() } }
    }
    public func select(_ id: UUID) { showingHome = false; session?.select(id) }
    public func close(_ id: UUID) { session?.close(id) }
    public func back() { message = nil; activeView?.goBack() }
    public func forward() { message = nil; activeView?.goForward() }
    public func reload() {
        message = nil
        guard let view = activeView else { return }
        if view.isLoading { view.stopLoading(); return }
        do {
            if showingHome, let home { try home.engine.reload(fallback: home.homeURL) }
            else { try session?.reload() }
        } catch { message = error.localizedDescription }
    }
    public func clearMessage() { message = nil }

    private func perform(_ body: (BrowserSession) throws -> Void) {
        guard let session else { message = MobileBrowserError.unavailable.localizedDescription; return }
        do { try body(session); message = nil } catch { message = error.localizedDescription }
    }

    private func bindPages() {
        observations = []
        let engines = (session?.tabs.map { $0.engine } ?? []) + (home.map { [$0.engine] } ?? [])
        for engine in engines {
            let page = engine.view
            engine.onFailure = { [weak self, weak engine] description in
                guard let self, let engine, self.activeView === engine.view else { return }
                self.message = description
            }
            observations += [
                page.observe(\.url, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
                page.observe(\.title, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
                page.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
                page.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
                page.observe(\.isLoading, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } },
                page.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refresh() } }
            ]
        }
        refresh()
    }

    private func refresh() {
        tabs = session?.tabs.map { BrowserTabItem(id: $0.id, title: $0.engine.view.title ?? ($0.isButler ? mobileText("云舱", "Cloustra") : mobileText("新标签", "New tab"))) } ?? []
        selectedID = showingHome ? nil : session?.selected?.id
        address.observe(tab: selectedID, url: activeView?.url?.absoluteString ?? "")
        canGoBack = activeView?.canGoBack ?? false; canGoForward = activeView?.canGoForward ?? false
        isLoading = activeView?.isLoading ?? false; progress = activeView?.estimatedProgress ?? 0
    }
}
