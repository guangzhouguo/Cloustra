package com.cloustra.workspace

import android.content.Context
import org.json.JSONObject
import java.net.URI

internal object WorkspaceTarget {
    private val computerPath = Regex("/computers/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/")

    fun selectsHost(context: Context) = context.resources.getBoolean(R.bool.workspace_select_host)

    /** The account portal links to an owned computer's root, optionally with an app query. */
    fun stableHome(origin: String, page: String): String? {
        val base = URI(origin)
        val url = runCatching { URI(page) }.getOrNull() ?: return null
        if (url.scheme != "https" || url.rawUserInfo != null || url.host == null ||
            !url.host.equals(base.host, ignoreCase = true) || effectivePort(url) != effectivePort(base)) return null
        val path = url.rawPath ?: return null
        if (!computerPath.matches(path)) return null
        return base.resolve(path).toASCIIString()
    }

    private fun effectivePort(url: URI) = if (url.port == -1) 443 else url.port

    fun selected(context: Context): String? {
        val entry = context.getString(R.string.workspace_url)
        if (!selectsHost(context)) return entry
        val saved = context.getSharedPreferences("workspace-host-selection", Context.MODE_PRIVATE)
            .getString("entry", null) ?: return null
        return saved.takeIf { stableHome(entry, it) == it }
    }

    fun requireHome(context: Context) = selected(context) ?: error(mobileText("请先登录云舱帐号并选择一台主机。", "Please log in to your Cloustra account and select a Host first."))

    fun matchesHost(stable: Boolean, home: String, id: String, listedUrl: String, development: Boolean): Boolean {
        if (!stable) return development && home == listedUrl
        if (development) return false
        val listed = runCatching { URI(listedUrl) }.getOrNull() ?: return false
        return listed.rawQuery == null && listed.rawFragment == null &&
            computerPath.matchEntire(listed.rawPath.orEmpty())?.groupValues?.get(1) == id &&
            stableHome(home, listedUrl) == home
    }

    fun requireOwner(context: Context, home: String, data: JSONObject) {
        val stable = selectsHost(context)
        val account = data.getJSONObject("account")
        if (stable) {
            val owner = context.getSharedPreferences("workspace-host-selection", Context.MODE_PRIVATE)
                .getString("account", null)
            require(owner == account.getString("id") && selected(context) == home) { mobileText("请重新选择当前帐号的主机。", "Please select a different Host for your account.") }
        }
        val hostId = data.getString("hostId")
        val hosts = data.getJSONArray("hosts")
        val key = if (stable) "url" else "developmentUrl"
        require(account.optString("activation") == "active" &&
            (0 until hosts.length()).any { index ->
                val host = hosts.getJSONObject(index)
                host.optString("id") == hostId &&
                    matchesHost(stable, home, hostId, host.optString(key), data.optBoolean("development"))
            }) { "请在工作台登录有权访问这台主机的帐号。" }
    }
}
