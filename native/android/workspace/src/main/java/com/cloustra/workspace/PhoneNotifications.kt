package com.cloustra.workspace

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.os.Process
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

internal object PhoneAssistantSettings {
    private const val PREFS = "local-phone-assistant"
    fun target(context: Context): String? = context.getSharedPreferences(PREFS, 0).getString("app", null)
    fun select(context: Context, app: String?) {
        context.getSharedPreferences(PREFS, 0).edit().putString("app", app).apply()
        PhoneTapService.connected?.cancel()
    }

    fun unlocked(context: Context) = !context.getSystemService(KeyguardManager::class.java).isDeviceLocked
    fun appName(context: Context, app: String) = runCatching {
        context.packageManager.getApplicationLabel(context.packageManager.getApplicationInfo(app, 0)).toString()
    }.getOrDefault(app)
}

internal data class PhoneNotice(val key: String, val app: String, val title: String, val text: String) {
    fun quoted() = listOf(title, text).filter { it.isNotBlank() }.joinToString("\n")
}

/** The OS delivers callbacks to this listener. Content is fetched on demand, while unlocked. */
class PhoneNotifications : NotificationListenerService() {
    companion object {
        @Volatile internal var connected: PhoneNotifications? = null
            private set
        internal fun granted(context: Context): Boolean {
            val component = ComponentName(context, PhoneNotifications::class.java)
            if (Build.VERSION.SDK_INT >= 27) return context.getSystemService(NotificationManager::class.java)
                .isNotificationListenerAccessGranted(component)
            return Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
                .orEmpty().split(':').any { ComponentName.unflattenFromString(it) == component }
        }
    }

    override fun onListenerConnected() { super.onListenerConnected(); connected = this }
    override fun onListenerDisconnected() { if (connected === this) connected = null; super.onListenerDisconnected() }
    override fun onDestroy() { if (connected === this) connected = null; super.onDestroy() }

    internal fun current(key: String? = null): List<PhoneNotice> {
        val app = PhoneAssistantSettings.target(this) ?: return emptyList()
        if (!PhoneAssistantSettings.unlocked(this) || !granted(this)) return emptyList()
        val notices = runCatching { if (key == null) activeNotifications else getActiveNotifications(arrayOf(key)) }
            .getOrNull() ?: return emptyList()
        return notices.asSequence().filter { it.packageName == app && it.user == Process.myUserHandle() }
            .sortedByDescending { it.postTime }.mapNotNull(::preview).take(30).toList()
    }

    internal fun departure(tomorrow: Boolean): RailDeparture {
        check(PhoneAssistantSettings.unlocked(this) && granted(this)) { mobileText("请解锁手机并开启通知读取权限。", "Please unlock your phone and grant permission for notification reading.") }
        val entries = runCatching { activeNotifications }.getOrNull() ?: error(mobileText("通知服务尚未就绪。", "The notification service is not ready yet."))
        val messages = entries.filter { it.packageName == RailDeparture.SOURCE && it.user == Process.myUserHandle() }
            .mapNotNull(::preview).map { it.title + " " + it.text }
        return RailDeparture.select(messages, System.currentTimeMillis(), tomorrow)
    }

    internal fun summarize(apps: Set<String>): Map<String, String> {
        check(PhoneAssistantSettings.unlocked(this) && granted(this)) { mobileText("请解锁手机并检查通知读取权限。", "Please unlock your phone and check for permission to read notifications.") }
        val entries = runCatching { activeNotifications }.getOrNull() ?: error(mobileText("通知服务尚未就绪。", "The notification service is not ready yet."))
        val grouped = entries.asSequence().filter { it.packageName in apps && it.user == Process.myUserHandle() }
            .mapNotNull(::preview).groupBy { it.app }
        return apps.associateWith { id -> NoticeStats.summarize(grouped[id].orEmpty().map { it.title + " " + it.text }) }
    }

    private fun preview(entry: StatusBarNotification): PhoneNotice? {
        val note = entry.notification
        if (note.visibility == Notification.VISIBILITY_SECRET || note.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
        val title = note.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty().take(160)
        val text = (note.extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: note.extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty().take(2000)
        if (text.isBlank() && title.isBlank()) return null
        return PhoneNotice(entry.key, entry.packageName, title, text)
    }
}
