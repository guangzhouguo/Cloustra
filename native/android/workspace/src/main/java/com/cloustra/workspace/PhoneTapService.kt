package com.cloustra.workspace

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/** Manual taps and the local QQ backup button share one foreground operation at a time. */
class PhoneTapService : AccessibilityService() {
    companion object {
        @Volatile internal var connected: PhoneTapService? = null
            private set
    }

    private data class Request(val app: String, val name: String, val label: String)
    private data class Target(val window: Int, val bounds: Rect, val id: String?)
    private val handler = Handler(Looper.getMainLooper())
    private val expire = Runnable { finishRequest(qqBackup?.timeoutMessage() ?: mobileText("点屏请求已过期。", "Tap request expired.")) }
    private var approvalValid: (() -> Boolean)? = null
    private var onResult: ((Boolean, String) -> Unit)? = null
    private var request: Request? = null
    private var qqBackup: QqBackupRoute? = null
    private var qqCheckQueued = false
    private val checkQq = Runnable { qqCheckQueued = false; advanceQqBackup() }
    private var overlay: LinearLayout? = null
    private var confirm: Button? = null
    private var hint: TextView? = null
    private var displayed: Target? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        MobileLanguage.restore(this)
        connected = this
        cancel()
    }

    internal fun arm(app: String, label: String) {
        cancel()
        require(PhoneAssistantSettings.target(this) == app && label.isNotBlank() && label.length <= 60)
        check(PhoneAssistantSettings.unlocked(this)) { mobileText("请先解锁手机。", "Unlock your phone first.") }
        request = Request(app, PhoneAssistantSettings.appName(this, app), label)
        watchWindows()
        handler.postDelayed(expire, 60_000)
        handler.postDelayed(::refresh, 200)
    }

    internal fun armConfirmedApp(app: String, label: String, valid: () -> Boolean, result: (Boolean, String) -> Unit) {
        check(request == null && qqBackup == null && valid()) { mobileText("手机有其他操作，或本次请求已失效。", "The phone is busy or this request has expired.") }
        require(label.isNotBlank() && label.length <= 60)
        request = Request(app, PhoneAssistantSettings.appName(this, app), label)
        approvalValid = valid
        onResult = result
        watchWindows()
        handler.postDelayed(expire, 60_000)
        handler.postDelayed(::refresh, 200)
    }

    private fun watchWindows() {
        serviceInfo = serviceInfo.apply {
            eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or AccessibilityEvent.TYPE_WINDOWS_CHANGED
            packageNames = null
        }
    }

    internal fun armQqBackup() {
        cancel()
        check(PhoneAssistantSettings.unlocked(this)) { mobileText("请先解锁手机。", "Unlock your phone first.") }
        qqBackup = QqBackupRoute()
        watchWindows()
        handler.postDelayed(expire, 12_000)
        scheduleQqCheck()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (qqBackup != null) scheduleQqCheck() else if (request != null) refresh()
    }

    private fun focusedRoot() = windows.firstOrNull { it.isFocused && it.type == AccessibilityWindowInfo.TYPE_APPLICATION }?.root

    private fun foreground(app: String): AccessibilityNodeInfo? =
        if (PhoneAssistantSettings.unlocked(this) && (approvalValid?.invoke() ?: (PhoneAssistantSettings.target(this) == app)))
            focusedRoot()?.takeIf { it.packageName == app } else null

    private fun AccessibilityNodeInfo.exact(label: String) = findAccessibilityNodeInfosByText(label).filter {
        it.packageName == packageName && it.windowId == windowId && it.isVisibleToUser && !it.isPassword && !it.isEditable &&
            (it.text?.toString() == label || it.contentDescription?.toString() == label)
    }

    private fun clickable(root: AccessibilityNodeInfo, nodes: List<AccessibilityNodeInfo>): Pair<Target, AccessibilityNodeInfo>? {
        val matches = linkedMapOf<Target, AccessibilityNodeInfo>()
        for (node in nodes) {
            var target: AccessibilityNodeInfo = node
            while (!target.isClickable) target = target.parent ?: break
            if (!target.isClickable || !target.isVisibleToUser || !target.isEnabled || target.isEditable || target.isPassword ||
                target.packageName != root.packageName || target.windowId != root.windowId) continue
            val bounds = Rect().also { target.getBoundsInScreen(it) }
            if (bounds.isEmpty) continue
            val identity = Target(target.windowId, bounds, target.viewIdResourceName)
            if (identity in matches && matches[identity] != target) return null
            matches[identity] = target
        }
        return matches.entries.singleOrNull()?.let { it.key to it.value }
    }

    private fun scheduleQqCheck() {
        if (qqCheckQueued) return
        qqCheckQueued = true
        handler.postDelayed(checkQq, 220)
    }

    private fun advanceQqBackup() {
        val route = qqBackup ?: return
        if (!PhoneAssistantSettings.unlocked(this)) { cancel(); return }
        val root = focusedRoot() ?: return
        if (root.packageName != MigrationApp.QQ.packageId) {
            if (route.sawQq) cancel()
            return
        }
        route.sawQq = true
        val cache = mutableMapOf<String, List<AccessibilityNodeInfo>>()
        fun nodes(label: String) = cache.getOrPut(label) { root.exact(label) }
        // QQ may expose only the text child in a label search, with the action on its parent.
        fun isButton(node: AccessibilityNodeInfo) = generateSequence(node) { it.parent }.take(4)
            .firstOrNull { it.isClickable }?.className == "android.widget.Button"
        // QQ's navigation title shares a toolbar with the back button. An identical word in a chat is not a title.
        fun title(label: String) = nodes(label).any { node ->
            node.className == "android.widget.TextView" && !node.isClickable &&
                node.parent?.exact("返回")?.any { it.isClickable } == true
        }
        val step = route.step(::title, { nodes(it).isNotEmpty() }, { nodes(it).any(::isButton) }) ?: return
        when (step) {
            QqBackupStep.SIGN_IN -> { finishRequest(mobileText("请在同一 Wi-Fi 的电脑上登录相同 QQ，再按提示授权。", "Sign in to the same QQ account on a computer on the same Wi-Fi network, then follow the prompts to authorize access.")); return }
            QqBackupStep.HANDOFF -> { finishRequest(mobileText("请按 QQ 的提示选择聊天并确认备份。", "Follow the prompts in QQ to choose chats and confirm the backup.")); return }
            else -> Unit
        }
        val label = step.label ?: return
        fun settingsRow(node: AccessibilityNodeInfo) = generateSequence(node) { it.parent }.take(4).any {
            it.isClickable && it.className?.toString()?.substringAfterLast('.') == "QUISingleLineListItem"
        }
        val candidates = nodes(label).filter { node ->
            when (step) {
                QqBackupStep.PROFILE, QqBackupStep.SETTINGS -> isButton(node)
                QqBackupStep.BACKUP -> isButton(node) || settingsRow(node)
                else -> settingsRow(node)
            }
        }
        val target = clickable(root, candidates)?.second ?: return
        if (!route.takeClick(step)) return
        if (!target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            finishRequest(mobileText("QQ 未接受点击，请在当前页面继续。", "QQ didn’t accept the tap. Continue on this page."))
            return
        }
        handler.removeCallbacks(expire)
        handler.postDelayed(expire, 10_000)
        scheduleQqCheck()
    }

    private fun refresh() {
        val active = request ?: return
        if (!PhoneAssistantSettings.unlocked(this)) { cancel(); return }
        val root = foreground(active.app)
        if (root == null) {
            if (overlay != null) cancel()
            return
        }
        val match = clickable(root, root.exact(active.label))?.first
        if (overlay == null) showOverlay(active)
        if (request !== active) return
        displayed = match
        val enabled = match != null
        val message = if (enabled) mobileText("在${active.name}点「${active.label}」？", "Tap “${active.label}” in ${active.name}?") else mobileText("在${active.name}找唯一的「${active.label}」按钮", "Find the single “${active.label}” button in ${active.name}")
        if (hint?.text != message) hint?.text = message
        if (confirm?.isEnabled != enabled) confirm?.isEnabled = enabled
    }

    private fun performConfirmed() {
        val active = request ?: return
        val expected = displayed ?: return
        val found = foreground(active.app)?.let { clickable(it, it.exact(active.label)) }
        if (found == null || found.first != expected) {
            finishRequest(mobileText("页面已变化，请重新选择。", "The page changed. Select again."))
            return
        }
        // Disarm before invoking the click, even when the action synchronously changes windows.
        val result = onResult
        onResult = null
        cancel()
        val ok = runCatching { found.second.performAction(AccessibilityNodeInfo.ACTION_CLICK) }.getOrDefault(false)
        result?.invoke(ok, if (ok) mobileText("手机确认后已点「", "Tapped “") + active.label + mobileText("」一次。应用内后续结果需另行核实。", "” once after confirmation on the phone. Check the result in the app.") else mobileText("应用未接受点击。", "The app didn’t accept the tap."))
        notify(if (ok) mobileText("已点「${active.label}」。", "Tapped “${active.label}”.") else mobileText("应用未接受这次点击。", "The app didn’t accept this tap."))
    }

    private fun showOverlay(active: Request) {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 8, 16, 8)
            setBackgroundColor(Color.rgb(29, 48, 42))
        }
        hint = TextView(this).apply { setTextColor(Color.WHITE); textSize = 16f }
        layout.addView(hint)
        val row = LinearLayout(this)
        confirm = Button(this).apply {
            text = mobileText("确认点一次", "Allow one tap")
            isEnabled = false
            setOnClickListener { if (request === active) performConfirmed() }
        }
        row.addView(confirm)
        row.addView(Button(this).apply { text = mobileText("取消", "Cancel"); setOnClickListener { cancel() } })
        layout.addView(row)
        val params = WindowManager.LayoutParams(-2, -2, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.END
        }
        try {
            getSystemService(WindowManager::class.java).addView(layout, params)
            overlay = layout
        } catch (_: RuntimeException) { finishRequest(mobileText("无法显示确认按钮，请重新开启点屏辅助。", "Can’t show confirmation. Enable tap assistance again.")) }
    }

    internal fun cancel() {
        val result = onResult
        onResult = null
        approvalValid = null
        result?.invoke(false, mobileText("手机已取消点屏或未找到唯一目标。", "Tap canceled or no unique target found."))
        request = null
        qqBackup = null
        handler.removeCallbacks(checkQq)
        qqCheckQueued = false
        handler.removeCallbacks(expire)
        overlay?.let { runCatching { getSystemService(WindowManager::class.java).removeViewImmediate(it) } }
        overlay = null; confirm = null; hint = null; displayed = null
        serviceInfo?.let { info -> info.eventTypes = 0; serviceInfo = info }
    }

    private fun notify(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    private fun finishRequest(message: String) { cancel(); notify(message) }
    override fun onInterrupt() = cancel()
    override fun onDestroy() {
        if (connected === this) connected = null
        cancel()
        super.onDestroy()
    }
}
