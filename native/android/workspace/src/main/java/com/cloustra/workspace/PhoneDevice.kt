package com.cloustra.workspace

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.StatFs
import android.os.VibrationEffect
import android.os.Vibrator
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncStore
import com.cloustra.sync.SyncWorker
import org.json.JSONObject
import java.security.SecureRandom
import java.util.UUID

internal class PhoneDevice(private val context: Context) {
    val applications = PhoneApplications(context)
    private val prefs = context.getSharedPreferences("account-phone", Context.MODE_PRIVATE)
    data class Session(val account: String, val host: String, val home: String, val cookie: String, val api: SyncApi) {
        val key get() = "$account/$host"
    }
    private var cached: Session? = null
    fun session(): Session {
        val home = WorkspaceTarget.requireHome(context)
        val cookie = SyncApi.accountCookie(home) ?: error(mobileText("请先在云舱工作台登录账号。", "Please log in with your account on the Cloustra dashboard."))
        cached?.takeIf { it.home == home && it.cookie == cookie }?.let { return it }
        val data = SyncApi(home, cookie, "").json("account/session")
        WorkspaceTarget.requireOwner(context, home, data)
        val account = data.getJSONObject("account")
        val owner = UUID.fromString(account.getString("id")).toString()
        val host = UUID.fromString(data.getString("hostId")).toString()
        val api = SyncApi(home, cookie, SyncApi.credentials(home, cookie)) {
            check(WorkspaceTarget.selected(context) == home && SyncApi.accountCookie(home) == cookie) { mobileText("手机帐号或主机已改变。", "Mobile account or host has changed.") }
        }
        return Session(owner, host, home, cookie, api).also { cached = it }
    }
    fun invalidate() { cached = null }
    fun enabled() = prefs.getBoolean("enabled", false)
    fun enabledFor(s: Session) = enabled() && prefs.getString("owner", "") == s.key && WorkspaceTarget.selected(context) == s.home
    private fun id(s: Session) = prefs.getString("id/" + s.key, null) ?: error(mobileText("请先加入设备。", "Please connect the device first."))
    private fun proof(s: Session) = prefs.getString("proof/" + s.key, null) ?: error(mobileText("请先加入设备。", "Please connect the device first."))
    private fun body(s: Session) = JSONObject().put("proof", proof(s))
    private fun path(s: Session, suffix: String) = "phone-devices/" + id(s) + "/" + suffix
    fun enroll(s: Session) {
        if (!prefs.contains("proof/" + s.key)) {
            val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            check(prefs.edit().putString("proof/" + s.key, secret).putString("id/" + s.key, UUID.randomUUID().toString()).commit())
        }
        register(s)
        check(prefs.edit().putString("owner", s.key).putBoolean("enabled", true).commit())
    }
    private fun register(s: Session) {
        s.api.json("phone-devices/enroll", "POST", body(s).put("id", id(s)).put("name", Build.MODEL.trim().take(80).ifEmpty { "Android" }))
    }
    fun renew(s: Session) { check(enabledFor(s));register(s) }
    fun pauseLocal() {
        check(prefs.edit().putBoolean("enabled", false).commit())
        PhoneApproval.show(null)
        PhoneApproval.invalidateTap(null)
    }
    private fun active(s: Session) = enabledFor(s) && SyncApi.accountCookie(s.home) == s.cookie
    private fun save(s: Session, result: JSONObject) {
        check(prefs.edit().putString("receipt/" + s.key, result.toString()).commit())
    }
    private fun initial(request: String) = JSONObject().put("requestId", request).put("ok", false)
        .put("text", "手机中断了本次任务，结果无法确认。")

