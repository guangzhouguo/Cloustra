#if os(iOS)
import SwiftUI
import WebKit
import Photos
import UniformTypeIdentifiers
import Contacts
import EventKit
import UIKit

@MainActor struct NativeFileSyncView: View {
    @ObservedObject var controller:NativeFileSyncController
    @Environment(\.dismiss) private var dismiss
    @State private var homeText=UserDefaults.standard.string(forKey:"cloustra.fileSync.home") ?? ""
    @State private var trusted:TrustedHome?
    @State private var credentials:NativeSyncCredentials?
    @State private var name=mobileText("iPhone 的文件", "Files on iPhone")
    @State private var mode="backup"
    @State private var rootId=""
    @State private var folders:[Folder]=[]
    @State private var wifiOnly=true
    @State private var importing=false
    @State private var authorizing=false
    @State private var message:String?
    private struct Folder:Decodable,Identifiable { var id:String;var name:String;var kind:String }
    private struct FolderPage:Decodable { var items:[Folder] }
    var body:some View {
        NavigationStack {
            Form {
                Section(mobileText("目标主机", "Destination host")) {
                    TextField(mobileText("主机的 HTTPS 电脑入口", "HTTPS address of your host"),text:$homeText).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    Button(mobileText("打开主机并登录", "Open host and sign in"),action:openHome)
                    if let trusted { NativePage(page:trusted.engine.view).frame(minHeight:260) }
                    Button(mobileText("确认连接并读取文件夹", "Connect and load folders")) { Task { await connect() } }.disabled(trusted==nil)
                    Text(mobileText("使用你已有的帐号或设备配对，不向网页开放相册或文件访问。", "Use your existing account or device pairing. The website won’t have access to photos or files."))
                }
                Section(mobileText("手机数据备份", "Phone backup")) {
                    Toggle(mobileText("仅使用 Wi-Fi 等非计费网络", "Use unmetered networks only, such as Wi-Fi"),isOn:$wifiOnly)
                    Button(mobileText("授权并备份照片与视频", "Allow access and back up photos and videos")) { Task { await addPhotos() } }.disabled(credentials==nil || authorizing)
                    Text(mobileText("包含系统允许云舱读取的照片、视频和实况照片资源；选定照片授权不会扩大为整个相册。", "Includes only photos, videos and Live Photos that Cloustra can access. Selecting individual items won’t grant access to your entire library."))
                    Button(mobileText("授权并备份通讯录", "Allow access and back up contacts")) { Task { await addSystemData("contacts") } }.disabled(credentials==nil || authorizing)
                    Text(mobileText("导出获授权联系人的姓名、电话、邮箱、地址等信息为 vCard；不含头像和联系人备注。仅选择部分联系人时，只备份该范围。", "Exports names, phone numbers, email and postal addresses as vCards. Photos and notes are excluded. Only authorized contacts are backed up."))
                    Button(mobileText("授权并备份日历", "Allow access and back up calendars")) { Task { await addSystemData("calendar") } }.disabled(credentials==nil || authorizing)
                    Text(mobileText("导出过去 1 年与未来 2 年的日程为 ICS。重复日程按此范围内的每次日程备份；不含提醒事项、附件和邀请回复状态。iOS 读取日历需要完整访问授权，云舱不会修改日历。", "Exports events from the past year and next two years as ICS files. Each occurrence is backed up separately. Reminders, attachments and invitation responses are excluded. iOS requires full calendar access for reading. Cloustra won’t change your calendars."))
                    Text(mobileText("这些来源始终单向备份到主机。通讯录与日历是当前授权范围的快照；范围缩小时新快照也会缩小，旧版本按主机历史设置保留。", "These sources always back up one way to your host. Contacts and calendars reflect current access. Restricting access reduces future snapshots. Earlier versions follow the host’s retention settings."))
                }
                Section(mobileText("文件夹同步", "Folder sync")) {
                    TextField(mobileText("来源名称", "Source name"),text:$name)
                    Picker(mobileText("传输方式", "Transfer mode"),selection:$mode) { Text(mobileText("单向备份", "One-way backup")).tag("backup");Text(mobileText("双向同步", "Two-way sync")).tag("two-way") }
                    if mode=="two-way" { Picker(mobileText("目标文件夹", "Destination folder"),selection:$rootId) { Text(mobileText("新建独立文件夹", "Create a separate folder")).tag("");ForEach(folders) { folder in Text(folder.name).tag(folder.id) } };Text(mobileText("两台设备选择同一目标文件夹，即可同步同一套资料。", "Choose the same destination folder on both devices to sync the same files.")) }
                    Button(mobileText("选择授权文件夹", "Choose a folder and grant access")) { importing=true }.disabled(credentials==nil)
                    Text(mobileText("可分别添加多个文件夹。录音、下载文件和应用导出的资料，可先保存到“文件”中的文件夹，再单独授权；文件夹单向备份不会传播本机删除。", "Add folders individually. Save recordings, downloads and exports to Files, then grant folder access. One-way backups keep files you delete locally."))
                }
                Section(mobileText("自动运行与范围", "Automatic backups and scope")) {
                    Text(mobileText("系统决定后台运行时机，无法保证即时同步。首次大量备份建议保持云舱在前台并接通电源；后台中断后会保留进度。", "The system schedules background work. Sync may be delayed. For a large first backup, keep Cloustra open and the device plugged in. Progress is saved if interrupted."))
                    Text(mobileText("微信等应用的私有聊天数据库、密码和系统设置无法直接读取；只会备份你主动授权或由原应用导出的内容。这不是整机镜像备份。", "Access is limited to authorized items and app exports. Private chat databases, passwords and system settings are excluded. This backup does not cover the entire device."))
                    Button(mobileText("打开系统权限设置", "Open system permission settings")) { if let url=URL(string:UIApplication.openSettingsURLString) { UIApplication.shared.open(url) } }
                }
                Section(mobileText("此设备的任务", "Tasks on this device")) {
                    ForEach(controller.jobs) { job in
                        VStack(alignment:.leading,spacing:8) {
                            Text(job.name).font(.headline);Text("\(sourceName(job.source)) · \(job.mode=="backup" ? mobileText("单向备份", "One-way backup") : mobileText("双向同步", "Two-way sync")) · \(mobileSyncStatus(job.state))").font(.caption)
                            if let date=job.lastSyncAt { Text(date,style:.relative).font(.caption) }
                            HStack { Button(job.paused ? mobileText("恢复", "Resume") : mobileText("暂停", "Pause")) { controller.pause(job.id,!job.paused) };Button(mobileText("立即核对", "Check now")) { Task { await controller.run(job.id) } }.disabled(job.paused) };HStack { Button(mobileText("重新授权", "Authorize again")) { Task { do { guard let credentials,let trusted else { throw NativeSyncFailure.message(mobileText("请先确认原主机连接", "Confirm the original host connection first")) };try await controller.reauthorize(job.id,home:trusted.homeURL.absoluteString,credentials:credentials) } catch { message=error.localizedDescription } } } }
                        }
                    }
                }
                if let text=message ?? controller.message { Section { Text(text).foregroundStyle(.secondary) } }
            }
            .buttonStyle(.borderless)
            .formStyle(.grouped)
            .navigationTitle(mobileText("备份与同步", "Backup and sync")).toolbar { ToolbarItem(placement:.confirmationAction) { Button(mobileText("完成", "Done")) { dismiss() } } }
            .fileImporter(isPresented:$importing,allowedContentTypes:[.folder]) { result in
                do { let url=try result.get();guard url.startAccessingSecurityScopedResource() else { throw NativeSyncFailure.message(mobileText("文件夹未授权", "Folder access denied")) };defer { url.stopAccessingSecurityScopedResource() };let bookmark=try url.bookmarkData(options:[],includingResourceValuesForKeys:nil,relativeTo:nil);try add(source:"folder",bookmark:bookmark) } catch { message=error.localizedDescription }
            }
        }
    }
    private func openHome() {
        do {
            let value=homeText.hasSuffix("/") ? homeText : homeText+"/";guard let url=URL(string:value) else { throw NativeSyncFailure.message(mobileText("请输入有效电脑入口", "Enter a valid computer URL")) }
            credentials=nil;let home=try TrustedHome(home:url,store:WKWebsiteDataStore.default());trusted=home;try home.open();UserDefaults.standard.set(value,forKey:"cloustra.fileSync.home")
        } catch { message=error.localizedDescription }
    }
    private func connect() async {
        guard let trusted else { return }
        do {
            let value=try await trusted.fileSyncCredentials(),api=try NativeSyncHTTP(home:trusted.homeURL.absoluteString,credentials:value,wifiOnly:wifiOnly);defer { api.cancel() }
            let page=try await api.get("files?view=files",as:FolderPage.self);credentials=value;folders=page.items.filter{$0.kind=="folder"};message=mobileText("已连接。可以选择备份或同步来源。", "Connected. Choose a backup or sync source.")
        } catch { message=error.localizedDescription }
    }
    private func add(source:String,bookmark:Data?) throws {
        guard let credentials,let trusted else { throw NativeSyncFailure.message(mobileText("请先确认主机连接", "Confirm the host connection first")) }
        try controller.add(home:trusted.homeURL.absoluteString,credentials:credentials,name:source=="folder" ? name : "\(UIDevice.current.name) \(sourceName(source))",source:source,mode:source=="folder" ? mode : "backup",bookmark:bookmark,rootId:mode=="two-way" && !rootId.isEmpty && source=="folder" ? rootId : nil,wifiOnly:wifiOnly);message=mobileText("来源已启用，后台时段和网络允许时会自动继续。", "Source enabled. Work resumes when background time and network access permit.")
    }
    private func addPhotos() async {
        authorizing=true;defer { authorizing=false }
        let result=await PHPhotoLibrary.requestAuthorization(for:.readWrite)
        guard result == .authorized || result == .limited else { message=mobileText("相册未授权，未启用备份", "Photo access denied. Backup was not enabled.");return }
        do { try add(source:"photos",bookmark:nil) } catch { message=error.localizedDescription }
    }
    private func addSystemData(_ source:String) async {
        authorizing=true;defer { authorizing=false }
        do {
            if source=="contacts" { _=try await CNContactStore().requestAccess(for:.contacts) }
            else if source=="calendar" { _=try await EKEventStore().requestFullAccessToEvents() }
            try NativeDeviceBackupSource.checkPermission(source)
            try add(source:source,bookmark:nil)
        } catch { message=error.localizedDescription }
    }
    private func sourceName(_ source:String) -> String {
        switch source { case "photos":return mobileText("照片与视频", "Photos and videos");case "contacts":return mobileText("通讯录", "Contacts");case "calendar":return mobileText("日历", "Calendars");default:return mobileText("文件夹", "Folder") }
    }
}
#endif
