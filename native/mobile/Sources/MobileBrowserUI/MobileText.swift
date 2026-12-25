import Foundation

// Use the app's preferred language even before a workspace is connected.
func mobileText(_ zh: String, _ en: String) -> String {
    Locale.preferredLanguages.first?.split(separator: "-").first == "en" ? en : zh
}

// Job state can have been saved before the device language changed.
func mobileSyncStatus(_ value: String) -> String {
    switch value {
    case "已暂停": return mobileText(value, "Paused")
    case "已同步": return mobileText(value, "Synced")
    case "正在同步": return mobileText(value, "Syncing")
    case "已完成一批，等待继续": return mobileText(value, "Batch complete. Waiting to resume.")
    case "等待同步": return mobileText(value, "Waiting to sync")
    case "等待 Wi-Fi": return mobileText(value, "Waiting for Wi-Fi")
    case "等待重新核对": return mobileText(value, "Waiting to recheck")
    case "帐号已退出，请重新授权": return mobileText(value, "Signed out. Authorize again to continue.")
    default: return value
    }
}