    // Revalidate the server-side grant and the exact installation after the user confirms.
    fun respond(s: Session, req: PhoneApproval, accepted: Boolean, activity: android.app.Activity) {
        check(active(s) && req.owner == s.key && req == PhoneApproval.pending)
        val latest = s.api.json(path(s, "poll"), "POST", body(s)).optJSONObject("task")
        check(latest != null && applications.request(s.key, latest) == req && active(s)) { mobileText("任务已失效，请重新发起。", "Task has failed. Please attempt again.") }
        activity.runOnUiThread {
            if (req != PhoneApproval.pending || !active(s)) return@runOnUiThread
            val result = initial(req.id)
            fun complete(ok: Boolean, text: String) {
                save(s, result.put("ok", ok).put("text", text))
            }
            if (prefs.getString("receipt/" + s.key, null)?.let { JSONObject(it).optString("requestId") } == req.id) return@runOnUiThread
            // Do not let the poller send the crash-recovery receipt while startActivity is still running.
            PhoneApproval.responding = req.id
            try {
                save(s, result)
                PhoneApproval.show(null)
                if (!accepted) { complete(false, "已在手机上拒绝本次请求。"); return@runOnUiThread }
                try {
                    applications.launch(activity, req, {
                        active(s) && applications.shared(s.key) && System.currentTimeMillis() < req.expires
                    }, ::complete)
                } catch (_: Exception) {
                    PhoneApproval.tapping = null
                    complete(false, "未能启动应用。请解锁手机，点屏时还需开启手机助手的点屏辅助。")
                }
            } finally {
                PhoneApproval.responding = null
            }
        }
    }
    fun pauseOnHost(s: Session) { s.api.json(path(s, "pause"), "POST", body(s)) }
    fun poll(s: Session) {
        check(enabledFor(s))
        val response = s.api.json(path(s, "poll"), "POST", body(s))
        val task = response.optJSONObject("task")
        check(active(s))
        PhoneApproval.invalidateTap(task?.optString("id"))
        if (PhoneApproval.pending?.id != task?.optString("id")) PhoneApproval.show(null)
        val desk = response.optJSONObject("desk")
        if (desk != null) applications.sync(s.key, desk) { catalog ->
            check(active(s))
            s.api.json(path(s, "catalog"), "POST", body(s).put("catalog", catalog))
        }
        if (task == null) return
        val request = UUID.fromString(task.getString("id")).toString()
        check(enabledFor(s) && SyncApi.accountCookie(s.home) == s.cookie)
        val key = "receipt/" + s.key
        val saved = prefs.getString(key, null)?.let { JSONObject(it) }
        if (PhoneApproval.responding == request || PhoneApproval.tapping == request) return
        val action = task.getString("action")
        val receipt = if (saved?.optString("requestId") == request) {
            // Re-read the final receipt after the UI thread releases the request.
            JSONObject(requireNotNull(prefs.getString(key, null))).also { check(it.optString("requestId") == request) }
        } else {
            val result = initial(request)
            try {
                if (action.startsWith("app_")) check(task.getLong("expires") > System.currentTimeMillis()) { "指令已过期。" }
                if (action == "app_open" || action == "app_tap" || action == "app_calendar") {
                    val proposal = applications.request(s.key, task)
                    if (PhoneApproval.pending != proposal) PhoneApproval.show(proposal)
                    return
                }
                save(s, result)
                val text = if (action.startsWith("app_")) applications.read(s.key, task) else execute(s, action)
                result.put("text", text).put("ok", true)
            } catch (e: Exception) { result.put("text", e.localizedMessage?.take(300) ?: "手机未能执行这条任务。") }
            save(s, result)
            result
        }
        if (PhoneApproval.pending?.id == request) PhoneApproval.show(null)
        check(enabledFor(s) && SyncApi.accountCookie(s.home) == s.cookie)
        s.api.json(path(s, "receipt"), "POST", JSONObject(receipt.toString()).put("proof", proof(s)))
    }
    private fun execute(s: Session, action: String): String = when (action) {
        "status" -> {
            val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
            val power = if (level >= 0 && scale > 0) (level * 100 / scale).toString() + "%" else "未知"
            val plugged = (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
            val network = context.getSystemService(ConnectivityManager::class.java)
            val caps = network.getNetworkCapabilities(network.activeNetwork)
            val type = when { caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "Wi-Fi"
                caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "移动网络"; else -> "其他网络" }
            val gib = StatFs(context.filesDir.absolutePath).availableBytes / 1073741824.0
            "手机电量 $power，" + (if (plugged) "已接电源" else "使用电池") + "。当前使用$type，可用存储约 " + java.lang.String.format(java.util.Locale.ROOT, "%.1f GiB。", gib)
        }
        "vibrate" -> {
            @Suppress("DEPRECATION") val vibrator = context.getSystemService(Vibrator::class.java)
            check(vibrator.hasVibrator()) { mobileText("这部手机没有振动器。", "This phone does not have a vibrator.") }
            vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 450, 180, 450, 180, 450), -1))
            "手机已触发三次短振动。"
        }
        "backup_status", "backup_now" -> SyncStore(context).use { store ->
            val jobs = store.jobs().filter { job ->
                (job.optBoolean("workspaceSession") || job.optBoolean("photosOnly")) &&
                    job.optString("home") == s.home && job.optString("accountId") == s.account &&
                    job.optString("hostId") == s.host && !job.optBoolean("paused") && !job.optBoolean("authRequired")
            }
            if (jobs.isEmpty()) "这部手机尚未开启备份来源。可在手机「我 → 手机数据备份」中选择。"
            else if (action == "backup_status") "手机当前有 ${jobs.size} 项已启用的备份来源。"
            else {
                for (job in jobs) { check(enabledFor(s) && SyncApi.accountCookie(s.home) == s.cookie); SyncWorker.enqueueNow(context, job.getString("id")) }
                "已在手机上提交 ${jobs.size} 项备份检查。安卓会按各来源的网络和充电设置执行。"
            }
        }
        else -> error(mobileText("这部手机不支持此动作。", "This mobile phone does not support this action."))
    }
}
