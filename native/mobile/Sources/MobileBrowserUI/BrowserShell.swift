import SwiftUI
import MobileCore

@MainActor public struct BrowserShell: View {
    @ObservedObject private var workspace: BrowserWorkspace
    @State private var showFileSync = false
    @FocusState private var editingAddress: Bool
    @Environment(\.colorScheme) private var scheme
    private var accent: Color { scheme == .dark ? Color(red: 0.65, green: 0.78, blue: 1.0) : Color(red: 0.125, green: 0.365, blue: 0.804) }
    private var canvas: Color { scheme == .dark ? Color(white: 0.09) : Color(white: 0.965) }
    private var surface: Color { scheme == .dark ? Color(red: 0.14, green: 0.16, blue: 0.19) : .white }
    private var chrome: Color { scheme == .dark ? Color(red: 0.11, green: 0.125, blue: 0.15) : Color(red: 0.94, green: 0.95, blue: 0.96) }

    public init(workspace: BrowserWorkspace) { self.workspace = workspace }

    public var body: some View {
        GeometryReader { geometry in
            let layout = BrowserLayout(width: geometry.size.width)
            VStack(spacing: 0) {
                desktopTabs(layout: layout)
                addressBar
                if workspace.isLoading { ProgressView(value: workspace.progress).tint(accent) }
                if let message = workspace.message {
                    HStack {
                        Text(message).font(.callout)
                        Spacer()
                        Button(mobileText("关闭", "Close"), action: workspace.clearMessage)
                    }.padding(10).background(Color.orange.opacity(scheme == .dark ? 0.2 : 0.12)).accessibilityIdentifier("connection-message")
                }
                pageContent.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(canvas).tint(accent)
            #if os(iOS)
            .sheet(isPresented: $showFileSync) { NativeFileSyncView(controller: .shared).tint(accent) }
            #endif
            .onChange(of: editingAddress) { _, editing in
                if editing { workspace.address.beginEditing() } else { workspace.address.endEditing() }
            }
            .onChange(of: workspace.selectedID) { _, _ in editingAddress = false }
        }
    }

    private func desktopTabs(layout: BrowserLayout) -> some View {
        HStack(spacing: 4) {
            Button(action: workspace.showHome) {
                if layout.compactControls { Image(systemName: "circle.inset.filled").frame(width: 32, height: 36) }
                else { Label(mobileText("云舱", "Cloustra"), systemImage: "circle.inset.filled").padding(.horizontal, 8).frame(height: 36) }
            }.disabled(!workspace.canOpenHome).accessibilityLabel(mobileText("打开云舱", "Open Cloustra"))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 5) {
                    ForEach(workspace.tabs) { tab in
                        HStack(spacing: 0) {
                            Button(tab.title) { workspace.select(tab.id) }.lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
                            Button { workspace.close(tab.id) } label: { Image(systemName: "xmark").frame(width: 36, height: 36) }.accessibilityLabel(mobileText("关闭 \(tab.title)", "Close \(tab.title)"))
                        }
                        .padding(.leading, 10).frame(width: layout.tabWidth, height: 40)
                        .background(workspace.selectedID == tab.id ? surface : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: 10)).accessibilityIdentifier("browser-tab-\(tab.id)")
                    }
                }
            }
            #if os(iOS)
            tool("arrow.triangle.2.circlepath", label: mobileText("备份与同步", "Backup and sync"), enabled: true) { showFileSync = true }
            #endif
            tool("plus", label: mobileText("新建标签", "New tab"), enabled: workspace.canBrowse, action: workspace.newTab)
            if !layout.compactControls { Text(workspace.canBrowse ? mobileText("已连接", "Connected") : mobileText("连接尚未就绪", "Not connected yet")).font(.caption).foregroundStyle(.secondary) }
        }
        .buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 6).background(chrome)
        .accessibilityIdentifier("desktop-tabs")
    }

    private var addressBar: some View {
        HStack(spacing: 2) {
            tool("arrow.left", label: mobileText("后退", "Back"), enabled: workspace.canGoBack, action: workspace.back)
            tool("arrow.right", label: mobileText("前进", "Forward"), enabled: workspace.canGoForward, action: workspace.forward)
            tool(workspace.isLoading ? "xmark" : "arrow.clockwise", label: workspace.isLoading ? mobileText("停止加载", "Stop loading") : mobileText("重新加载", "Reload"), enabled: workspace.activeView != nil, action: workspace.reload)
            TextField(mobileText("输入网址或搜索内容", "Search or enter a URL"), text: $workspace.address.text)
                #if os(iOS)
                .keyboardType(.webSearch).textInputAutocapitalization(.never).submitLabel(.go)
                #endif
                .textFieldStyle(.plain).font(.system(size: 16)).padding(.horizontal, 14).frame(height: 44)
                .background(chrome).clipShape(RoundedRectangle(cornerRadius: 16))
                .focused($editingAddress).autocorrectionDisabled().onSubmit(submit)
                .accessibilityLabel(mobileText("地址或搜索", "Address or search")).accessibilityIdentifier("browser-address")
                .disabled(!workspace.canBrowse)
            Button(mobileText("前往", "Go"), action: submit).frame(minWidth: 44, minHeight: 44).disabled(!workspace.canBrowse)
        }.padding(.horizontal, 8).padding(.vertical, 6).background(surface)
        .overlay(alignment: .bottom) { Divider() }.accessibilityIdentifier("browser-navigation")
    }

    @ViewBuilder private var pageContent: some View {
        if let page = workspace.activeView {
            // Identity changes only on tab selection; observations never reload
            // or re-create the real page, its history, form state or media.
            NativePage(page: page).id(workspace.selectedID)
        } else {
            VStack(alignment: .leading, spacing: 18) {
                Image(systemName: "circle.inset.filled").font(.system(size: 46)).foregroundStyle(accent)
                Text(mobileText("云舱浏览器", "Cloustra Browser")).font(.largeTitle.weight(.semibold))
                Text(workspace.canBrowse ? mobileText("输入网址或搜索内容，开始浏览。", "Search or enter a URL to start browsing.") : mobileText("原生客户端开发中", "Native client in development"))
                    .font(.title3)
                if !workspace.canBrowse {
                    Text(mobileText("网页连接将在网络通道完成验收后开放。当前版本不会直接使用此设备的网络打开网站。", "Browsing will be available once the network channel is verified. This version won’t open websites directly over the device’s network."))
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if workspace.canOpenHome {
                        Button(mobileText("打开云舱并连接", "Open Cloustra and connect"), action: workspace.showHome).buttonStyle(.borderedProminent)
                        Text(mobileText("使用原有连接密码登录。云舱页面可用与网站通道完成验收是两项独立状态。", "Sign in with your existing connection password. Access to Cloustra and website access are checked separately."))
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
            }.frame(maxWidth: 520, alignment: .leading).padding(28).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func tool(_ icon: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: icon).frame(width: 44, height: 44) }.buttonStyle(.plain).disabled(!enabled).accessibilityLabel(label)
    }

    private func submit() {
        workspace.submitAddress()
        if workspace.message == nil { editingAddress = false }
    }
}
