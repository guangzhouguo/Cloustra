import AppKit
import Sparkle
import Darwin

enum DesktopUpdatePolicy {
    static func asset(_ url: URL, origin: URL, channel: String) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              ["stable", "development"].contains(channel), parts.scheme == "https",
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else { return false }
        let prefix = "/api/hub/updates/\(channel)/assets/"
        guard parts.percentEncodedPath.hasPrefix(prefix) else { return false }
        let name = String(parts.percentEncodedPath.dropFirst(prefix.count))
        return name.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\\.dmg$", options: .regularExpression) != nil
    }
}

// MARK: Update controller

final class DesktopUpdater: NSObject, SPUUpdaterDelegate {
    private var controller: SPUStandardUpdaterController!
    private let project: URL
    private let data: URL
    private let portable: Bool
    private let notice: (String, String) -> Void
    private let reload: () -> Void
    private var origin: URL?
    private var approvedFeed: URL?
    private var updateToken = ""
    private var tokenExpiry = Date.distantPast
    private var checking = false
    private var started = false
    private var preparing = false
    private var prepared = false
    private var installHandler: (() -> Void)?
    private var targetVersion: String?
    private var quitAfterPreparation = false
    private var installationAborted = false
    private var timer: Timer?
    private var recoveryTimer: Timer?
    private var recoveryRunner: URL?
    private(set) var isRecovering = false
    var chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    private func text(_ zh: String, _ en: String) -> String { chinese ? zh : en }

