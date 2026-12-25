package com.cloustra.workspace

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.app.Instrumentation
import android.app.UiAutomation
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo

internal class PhoneAssistantChecks(private val runner: Instrumentation) {
    private fun await(description: String, check: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 22_000
        do {
            if (check()) return
            SystemClock.sleep(180)
        } while (SystemClock.elapsedRealtime() < deadline)
        error("Timed out: $description")
    }

    fun run(phase: String, synthetic: Boolean) {
        val result = Bundle()
        try {
            val ctx = runner.targetContext
            val info = PhoneHarness(ctx).probe()
            check(info.getBoolean("ready") && info.getString("node") == "v24.20.0")
            result.putString("engine", info.getString("engine") + " " + info.getString("node"))
            if (phase == "phone-tools") {
                check(synthetic && Build.HARDWARE in setOf("ranchu", "goldfish"))
                verifyPhoneTools()
                result.putString("phone-tools", "read selected fixture, exact click once, duplicate refused")
            }
            runner.finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("failure", error.stackTraceToString()); runner.finish(Activity.RESULT_CANCELED, result)
        }
    }

    private fun verifyPhoneTools() = with(runner) {
        val ctx = targetContext
        val fixture = context.packageName
        val automation = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        automation.serviceInfo = automation.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        fun node(label: String): AccessibilityNodeInfo? = automation.windows.asSequence().mapNotNull { it.root }
            .flatMap { it.findAccessibilityNodeInfosByText(label).asSequence() }.firstOrNull { it.text?.toString() == label }
        fun select(app: String?) = runOnMainSync { PhoneAssistantSettings.select(ctx, app) }
        fun arm(label: String) = runOnMainSync { PhoneTapService.connected!!.arm(fixture, label) }

        // Use a fresh disposable emulator. Removing the grants before instrumentation
        // stops avoids Android 9 retaining a dead service connection across test runs.
        fun shell(command: String) {
            android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))
                .use { it.readBytes() }
        }
        val tap = ComponentName(ctx, PhoneTapService::class.java).flattenToString()
        val notification = ComponentName(ctx, PhoneNotifications::class.java).flattenToString()
        val previous = android.provider.Settings.Secure.getString(ctx.contentResolver, "enabled_accessibility_services")
        check(previous.isNullOrBlank() && !PhoneNotifications.granted(ctx)) { "Use a fresh synthetic AVD" }
        val previousTarget = PhoneAssistantSettings.target(ctx)
        shell("settings put secure enabled_accessibility_services $tap")
        shell("settings put secure accessibility_enabled 1")
        shell("cmd notification allow_listener $notification")
        try {
            await("notification service connected") { PhoneNotifications.connected != null }
            await("tap service connected") { PhoneTapService.connected != null }
            select(fixture)
            ctx.startActivity(Intent().setClassName(fixture, PhoneAssistantTestScreen::class.java.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            await("fixture on screen") { node("点击次数 0") != null }
            await("fixture notification") { PhoneNotifications.connected!!.current().any { it.title == "验收通知" && it.text == "周三开会" } }
            val selected = PhoneNotifications.connected!!.current().single { it.title == "验收通知" }
            check(PhoneNotifications.connected!!.current(selected.key).single() == selected)
            select(null)
            check(PhoneNotifications.connected!!.current(selected.key).isEmpty())
            select(fixture)
            arm("验收按钮")
            await("confirmation enabled") { node("确认点一次")?.isEnabled == true }
            check(node("点击次数 0") != null)
            check(node("确认点一次")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            await("exactly one click") { node("点击次数 1") != null && node("确认点一次") == null }
            arm("重名按钮")
            await("ambiguous buttons blocked") { node("确认点一次")?.isEnabled == false }
            check(node("取消")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            await("request cancelled") { node("确认点一次") == null && node("点击次数 1") != null }

            select(null)
            val apps = PhoneApplications(ctx)
            val key = "synthetic/" + java.util.UUID.randomUUID()
            check(!apps.shared(key))
            apps.configure(key, true, true)
            val catalog = apps.catalog(key).getJSONArray("apps")
            val app = (0 until catalog.length()).map { catalog.getJSONObject(it) }.single { it.getString("id") == fixture }
            val task = org.json.JSONObject().put("id", java.util.UUID.randomUUID().toString())
                .put("targets", org.json.JSONArray().put(app)).put("expires", System.currentTimeMillis() + 180000)
            val summary = apps.read(key, task.put("action", "app_summary"))
            check("1 条可见通知" in summary && "周三开会" !in summary && "验收通知" !in summary)
            val req = apps.request(key, task.put("action", "app_tap").put("label", "验收按钮"))
            val outcome = java.util.concurrent.atomic.AtomicBoolean()
            runOnMainSync {
                PhoneTapService.connected!!.armConfirmedApp(req.app, requireNotNull(req.label), { apps.shared(key) }) { ok, _ -> outcome.set(ok) }
            }
            await("bound confirmation enabled") { node("确认点一次")?.isEnabled == true }
            check(node("确认点一次")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            await("confirmed click receipt") { outcome.get() && node("点击次数 2") != null && node("确认点一次") == null }
            apps.configure(key, false, false)
            check(runCatching { apps.request(key, task) }.isFailure)
        } finally {
            select(previousTarget)
            shell("cmd notification disallow_listener $notification")
            shell("settings delete secure enabled_accessibility_services")
            shell("settings put secure accessibility_enabled 0")
            await("test permissions released") { PhoneTapService.connected == null && PhoneNotifications.connected == null }
        }
    }
}
