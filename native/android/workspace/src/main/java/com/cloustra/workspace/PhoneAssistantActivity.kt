package com.cloustra.workspace

import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.InputFilter
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast

class PhoneAssistantActivity : NativeWorkspaceActivity() {
    private lateinit var ui: BackupUi
    private lateinit var appInfo: TextView
    private lateinit var noticeInfo: TextView
    private lateinit var permissionInfo: TextView
    private lateinit var tapProposal: TextView
    private val legacyKey by lazy { LegacyPhoneAssistantKey(getSharedPreferences("phone-assistant-key", MODE_PRIVATE)) }
    private var notice: PhoneNotice? = null
    private var proposedLabel: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        ui = BackupUi(this)
        val body = ui.page(mobileText("手机助手", "Phone assistant"), mobileText("返回", "Back"), R.drawable.backup_settings, mobileText("第三方软件许可", "Third-party licenses"), ::licenses)
        ui.section(body, mobileText("账号主机会话", "Host sessions"))
        ui.add(body, ui.label(mobileText("模型密钥由账号主机保管。请在工作台打开主机上的会话，或为其他电脑选择「额度来源 → 云端主机额度」后再提问。", "Your host stores model keys. Open a session on the host or select Quota source → Cloud host quota for another computer."), 16))
        ui.add(body, ui.button(mobileText("打开工作台", "Open workspace"), true, ::openWorkspace), 8)
        if (legacyKey.present) {
            val legacy = ui.column()
            ui.add(legacy, ui.label(mobileText("这部手机上的旧 DeepSeek 密钥已停用，不会自动上传。请先在主机确认配置。", "The previous DeepSeek key on this phone is disabled. It won’t be uploaded automatically. Check your host settings first."), 14, ui.muted))
            ui.add(legacy, ui.button(mobileText("清除手机上的旧密钥", "Remove the old key from this phone")) { confirmErase { legacy.visibility = View.GONE } }, 4)
            ui.add(body, legacy, 8)
        }
        ui.section(body, mobileText("手机操作", "Phone actions"))
        appInfo = ui.label("", 16, bold = true); ui.add(body, appInfo)
        ui.add(body, ui.button(mobileText("选择应用", "Choose app")) { chooseApp() }, 4)
        ui.add(body, ui.button(mobileText("选一条通知", "Choose a notification"), action = ::chooseNotice), 4)
        noticeInfo = ui.label("", 14); ui.add(body, noticeInfo, 6)
        ui.add(body, ui.button(mobileText("清除选中的通知", "Clear selected notification")) { notice = null; refresh() }, 4)
        ui.add(body, ui.button(mobileText("按按钮文字点一次", "Tap once by button text"), action = ::askLabel), 4)
        tapProposal = ui.button(mobileText("打开应用确认点击", "Open app to confirm tap")) { proposedLabel?.let(::tap) }.apply { visibility = View.GONE }
        ui.add(body, tapProposal, 6)
        permissionInfo = ui.label("", 14, ui.muted); ui.add(body, permissionInfo, 8)
        ui.add(body, ui.button(mobileText("通知读取权限", "Notification access")) { openSettings(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS) }, 4)
        ui.add(body, ui.button(mobileText("点屏辅助权限", "Tap assistance")) { openSettings(Settings.ACTION_ACCESSIBILITY_SETTINGS) }, 4)
    }

    override fun onResume() { super.onResume(); refresh() }

    private fun refresh() {
        val app = PhoneAssistantSettings.target(this)
        appInfo.text = app?.let { mobileText("已选应用 · ", "Selected app · ") + PhoneAssistantSettings.appName(this, it) } ?: mobileText("请先选择要操作的应用", "Choose an app first")
        val canRead = PhoneNotifications.granted(this)
        if (!canRead || notice?.app != app) notice = null
        noticeInfo.text = notice?.let { mobileText("仅在本机查看，不会发送到工作台\n", "Visible only on this device. Nothing is sent to the workspace.\n") + it.quoted() }.orEmpty()
        noticeInfo.visibility = if (notice == null) View.GONE else View.VISIBLE
        permissionInfo.text = mobileText("通知读取", "Notification access") + (if (canRead) mobileText("已授权", "Granted") else mobileText("未授权", "Not granted")) + mobileText("    点屏辅助", "    Tap assistance") +
            (if (PhoneTapService.connected != null) mobileText("已连接", "Connected") else mobileText("未连接", "Disconnected"))
    }

    private fun chooseApp(afterSelection: (() -> Unit)? = null) {
        val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val settingsPkg = packageManager.resolveActivity(Intent(Settings.ACTION_SETTINGS), 0)?.activityInfo?.packageName
        val apps = packageManager.queryIntentActivities(query, 0).map { it.activityInfo.packageName }
            .distinct().filter { it != packageName && it != settingsPkg }
            .map { it to PhoneAssistantSettings.appName(this, it) }.sortedBy { it.second }
        if (apps.isEmpty()) { message(mobileText("没有找到可以打开的应用。", "No apps available to open.")); return }
        AlertDialog.Builder(this).setTitle(mobileText("选择要操作的应用", "Choose an app"))
            .setItems(apps.map { it.second + "\n" + it.first }.toTypedArray()) { _, index ->
                PhoneAssistantSettings.select(this, apps[index].first)
                notice = null; clearProposal(); refresh()
                afterSelection?.invoke()
            }.setNeutralButton(mobileText("清除选择", "Clear selection")) { _, _ ->
                PhoneAssistantSettings.select(this, null); notice = null; clearProposal(); refresh()
            }.setNegativeButton(mobileText("取消", "Cancel"), null).show()
    }

    private fun chooseNotice() {
        if (PhoneAssistantSettings.target(this) == null) { chooseApp(); return }
        if (!PhoneNotifications.granted(this)) { openSettings(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS); return }
        val service = PhoneNotifications.connected
        if (service == null) { message(mobileText("通知服务正在连接，请稍后再试。", "Connecting to notifications. Try again shortly.")); return }
        val items = service.current()
        if (items.isEmpty()) { message(mobileText("这个应用目前没有可读取的通知。", "No notifications available for this app.")); return }
        AlertDialog.Builder(this).setTitle(mobileText("选择一条通知", "Choose a notification"))
            .setItems(items.map { it.quoted() }.toTypedArray()) { _, index ->
                notice = items[index]
                refresh()
            }.setNegativeButton(mobileText("取消", "Cancel"), null).show()
    }

    private fun openWorkspace() {
        // Reuse the signed-in workspace and any unsent drafts. Never forward intent extras or notifications.
        val intent = Intent(this, WorkspaceActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        runCatching { startActivity(intent) }.onSuccess { finish() }
            .onFailure { message(mobileText("无法打开工作台，请从桌面打开云舱。", "Couldn’t open the workspace. Open Cloustra from the home screen.")) }
    }

    private fun confirmErase(onErased: () -> Unit) {
        AlertDialog.Builder(this).setTitle(mobileText("清除手机上的旧密钥？", "Remove the old key from this phone?"))
            .setMessage(mobileText("只会删除这部手机以前保存的副本，无法撤销。主机和服务商处的密钥不受影响。", "This permanently deletes only the copy saved on this phone. Keys on your host and at the provider are unaffected."))
            .setNegativeButton(mobileText("取消", "Cancel"), null).setPositiveButton(mobileText("确认清除", "Remove key")) { _, _ ->
                if (legacyKey.erase()) {
                    message(mobileText("已清除手机上的旧密钥。", "Old key removed from this phone."))
                    onErased()
                } else message(mobileText("清除未完成，请稍后重试。", "Removal failed. Try again later."))
            }.show()
    }

    private fun showProposal(label: String) {
        proposedLabel = label
        tapProposal.text = mobileText("确认目标「$label」", "Confirm target “$label”")
        tapProposal.visibility = View.VISIBLE
    }

    private fun clearProposal() { proposedLabel = null; tapProposal.visibility = View.GONE }

    private fun askLabel() {
        val field = EditText(this).apply { hint = mobileText("例如，搜索", "For example, Search"); setSingleLine(); filters = arrayOf(InputFilter.LengthFilter(60)) }
        AlertDialog.Builder(this).setTitle(mobileText("要点哪个按钮？", "Which button should I tap?")).setView(field).setNegativeButton(mobileText("取消", "Cancel"), null)
            .setPositiveButton(mobileText("查找按钮", "Find button")) { _, _ -> field.text.toString().trim().takeIf { it.isNotEmpty() }?.let(::tap) }.show()
    }

    private fun tap(label: String) {
        val app = PhoneAssistantSettings.target(this) ?: run { chooseApp { tap(label) }; return }
        val service = PhoneTapService.connected ?: run {
            showProposal(label)
            openSettings(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            return
        }
        val launch = packageManager.getLaunchIntentForPackage(app) ?: run { message(mobileText("无法打开选中的应用。", "Can’t open the selected app.")); return }
        runCatching { service.arm(app, label); startActivity(launch) }.onFailure { service.cancel(); message(mobileText("无法启动点屏请求。", "Couldn’t start tap request.")) }
    }

    private fun openSettings(action: String) {
        runCatching { startActivity(Intent(action)) }.onFailure { message(mobileText("请在手机系统设置中开启对应权限。", "Enable the required permission in your phone settings.")) }
    }

    private fun licenses() {
        val files = listOf(mobileText("DeepSeek Harness 和依赖", "DeepSeek Harness and dependencies") to "harness-licenses.txt", mobileText("Node.js 和依赖", "Node.js and dependencies") to "node-licenses.txt",
            mobileText("Android 运行库构建", "Android runtime build") to "libnode-license.txt", mobileText("Android NDK 运行时", "Android NDK runtime") to "ndk-licenses.txt")
        AlertDialog.Builder(this).setTitle(mobileText("第三方软件许可", "Third-party licenses")).setItems(files.map { it.first }.toTypedArray()) { _, index ->
            val (name, file) = files[index]
            val text = assets.open("phone-assistant/$file").bufferedReader().use { it.readText() }
            AlertDialog.Builder(this).setTitle(name).setMessage(text).setPositiveButton(mobileText("关闭", "Close"), null).show()
        }.show()
    }

    private fun message(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
}
