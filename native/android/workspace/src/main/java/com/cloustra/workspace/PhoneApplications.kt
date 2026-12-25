package com.cloustra.workspace

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.provider.CalendarContract
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject

internal object NoticeStats {
    // Only aggregate counts leave the handset. Never return notification keys, titles, bodies or codes.
    private val categories = listOf(
        Regex("已签收|已送达|已取件") to "已送达或取件",
        Regex("待取件|取件码|请取件|包裹已到") to "待取件",
        Regex("派送中|正在派送") to "派送中",
        Regex("运输中|快递已发出|包裹已发货") to "运输中"
    )
    fun summarize(texts: List<String>): String {
        val groups = texts.mapNotNull { text -> categories.firstOrNull { it.first.containsMatchIn(text) }?.second }
            .groupingBy { it }.eachCount()
        return texts.size.toString() + " 条可见通知" + groups.entries.joinToString("") { "，" + it.key + " " + it.value + " 条" }
    }
}

internal data class PhoneApproval(val owner: String, val id: String, val app: String, val name: String,
                                  val label: String?, val expires: Long, val train: RailDeparture? = null, val lead: Int = 0) {
    companion object {
        private val main = Handler(Looper.getMainLooper())
        @Volatile var pending: PhoneApproval? = null
            private set
        @Volatile var responding: String? = null
        @Volatile var tapping: String? = null
        var listener: (() -> Unit)? = null
        fun show(next: PhoneApproval?) {
            if (pending == next) return
            pending = next
            main.post { listener?.invoke() }
        }
        fun invalidateTap(expected: String?) {
            val active = tapping ?: return
            if (active != expected) main.post {
                if (active == tapping) PhoneTapService.connected?.cancel()
            }
        }
    }
}

