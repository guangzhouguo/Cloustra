// macOS development client. System WebKit renders original websites; this
// target has no privileged website bridge and no test certificate exceptions.
import AppKit
import BrowserCore
import WebKit

struct DevelopmentConfiguration: Decodable {
    let proxy: ProxyEndpoint
    let websiteProfile: UUID
    let homeProfile: UUID
    let homeURL: URL
}

@MainActor final class BrowserApplication: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var session: BrowserSession!
    let address = NSTextField()
    let tabPicker = NSPopUpButton()
    let content = NSView()
    let state = NSTextField(labelWithString: "开发验收版 · 本机后端；跨设备云端／直连尚未接入")
    var observations: [NSKeyValueObservation] = []
    var observedTab: UUID?
    let back = NSButton(title: "←", target: nil, action: #selector(goBack))
    let forward = NSButton(title: "→", target: nil, action: #selector(goForward))

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            guard CommandLine.arguments.count == 2 else { throw BrowserSession.invalidConfiguration }
            let config = try JSONDecoder().decode(DevelopmentConfiguration.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
            session = try BrowserSession(proxy: config.proxy, websiteProfile: config.websiteProfile, homeProfile: config.homeProfile, homeURL: config.homeURL)
            buildWindow(); buildMenus()
            session.onChange = { [weak self] in self?.showSelectedTab() }
            try session.showHome()
            window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        } catch { showError(error); NSApp.terminate(nil) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func button(_ label: String, _ action: Selector) -> NSButton { NSButton(title: label, target: self, action: action) }

    func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 800), styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "云舱浏览器 · 原生开发版"; window.minSize = NSSize(width: 640, height: 480); window.center()
        address.placeholderString = "输入网址或搜索词"; address.target = self; address.action = #selector(navigate)
        address.setContentHuggingPriority(.defaultLow, for: .horizontal)
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tabPicker.target = self; tabPicker.action = #selector(selectTab)
        back.target = self; forward.target = self
        let toolbar = NSStackView(views: [back, forward, button("刷新", #selector(reload)), button("云舱", #selector(home)), address, button("前往", #selector(navigate))])
        toolbar.spacing = 8
        let tabs = NSStackView(views: [tabPicker, button("＋", #selector(newTab)), button("关闭标签", #selector(closeTab))]); tabs.spacing = 8
        state.font = .systemFont(ofSize: 11); state.textColor = .secondaryLabelColor
        let root = NSStackView(views: [tabs, toolbar, state, content]); root.orientation = .vertical; root.alignment = .leading; root.spacing = 8
        root.edgeInsets = NSEdgeInsets(top: 10, left: 10, bottom: 0, right: 10)
        window.contentView = root
        for view in [tabs, toolbar, state, content] { view.translatesAutoresizingMaskIntoConstraints = false; view.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -20).isActive = true }
        content.heightAnchor.constraint(greaterThanOrEqualToConstant: 300).isActive = true
    }

    func buildMenus() {
        let main = NSMenu(), app = NSMenu(), file = NSMenu(), edit = NSMenu()
        func item(_ title: String, _ selector: Selector, _ key: String, menu: NSMenu) {
            let value = NSMenuItem(title: title, action: selector, keyEquivalent: key); value.target = self; menu.addItem(value)
        }
        item("退出云舱浏览器", #selector(quit), "q", menu: app)
        item("新建标签", #selector(newTab), "t", menu: file); item("关闭标签", #selector(closeTab), "w", menu: file)
        item("输入网址", #selector(focusAddress), "l", menu: file); item("刷新", #selector(reload), "r", menu: file)
        for (title, action, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(NSMenuItem(title: title, action: Selector(action), keyEquivalent: key))
        }
        for (title, submenu) in [("云舱浏览器", app), ("文件", file), ("编辑", edit)] { let entry = NSMenuItem(title: title, action: nil, keyEquivalent: ""); entry.submenu = submenu; main.addItem(entry) }
        NSApp.mainMenu = main
    }

    func showSelectedTab() {
        content.subviews.forEach { $0.removeFromSuperview() }
        if let tab = session.selected {
            let view = tab.engine.view; view.translatesAutoresizingMaskIntoConstraints = false; content.addSubview(view)
            NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: content.leadingAnchor), view.trailingAnchor.constraint(equalTo: content.trailingAnchor), view.topAnchor.constraint(equalTo: content.topAnchor), view.bottomAnchor.constraint(equalTo: content.bottomAnchor)])
            if observedTab != tab.id {
                observations = []; observedTab = tab.id
                observations = [
                    view.observe(\.url, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refreshChrome() } },
                    view.observe(\.title, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refreshChrome() } },
                    view.observe(\.isLoading, options: [.new]) { [weak self] _, _ in Task { @MainActor in self?.refreshChrome() } }
                ]
            }
        } else { observations = []; observedTab = nil }
        refreshChrome()
    }

    func refreshChrome() {
        let view = session.selected?.engine.view
        // Editing text belongs to the user; navigation observations must not
        // overwrite an unfinished address or force keyboard focus.
        if address.currentEditor() == nil { address.stringValue = view?.url?.absoluteString ?? "" }
        back.isEnabled = view?.canGoBack ?? false; forward.isEnabled = view?.canGoForward ?? false
        tabPicker.removeAllItems()
        for tab in session.tabs { tabPicker.addItem(withTitle: tab.engine.view.title ?? (tab.isButler ? "云舱" : "新标签")); tabPicker.lastItem?.representedObject = tab.id.uuidString }
        if let index = session.tabs.firstIndex(where: { $0.id == session.selected?.id }) { tabPicker.selectItem(at: index) }
        if let error = session.selected?.engine.failure { state.stringValue = error }
        else { state.stringValue = "开发验收版 · 本机后端；跨设备云端／直连尚未接入" }
    }

    @objc func navigate() {
        let input = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines); guard !input.isEmpty else { return }
        let url: URL?
        if input.hasPrefix("http://") || input.hasPrefix("https://") { url = URL(string: input) }
        else if !input.contains(" "), input.contains("."), !input.contains("://") { url = URL(string: "https://" + input) }
        else { var search = URLComponents(string: "https://www.google.com/search")!; search.queryItems = [URLQueryItem(name: "q", value: input)]; url = search.url }
        do { guard let url else { throw BrowserSession.invalidConfiguration }; try session.navigate(url) } catch { showError(error) }
    }
    @objc func newTab() { do { try session.newTab() } catch { showError(error) } }
    @objc func home() { do { try session.showHome() } catch { showError(error) } }
    @objc func closeTab() { if let tab = session.selected { session.close(tab.id) }; if session.tabs.isEmpty { newTab() } }
    @objc func selectTab() { if let value = tabPicker.selectedItem?.representedObject as? String, let id = UUID(uuidString: value) { session.select(id) } }
    @objc func reload() { do { try session.reload() } catch { showError(error) } }
    @objc func goBack() { session.selected?.engine.view.goBack() }
    @objc func goForward() { session.selected?.engine.view.goForward() }
    @objc func focusAddress() { window.makeFirstResponder(address); address.selectText(nil) }
    @objc func quit() { NSApp.terminate(nil) }
    func showError(_ error: Error) { let alert = NSAlert(); alert.messageText = "浏览器未能完成操作"; alert.informativeText = error.localizedDescription; alert.runModal() }
}

MainActor.assumeIsolated {
    let delegate = BrowserApplication(), app = NSApplication.shared
    app.setActivationPolicy(.regular); app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
}
