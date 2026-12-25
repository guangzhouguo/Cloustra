import AppKit

// Only the installed stable app uses this bridge. Development builds use
// their existing signed module updater and never select this feed.
enum NativeBuild {
    static let channel = "stable"
    static let port = 4317
}

@MainActor private var updater: DesktopUpdater?

@MainActor @_cdecl("cloustraSparkleInitialize")
public func initialize(project: UnsafePointer<CChar>, data: UnsafePointer<CChar>, reload: @escaping @convention(c) () -> Void) -> Bool {
    let root = URL(fileURLWithPath: String(cString: project), isDirectory: true)
    let state = URL(fileURLWithPath: String(cString: data), isDirectory: true)
    let bundle = Bundle.main
    guard updater == nil,
          let payload = bundle.resourceURL?.appendingPathComponent("app", isDirectory: true),
          root.resolvingSymlinksInPath() == payload.resolvingSymlinksInPath(),
          FileManager.default.isExecutableFile(atPath: root.appendingPathComponent("runtime/bin/node").path),
          bundle.object(forInfoDictionaryKey: "SURequireSignedFeed") as? Bool == true,
          bundle.object(forInfoDictionaryKey: "SUVerifyUpdateBeforeExtraction") as? Bool == true,
          bundle.object(forInfoDictionaryKey: "SUSignedFeedFailureExpirationInterval") as? Int == 0,
          let key = bundle.object(forInfoDictionaryKey: "SUPublicEDKey") as? String,
          Data(base64Encoded: key)?.count == 32 else { return false }
    updater = DesktopUpdater(project: payload, data: state, portable: true, notice: { title, text in
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.runModal()
    }, reload: reload)
    return true
}

@MainActor @_cdecl("cloustraSparkleHostReady")
public func hostReady() -> Bool { updater?.hostReady() == true }

@MainActor @_cdecl("cloustraSparkleCheck")
public func check() -> Bool {
    guard let updater, updater.canCheckUpdates else { return false }
    updater.checkForUpdates(nil)
    return true
}

@MainActor @_cdecl("cloustraSparkleCanQuit")
public func canQuit() -> Bool { updater?.terminationReply == .terminateNow }

@MainActor @_cdecl("cloustraSparkleIsRecovering")
public func isRecovering() -> Bool { updater?.isRecovering == true }

@MainActor @_cdecl("cloustraSparkleSetChinese")
public func setChinese(_ chinese: Bool) { updater?.chinese = chinese }

@MainActor @_cdecl("cloustraSparkleShutdown")
public func shutdown() { updater = nil }
