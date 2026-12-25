package com.cloustra.workspace

import com.cloustra.sync.BLOCK
import com.cloustra.sync.FILE_LIMIT
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import android.net.Uri
import com.cloustra.sync.QqChatFiles
import com.cloustra.sync.WechatChatFiles
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID

internal enum class MigrationApp(val label: String, val packageId: String) {
    WECHAT("微信", "com.tencent.mm"), QQ("QQ", "com.tencent.mobileqq");

    val chatRoot get() = if (this == QQ) QqChatFiles.ROOT else WechatChatFiles.ROOT
    fun isChatTree(uri: Uri) = if (this == QQ) QqChatFiles.isTree(uri) else WechatChatFiles.isTree(uri)
}

internal fun canonicalId(value: String): String = UUID.fromString(value).toString().also { require(it == value) }
internal fun ByteArray.hexDigest() = joinToString("") { "%02x".format(it.toInt() and 255) }

internal data class LibraryItem(val id: String, val name: String, val directory: Boolean, val size: Long, val revision: Int)

/** Restore through the signed-in host file center. A new phone has no access to the old phone's sync credentials. */
internal class AppMigrationLibrary(private val api: SyncApi, account: String) {
    private val accountFolder = "账号 " + UUID.nameUUIDFromBytes(("phone-migration/" + canonicalId(account)).toByteArray()).toString().take(13)

    private fun item(row: JSONObject, parent: String?): LibraryItem {
        val actualParent = if (row.isNull("parentId")) null else row.getString("parentId")
        require(actualParent == parent && row.isNull("trashedAt"))
        val kind = row.getString("kind")
        require(kind == "file" || kind == "folder")
        return LibraryItem(canonicalId(row.getString("id")), row.getString("name"), kind == "folder",
            row.getLong("size"), row.getInt("revision"))
    }

    fun children(parent: String?): List<LibraryItem> {
        val entries = linkedMapOf<String, LibraryItem>()
        var offset = 0
        do {
            val scope = parent?.let { "&parentId=" + canonicalId(it) }.orEmpty()
            val page = api.json("files?view=files&offset=$offset$scope")
            val rows = page.getJSONArray("items")
            for (i in 0 until rows.length()) {
                val child = item(rows.getJSONObject(i), parent)
                check(entries.put(child.id, child) == null) { mobileText("备份目录正在变化，请再试一次。", "The backup directory is changing. Please try again.") }
            }
            if (page.isNull("nextOffset")) {
                check(entries.size == page.getInt("total")) { mobileText("文件清单已变化，请再试一次。", "The file list has changed. Please try again.") }
                return entries.values.toList()
            }
            val next = page.getInt("nextOffset")
            require(next == offset + rows.length() && next > offset && next <= 1000000)
            offset = next
        } while (true)
    }

    private fun directory(parent: String?, name: String, create: Boolean): LibraryItem? {
        fun find() = children(parent).singleOrNull { it.name == name }?.also {
            check(it.directory) { mobileText("文件中心已存在同名文件，请先整理该名称。", "A file with the same name already exists in the file center. Please rename the file.") }
        }
        find()?.let { return it }
        if (!create) return null
        val body = JSONObject().put("requestId", UUID.randomUUID().toString()).put("action", "mkdir").put("name", name)
        parent?.let { body.put("parentId", it) }
        return try {
            item(api.json("files/actions", "POST", body).getJSONArray("items").getJSONObject(0), parent)
                .also { require(it.directory && it.name == name) }
        } catch (e: SyncHttpError) {
            if (e.status != 409) throw e
            find() ?: throw e
        }
    }

    private fun appFolder(app: MigrationApp, create: Boolean): LibraryItem? {
        val group = directory(null, "手机换机备份", create) ?: return null
        val owner = directory(group.id, accountFolder, create) ?: return null
        return directory(owner.id, app.label, create)
    }

    fun sources(app: MigrationApp) = appFolder(app, false)?.let { children(it.id).filter(LibraryItem::directory) }.orEmpty()

    fun prepareSource(app: MigrationApp, label: String, jobId: String): String {
        val folder = checkNotNull(appFolder(app, true))
        val safe = label.replace(Regex("[\\\\/:<>\\\"|?*\\p{Cntrl}]"), "_").trim(' ', '.').take(120).ifEmpty { app.label }
        return checkNotNull(directory(folder.id, "$safe · ${canonicalId(jobId).take(8)}", true)).id
    }

    /** Keep a second catalogue reference to the immutable bytes before freeing the handset.
     * A later backup to the same chat path can then advance independently. */
    fun preserveFile(app: MigrationApp, source: LibraryItem, sha: String): LibraryItem {
        require(!source.directory && sha.matches(Regex("[a-f0-9]{64}")))
        val group = checkNotNull(directory(null, mobileText("手机释放归档", "Mobile Phone Archive Release"), true))
        val owner = checkNotNull(directory(group.id, accountFolder, true))
        val appDir = checkNotNull(directory(owner.id, app.label, true))
        val bucket = checkNotNull(directory(appDir.id, sha, true))
        val existing = children(bucket.id).firstOrNull { !it.directory && it.size == source.size }
        if (existing != null) return existing
        val request = UUID.nameUUIDFromBytes("chat-archive:${bucket.id}:${source.id}:${source.revision}".toByteArray())
        val target = JSONObject().put("id", source.id).put("revision", source.revision)
        val body = JSONObject().put("action", "copy").put("requestId", request.toString())
            .put("parentId", bucket.id).put("items", JSONArray().put(target))
        return item(api.json("files/actions", "POST", body).getJSONArray("items").getJSONObject(0), bucket.id)
            .also { require(!it.directory && it.size == source.size) }
    }

    /** Use the file center's immutable, revision-pinned download and its SHA-256, including for empty files. */
    fun withFile(entry: LibraryItem, consume: (String, (OutputStream) -> Unit) -> Unit) {
        require(!entry.directory && entry.size in 0..FILE_LIMIT && entry.revision > 0)
        val id = UUID.randomUUID().toString()
        val call = JSONObject().put("operation", "files.download").put("params", JSONObject().put("id", entry.id))
            .put("query", JSONObject().put("revision", entry.revision.toString()))
        try {
            val manifest = api.json("download-transfers", "POST", JSONObject().put("id", id).put("call", call))
            val sha = manifest.getString("sha256")
            require(manifest.getString("id") == id && manifest.getLong("size") == entry.size &&
                manifest.getInt("blockBytes") == 65536 && sha.matches(Regex("[a-f0-9]{64}")))
            consume(sha) { out ->
                val digest = MessageDigest.getInstance("SHA-256")
                var offset = 0L
                while (offset < entry.size) {
                    val bytes = api.call("download-transfers/$id/ranges/${offset / 65536}")
                    check(bytes.size.toLong() == minOf(BLOCK.toLong(), entry.size - offset)) { mobileText("文件下载不完整，请重试。", "The file download is incomplete. Please try again.") }
                    out.write(bytes)
                    digest.update(bytes)
                    offset += bytes.size
                }
                check(digest.digest().hexDigest() == sha) { mobileText("主机文件完整性校验失败，请重试。", "Failed to verify the integrity of the host file. Please try again.") }
            }
        } finally {
            runCatching { api.call("download-transfers/$id", "DELETE") }
        }
    }
}