    init(project: URL, data: URL, portable: Bool, notice: @escaping (String, String) -> Void, reload: @escaping () -> Void) {
        self.project = project; self.data = data; self.portable = portable; self.notice = notice; self.reload = reload
        super.init()
        controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
        if portable { resumeRecovery() }
    }
    // The Electron main process confirms the local service belongs to this
    // installation before either a manual or scheduled check may use it.
    var canCheckUpdates: Bool { timer != nil && !isRecovering }
    func hostReady() -> Bool {
        guard portable, !isRecovering else { return false }
        if timer != nil { return true }
        // Sparkle owns the daily check schedule. Refresh only the private
        // read grant here, including while an update dialog is open.
        timer = Timer.scheduledTimer(withTimeInterval: 15 * 60, repeats: true) { [weak self] _ in self?.check(userInitiated: false) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.check(userInitiated: false) }
        return true
    }
    deinit { timer?.invalidate(); recoveryTimer?.invalidate() }
    @objc func checkForUpdates(_ sender: Any?) { if installHandler != nil { prepareInstallation(); return }; check(userInitiated: true) }
    private func check(userInitiated: Bool) {
        guard portable else {
            if userInitiated {
                notice(text("源码开发实例", "Source build"),
                       text("请按源码开发流程更新。安装包不会覆盖开发目录。", "Update from source. The installer leaves your development directory unchanged."))
            }
            return
        }
        guard canCheckUpdates else { return }
        if userInitiated && controller.updater.sessionInProgress { controller.checkForUpdates(nil); return }
        guard !checking, !preparing else { return }
        checking = true
        let url = URL(string: "http://127.0.0.1:\(NativeBuild.port)/api/desktop-updates/config")!
        URLSession.shared.dataTask(with: url) { [weak self] bytes, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }; self.checking = false
                do {
                    guard error == nil, let bytes = bytes, bytes.count <= 8192,
                          (response as? HTTPURLResponse)?.statusCode == 200,
                          let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                          value["channel"] as? String == NativeBuild.channel,
                          let originText = value["origin"] as? String, let origin = URL(string: originText), origin.scheme == "https",
                          let feedText = value["feedUrl"] as? String,
                          feedText == originText + "/api/hub/updates/\(NativeBuild.channel)/appcast.xml",
                          let feed = URL(string: feedText), let token = value["token"] as? String,
                          token.count <= 2048, token.range(of: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
                          let expiry = value["expiresAt"] as? Double, expiry > Date().timeIntervalSince1970 * 1000 else { throw NSError(domain: "MacButlerUpdate", code: 1) }
                    self.origin = origin; self.updateToken = token; self.tokenExpiry = Date(timeIntervalSince1970: expiry / 1000)
                    self.approvedFeed = feed
                    self.controller.updater.httpHeaders = ["Authorization": "Bearer " + token]
                    if !self.started {
                        self.controller.updater.updateCheckInterval = 24 * 3600
                        self.controller.updater.automaticallyDownloadsUpdates = false
                        try self.controller.updater.start()
                        self.started = true
                    }
                    if userInitiated { self.controller.checkForUpdates(nil) }
                } catch {
                    if userInitiated {
                        self.notice(self.text("暂时无法检查更新", "Can’t check for updates right now"),
                                    self.text("请确认本机已接入云端后稍后重试。现有连接和数据会保留，无需重新输入邀请码。",
                                              "Check your cloud connection and try again later. Your connection settings and data are safe. You don’t need to enter the invitation code again."))
                    }
                }
            }
        }.resume()
    }
    func feedURLString(for updater: SPUUpdater) -> String? { approvedFeed?.absoluteString }
    func updater(_ updater: SPUUpdater, mayPerform updateCheck: SPUUpdateCheck) throws {
        guard tokenExpiry > Date() else { throw NSError(domain: "MacButlerUpdate", code: 3, userInfo: [NSLocalizedDescriptionKey: text("更新授权需要刷新，请稍后重新检查。现有云端连接不受影响。", "Update access needs to be renewed. Try again later. Your cloud connection is unaffected.")]) }
    }
    func updater(_ updater: SPUUpdater, shouldProceedWithUpdate item: SUAppcastItem, updateCheck: SPUUpdateCheck) throws {
        guard let url = item.fileURL, let origin = origin,
              DesktopUpdatePolicy.asset(url, origin: origin, channel: NativeBuild.channel),
              item.versionString.range(of: "^\\d+\\.\\d+\\.\\d+$", options: .regularExpression) != nil,
              tokenExpiry > Date() else { throw NSError(domain: "MacButlerUpdate", code: 2, userInfo: [NSLocalizedDescriptionKey: text("更新来源或授权校验未通过，请重新检查更新。", "Couldn’t verify the update source or authorization. Check for updates again.")]) }
    }
    func updater(_ updater: SPUUpdater, shouldDownloadReleaseNotesForUpdate item: SUAppcastItem) -> Bool { false }
    func updater(_ updater: SPUUpdater, willDownloadUpdate item: SUAppcastItem, with request: NSMutableURLRequest) {
        request.setValue(nil, forHTTPHeaderField: "Authorization")
        if let url = request.url, let origin = origin, DesktopUpdatePolicy.asset(url, origin: origin, channel: NativeBuild.channel), tokenExpiry > Date() { request.setValue("Bearer " + updateToken, forHTTPHeaderField: "Authorization") }
    }
    // Extraction arms Sparkle's separate install-on-quit path, even when the
    // user dismisses its ready-to-install window instead of choosing relaunch.
    func updater(_ updater: SPUUpdater, willExtractUpdate item: SUAppcastItem) { targetVersion = item.versionString; installationAborted = false }
    func updater(_ updater: SPUUpdater, didExtractUpdate item: SUAppcastItem) { targetVersion = item.versionString }
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock handler: @escaping () -> Void) -> Bool {
        targetVersion = item.versionString; installHandler = handler; return true
    }
    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) { targetVersion = item.versionString }
    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem, untilInvokingBlock handler: @escaping () -> Void) -> Bool {
        if prepared { return false }
        targetVersion = item.versionString; installHandler = handler; prepareInstallation(); return true
    }
    var installationRequiresPreparation: Bool { targetVersion != nil && !prepared }
    var terminationReply: NSApplication.TerminateReply {
        if preparing { return .terminateCancel }
        if installationRequiresPreparation { quitAfterPreparation = true; prepareInstallation(); return .terminateCancel }
        return .terminateNow
    }
    private func prepareInstallation() {
        guard !preparing, !prepared, let version = targetVersion else { return }
        preparing = true
        // Let Electron finish cancelling before-quit before running a nested
        // AppKit modal loop. Multiple close requests share one confirmation.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !self.installationAborted, self.targetVersion == version else { self.preparing = false; return }
            self.confirmInstallation(version)
        }
    }
    private func confirmInstallation(_ version: String) {
        let alert = NSAlert()
        alert.messageText = text("准备更新并重启", "Prepare to update and restart")
        alert.informativeText = text("请先保存正在编辑的内容。应用将备份本机数据、安装更新并重新打开，云端连接和原网址会保留。",
                                     "Save your work first. Cloustra will back up local data, install the update and reopen. Your cloud connection and URL will stay the same.")
        alert.addButton(withTitle: text("更新并重启", "Update and Restart"))
        alert.addButton(withTitle: text("稍后", "Later"))
        guard alert.runModal() == .alertFirstButtonReturn, !installationAborted, targetVersion == version else {
            preparing = false; quitAfterPreparation = false; return
        }
        command(["prepare", Bundle.main.bundleURL.path, data.path, version, String(ProcessInfo.processInfo.processIdentifier), String(NativeBuild.port)]) { [weak self] success, message in
            guard let self = self else { return }; self.preparing = false
            if success {
                self.recoveryRunner = self.activeRunner()
                if self.installationAborted { self.cancelPreparation(); return }
                self.prepared = true
                if let handler = self.installHandler { handler() } else if self.quitAfterPreparation { NSApp.terminate(nil) }
            }
            else {
                self.notice(self.text("尚未安装更新", "Update not installed"),
                            self.preparationFailure(message) + self.text("\n处理完成后，可在菜单再次选择「检查更新」重试安装。", "\nChoose “Check for Updates” from the menu to try again."))
            }
        }
    }
    private func preparationFailure(_ message: String) -> String {
        let reason = message.trimmingCharacters(in: .whitespacesAndNewlines)
        if chinese { return reason }
        switch reason {
        case "仍有未完成的操作，请完成后再更新。": return "Finish your current tasks before updating."
        case "可用磁盘空间不足，原版本已保留。": return "There isn’t enough disk space. Your current version is still installed."
        case "已有升级正在进行，请先完成恢复。": return "A previous update is still in progress. Finish recovery first."
        case "本机更新连接暂不可用。": return "The local update service is temporarily unavailable."
        default: return "Cloustra couldn’t finish preparing the update."
        }
    }
    private func cancelPreparation() {
        // The recovery worker must be started before an Electron exit can
        // tear down the Node environment, even if Sparkle aborts mid-backup.
        preparing = true
        command(["cancel", data.path]) { [weak self] success, _ in
            guard let self else { return }
            self.preparing = false
            if !success { self.recoveryNotice() }
        }
    }
    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        installationAborted = true
        if prepared { cancelPreparation() }
        prepared = false; targetVersion = nil; installHandler = nil; quitAfterPreparation = false
    }
    private func command(_ arguments: [String], completion: @escaping (Bool, String) -> Void) {
        // A completed recovery may have used a runner from the previous
        // version. Always prepare a new update using the current signed app.
        let runner = arguments.first == "prepare" ? nil : recoveryRunner
        DispatchQueue.global(qos: .userInitiated).async {
            let process = Process(), pipe = Pipe()
            process.executableURL = runner?.appendingPathComponent("node") ?? self.project.appendingPathComponent("runtime/bin/node")
            process.arguments = [(runner?.appendingPathComponent("desktop-update.mjs") ?? self.project.appendingPathComponent("scripts/desktop-update.mjs")).path] + arguments
            process.standardOutput = pipe; process.standardError = pipe
            var env = ProcessInfo.processInfo.environment; env.removeValue(forKey: "NODE_OPTIONS"); env.removeValue(forKey: "NODE_PATH"); process.environment = env
            var result = ""; var success = false
            do { try process.run(); let bytes = pipe.fileHandleForReading.readDataToEndOfFile(); process.waitUntilExit(); success = process.terminationStatus == 0; result = String(data: bytes, encoding: .utf8) ?? "更新准备未完成。" } catch { result = error.localizedDescription }
            let text = String(result.prefix(1800)), passed = success
            DispatchQueue.main.async { completion(passed, text) }
        }
    }
    private var updatesDirectory: URL {
        data.deletingLastPathComponent().appendingPathComponent(data.lastPathComponent + " Updates")
    }
    private func owned(_ url: URL, directory: Bool, privateMode: Bool) -> Bool {
        var info = stat()
        guard lstat(url.path, &info) == 0, info.st_uid == geteuid(),
              (info.st_mode & S_IFMT) == (directory ? S_IFDIR : S_IFREG) else { return false }
        return info.st_mode & (privateMode ? 0o077 : 0o022) == 0
    }
    // Read only the private journal the recovery supervisor publishes by
    // atomic rename. A missing journal is normal only before recovery begins.
    private func transaction() throws -> [String: Any]? {
        let invalid = NSError(domain: "MacButlerUpdate", code: 4)
        let file = updatesDirectory.appendingPathComponent("active.json")
        let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if fd < 0 {
            if errno == ENOENT { return nil }
            throw invalid
        }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var info = stat()
        guard owned(updatesDirectory, directory: true, privateMode: true), fstat(fd, &info) == 0,
              info.st_uid == geteuid(), info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o077 == 0,
              info.st_nlink == 1, info.st_size <= 65536, let bytes = try handle.read(upToCount: 65537),
              bytes.count <= 65536, let tx = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              tx["format"] as? Int == 1, tx["dataDir"] as? String == data.standardizedFileURL.path,
              let phase = tx["phase"] as? String,
              ["preparing", "installing", "validating", "recovering", "committed", "cancelled", "restored"].contains(phase) else { throw invalid }
        return tx
    }
    private func activeRunner() -> URL? {
        guard let tx = try? transaction(), tx["appPath"] as? String == Bundle.main.bundleURL.path,
              let id = tx["id"] as? String, id.range(of: "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$", options: .regularExpression) != nil else { return nil }
        let attempt = updatesDirectory.appendingPathComponent(id), runner = attempt.appendingPathComponent("runner")
        guard owned(attempt, directory: true, privateMode: true), owned(runner, directory: true, privateMode: true),
              ["node", "desktop-update.mjs", "desktop-update-lib.mjs", "desktop-update-agent.mjs"].allSatisfy({ owned(runner.appendingPathComponent($0), directory: false, privateMode: false) }) else { return nil }
        return runner
    }
    private func recoveryNotice() {
        notice(text("更新恢复尚未完成", "Update recovery is incomplete"),
               text("请通过原安装入口重试恢复。无需重新接入云端，请保留升级备份。",
                    "Reopen the installed app to retry recovery. Keep the upgrade backup. You don’t need to reconnect to the cloud."))
    }
    private func failRecovery() {
        recoveryTimer?.invalidate()
        recoveryNotice()
        NSApp.terminate(nil)
    }
    private func resumeRecovery() {
        // The previous app's external runner starts the quarantined backend
        // and validates it. Electron must not open that backend or start a
        // second one while the runner may still restore the data directory.
        let initial: [String: Any]
        do {
            guard let tx = try transaction(), let phase = tx["phase"] as? String,
                  ["preparing", "installing", "validating", "recovering"].contains(phase) else { return }
            initial = tx
        } catch { initial = [:] }
        isRecovering = true
        guard initial["appPath"] as? String == Bundle.main.bundleURL.path,
              initial["channel"] as? String == NativeBuild.channel, initial["port"] as? Int == NativeBuild.port,
              initial["projectRoot"] as? String == project.path, let id = initial["id"] as? String else {
            DispatchQueue.main.async { [weak self] in self?.failRecovery() }
            return
        }
        recoveryRunner = activeRunner()
        command(["watch", data.path]) { [weak self] success, _ in
            if !success, self?.recoveryTimer?.isValid == true { self?.failRecovery() }
        }
        let deadline = Date().addingTimeInterval(5 * 60)
        recoveryTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
            guard let self else { timer.invalidate(); return }
            guard let state = try? self.transaction(), state["id"] as? String == id,
                  let phase = state["phase"] as? String else { self.failRecovery(); return }
            if phase == "recovering" { timer.invalidate(); NSApp.terminate(nil); return }
            if ["committed", "cancelled", "restored"].contains(phase) {
                timer.invalidate()
                self.isRecovering = false
                self.reload()
            } else if Date() >= deadline { self.failRecovery() }
        }
    }
}