internal class PhoneApplications(private val context: Context) {
    private val prefs = context.getSharedPreferences("phone-app-sharing", Context.MODE_PRIVATE)
    private val pm = context.packageManager
    private val settings by lazy { pm.resolveActivity(Intent(android.provider.Settings.ACTION_SETTINGS), 0)?.activityInfo?.packageName }
    private val unsafe = Regex("[\\x00-\\x1f\\x7f\\u202a-\\u202e\\u2066-\\u2069]")
    private fun safe(s: String?, limit: Int, fallback: String) =
        s.orEmpty().replace(unsafe, "").trim().take(limit).ifBlank { fallback.take(limit) }
    fun shared(key: String) = prefs.getBoolean("share/$key", false)
    fun summaries(key: String) = shared(key) && prefs.getBoolean("stats/$key", false)
    fun rail(key: String) = summaries(key) && prefs.getBoolean("rail/$key", false)
    fun configure(key: String, share: Boolean, stats: Boolean, trains: Boolean = false) {
        check(prefs.edit().putBoolean("share/$key", share).putBoolean("stats/$key", share && stats)
            .putBoolean("rail/$key", share && stats && trains)
            .putString("dirty/$key", java.util.UUID.randomUUID().toString()).commit())
        if (!share) { PhoneApproval.show(null); PhoneApproval.invalidateTap(null) }
    }
    private fun entry(id: String): JSONObject {
        require(id != context.packageName && id != settings && pm.getLaunchIntentForPackage(id) != null)
        val info = pm.getPackageInfo(id, 0)
        return JSONObject().put("id", id)
            .put("name", safe(pm.getApplicationLabel(pm.getApplicationInfo(id, 0)).toString(), 100, id))
            .put("version", safe(info.versionName, 80, "未知"))
            .put("stamp", info.firstInstallTime.toString())
    }
    private fun calendarIntent() = Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
    fun catalog(key: String): JSONObject {
        check(shared(key))
        val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val calendars = pm.queryIntentActivities(calendarIntent(), 0).map { it.activityInfo.packageName }.toSet()
        val apps = pm.queryIntentActivities(query, 0).asSequence().map { it.activityInfo.packageName }.distinct()
            .filter { it.matches(Regex("[a-zA-Z][A-Za-z0-9_]*(?:[.][A-Za-z0-9_]+)+")) && it.length <= 200 }
            .mapNotNull { runCatching { entry(it).put("calendar", it in calendars) }.getOrNull() }.sortedBy { it.getString("name") }.take(1500).toList()
        return JSONObject().put("apps", JSONArray(apps)).put("summaries", summaries(key)).put("rail", rail(key))
    }
    fun sync(key: String, desk: JSONObject, send: (Any) -> Unit) {
        if (desk.optInt("protocol") != 1) return
        val dirty = prefs.getString("dirty/$key", null)
        val share = shared(key)
        if (dirty == null && !desk.optBoolean("refresh") && desk.optBoolean("known") && desk.optBoolean("shared") == share) return
        val catalog = if (share) catalog(key) else JSONObject.NULL
        if (share != shared(key) || dirty != prefs.getString("dirty/$key", null)) return
        send(catalog)
        if (dirty != null && dirty == prefs.getString("dirty/$key", null)) prefs.edit().remove("dirty/$key").apply()
    }
    private fun validate(key: String, target: JSONObject): JSONObject {
        check(shared(key)) { "手机已关闭应用共享。" }
        val current = runCatching { entry(target.getString("id")) }.getOrNull()
        check(current != null && current.getString("stamp") == target.getString("stamp") &&
            current.getString("name") == target.getString("name")) { "应用已变化，请刷新列表并重新核对授权。" }
        return current
    }
    private fun departure(key: String, tomorrow: Boolean): RailDeparture {
        check(rail(key)) { "请在手机上单独允许提取车次。" }
        val result = PhoneNotifications.connected?.departure(tomorrow) ?: error("请在手机助手中开启通知读取权限。")
        check(rail(key) && PhoneAssistantSettings.unlocked(context)) { "车次授权已变化或手机已锁定。" }
        return result
    }
    fun read(key: String, task: JSONObject): String {
        val targets = task.getJSONArray("targets")
        require(targets.length() in 1..12)
        if (task.getString("action") == "app_train") {
            check(validate(key, targets.getJSONObject(0)).getString("id") == RailDeparture.SOURCE)
            return departure(key, task.optBoolean("tomorrow")).json().toString()
        }
        if (task.getString("action") == "app_info") {
            val app = validate(key, targets.getJSONObject(0))
            return app.getString("name") + " · 版本 " + app.getString("version") + " · " + app.getString("id")
        }
        check(task.getString("action") == "app_summary" && summaries(key)) { "请在手机允许通知统计。" }
        val apps = (0 until targets.length()).map { validate(key, targets.getJSONObject(it)) }
        val listener = PhoneNotifications.connected
        check(listener != null && PhoneNotifications.granted(context)) { "请在手机助手开启通知读取权限。" }
        val stats = listener.summarize(apps.map { it.getString("id") }.toSet())
        check(summaries(key) && PhoneAssistantSettings.unlocked(context)) { "请解锁手机并检查通知统计授权。" }
        return (apps.joinToString("\n") { it.getString("name").take(50) + " · " + stats.getValue(it.getString("id")) } +
            "\n仅统计当前可见通知，物流分类按通知条数计算，不代表订单总数。").take(1900)
    }
    fun request(key: String, task: JSONObject): PhoneApproval {
        val app = validate(key, task.getJSONArray("targets").getJSONObject(0))
        if (task.getString("action") == "app_calendar") {
            val event = task.getJSONObject("event")
            val train = departure(key, task.optBoolean("tomorrow"))
            val lead = task.getInt("lead")
            check(train.train == event.getString("train") && train.departure == event.getLong("departure") &&
                train.origin == event.getString("origin") && train.destination == event.getString("destination") &&
                lead in setOf(15, 30, 60, 120) && train.departure - lead * 60000L > System.currentTimeMillis()) {
                "车次通知已变化或提醒时间已过，请重新查询。"
            }
            return PhoneApproval(key, task.getString("id"), app.getString("id"), app.getString("name"), null,
                task.getLong("expires"), train, lead)
        }
        val tap = task.getString("action") == "app_tap"
        require(tap || task.getString("action") == "app_open")
        val label = if (tap) task.getString("label").also { require(it.isNotBlank() && it.length <= 60) } else null
        return PhoneApproval(key, task.getString("id"), app.getString("id"), app.getString("name"), label, task.getLong("expires"))
    }
    fun launch(activity: Activity, req: PhoneApproval, valid: () -> Boolean, finish: (Boolean, String) -> Unit) {
        check(activity.hasWindowFocus() && valid() && PhoneAssistantSettings.unlocked(context))
        val train = req.train
        if (train != null) {
            check(rail(req.owner))
            val start = train.departure - req.lead * 60000L
            check(start > System.currentTimeMillis())
            val event = calendarIntent().setPackage(req.app)
                .putExtra(CalendarContract.Events.TITLE, train.train + " " + train.origin + " → " + train.destination + " · 距发车 " + req.lead + " 分钟")
                .putExtra(CalendarContract.Events.EVENT_LOCATION, train.origin)
                .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start)
                .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, train.departure)
            activity.startActivity(event)
            finish(true, "已请求打开日历草稿，请在手机日历核对时间、提醒并保存。尚未确认保存结果。")
            return
        }
        val launch = pm.getLaunchIntentForPackage(req.app) ?: error("应用无法打开。")
        val tap = req.label?.let { PhoneTapService.connected ?: error("请先在手机助手开启点屏辅助。") }
        if (tap != null) {
            PhoneApproval.tapping = req.id
            tap.armConfirmedApp(req.app, requireNotNull(req.label), valid) { ok, msg ->
                finish(ok, msg)
                PhoneApproval.tapping = null
            }
        }
        try {
            activity.startActivity(launch)
            if (tap == null) finish(true, "已在手机确认，已请求系统启动「"+req.name+"」。")
        } catch (e: Exception) {
            tap?.cancel()
            throw e
        }
    }
}
