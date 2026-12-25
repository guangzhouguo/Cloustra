package com.cloustra.workspace

import java.net.URI
import org.json.JSONObject

internal data class WorkspaceHost(val id: String, val root: URI, val name: String, val online: Boolean) {
    fun contains(page: URI): Boolean = page.resolve("/") == root.resolve("/") &&
        page.rawPath.startsWith(root.rawPath) && page.normalize().rawPath == page.rawPath
}

internal class WorkspaceHostDirectory(val accountId: String, val accountOrigin: URI, private val targets: List<WorkspaceHost>) {
    fun hostAt(url: URI) = targets.firstOrNull { it.contains(url) }

    /** Return to this app's original development workspace when the user chooses its computer. */
    fun computers(home: URI): List<WorkspaceHost> {
        val original = targets.firstOrNull { it.root == home }
        return targets.distinctBy { it.id }.map { if (original?.id == it.id) original else it }
    }

    fun entry(url: URI): WorkspaceHost? {
        if (url.rawQuery !in listOf(null, "app=codex") || url.rawFragment != null) return null
        val target = hostAt(url) ?: return null
        val within = url.rawPath.removePrefix(target.root.rawPath)
        return target.takeIf { within.isEmpty() || url.rawQuery == null && phoneConversation.matches(within) }
    }

    companion object {
        private val uuid = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
        private val phoneConversation = Regex("api/phone-devices/${uuid.pattern}/conversation", RegexOption.IGNORE_CASE)
        private val computerPath = Regex("/computers/${uuid.pattern}/(?:${phoneConversation.pattern})?", RegexOption.IGNORE_CASE)

        fun candidate(home: URI, page: URI): Boolean =
            page.scheme == "https" && page.host.equals(home.host, ignoreCase = true) && page.rawUserInfo == null &&
                (page.rawPath == "/" || computerPath.matches(page.rawPath.orEmpty())) &&
                page.rawQuery in listOf(null, "app=codex") && page.rawFragment == null

        fun read(home: URI, session: JSONObject, accountEntry: Boolean = false): WorkspaceHostDirectory {
            val account = session.getJSONObject("account")
            require(account.optString("activation") == "active" && uuid.matches(account.getString("id")))
            // The account portal has no hostId. Only a development entry can supply an alternate port.
            val authority = if (accountEntry) {
                require(!session.optBoolean("development") && session.isNull("hostId"))
                home
            } else {
                val origin = URI(session.getString("accountOrigin"))
                val root = origin.resolve("/")
                require(origin.rawPath.isEmpty() && origin.rawQuery == null && origin.rawFragment == null &&
                    candidate(home, root) && root != home && session.optBoolean("development"))
                root
            }
            val hosts = session.getJSONArray("hosts")
            require(hosts.length() in 1..256)
            val targets = buildList {
                for (i in 0 until hosts.length()) {
                    val host = hosts.getJSONObject(i)
                    val id = host.getString("id")
                    val name = host.getString("name")
                    val online = host.optBoolean("online")
                    val canonical = URI(host.getString("url"))
                    require(uuid.matches(id) && canonical == authority.resolve("computers/$id/"))
                    add(WorkspaceHost(id, canonical, name, online))
                    if (!accountEntry && !host.isNull("developmentUrl")) {
                        val dev = URI(host.getString("developmentUrl"))
                        require(candidate(home, dev) && dev == dev.resolve("/") && dev != authority)
                        add(WorkspaceHost(id, dev, name, online))
                    }
                }
            }
            require(targets.map { it.root }.distinct().size == targets.size)
            if (!accountEntry) require(targets.any { it.root == home && it.id == session.getString("hostId") })
            return WorkspaceHostDirectory(account.getString("id"), authority, targets)
        }
    }
}
