package com.cloustra.workspace

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import androidx.documentfile.provider.DocumentFile
import com.cloustra.sync.BLOCK
import com.cloustra.sync.ChatPreviewFiles
import com.cloustra.sync.FILE_LIMIT
import com.cloustra.sync.QqChatFiles
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncStore
import com.cloustra.sync.WechatChatFiles
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID

internal data class ChatSpaceFile(val path: String, val size: Long, val sha: String, val sourceId: String,
                                  val revision: Int, val changed: Long) {
    val key get() = UUID.nameUUIDFromBytes("$path\n$sha".toByteArray()).toString()
    fun toJson() = JSONObject().put("path", path).put("size", size).put("sha", sha)
        .put("source", sourceId).put("revision", revision).put("changed", changed)

    companion object {
        fun read(o: JSONObject) = ChatSpaceFile(SyncApi.safePath(o.getString("path")), o.getLong("size"),
            o.getString("sha"), canonicalId(o.getString("source")), o.getInt("revision"), o.getLong("changed"))
    }
}

internal object ChatSpacePolicy {
    const val KEEP_DAYS = 15
    fun due(changed: Long, now: Long) = changed > 0 && changed <= now - KEEP_DAYS * 86_400_000L
    fun due(changed: Long, seen: Long, now: Long) = changed > 0 && seen > 0 && due(maxOf(changed, seen), now)
    fun returnedSince(previousStamp: String, previousTime: Long, stamp: String, now: Long): Long =
        if (previousStamp == stamp && previousTime > 0) previousTime else now
    fun listed(root: String, path: String, children: (String) -> Set<String>): Boolean {
        var parent = root
        for (name in path.split('/')) {
            val child = "$parent/$name"
            if (child !in children(parent)) return false
            parent = child
        }
        return true
    }
    fun isPreview(path: String): Boolean {
        val parts = path.lowercase().split('/')
        return parts.any { it in setOf("chatthumb", "thumb", "thumbs", "thumbnail", "thumbnails") } ||
            parts.last().startsWith("th_")
    }

}

internal data class ChatSpaceList(val local: List<ChatSpaceFile> = emptyList(), val released: List<ChatSpaceFile> = emptyList(),
                                  val returned: Set<String> = emptySet(), val previews: Map<String, String> = emptyMap())

/** User-confirmed single-file releases. All mutations are confined to the exact system tree. */
internal class ChatFileSpace(private val context: Context, private val session: PhoneDevice.Session,
                             private val app: MigrationApp, val tree: Uri) {
    private val resolver = context.contentResolver
    private val home = session.home
    private val library = AppMigrationLibrary(session.api, session.account)
    val jobId: String
    private val root: String
    init {
        require(tree.scheme == "content" && tree.authority == "com.android.externalstorage.documents" &&
            tree.pathSegments.size == 2 && tree.pathSegments.first() == "tree" && tree.query == null && tree.fragment == null) {
            "请选择手机内部存储或 SD 卡里的备份目录。"
        }
        root = DocumentsContract.getTreeDocumentId(tree)
        require(root.substringBefore(':').isNotBlank() && root.substringAfter(':', "").isNotBlank())
        jobId = SyncStore(context).use { store -> store.jobs().singleOrNull(::belongs)?.getString("id") }
            ?: error(mobileText("当前账号找不到这个备份来源。", "The current account cannot find this backup source."))
    }
    private val markers = ChatPreviewFiles(context, jobId)
    private val receipts = markers.receipts
    private val ages = context.getSharedPreferences("chat-space-age-" + jobId, Context.MODE_PRIVATE)
    private val previewDir = File(context.noBackupFilesDir, "chat-file-previews/$jobId")
    private val readGrant get() = resolver.persistedUriPermissions.firstOrNull { it.uri == tree && it.isReadPermission }
    fun writable() = readGrant?.isWritePermission == true
    fun preview(f: ChatSpaceFile) = File(previewDir, f.key + ".jpg")

    private fun belongs(j: JSONObject) = j.optBoolean("workspaceSession") && j.optString("source") == "folder" &&
        j.optString("mode") == "backup" && j.optString("home") == home && j.optString("uri") == tree.toString() &&
        j.optString("accountId") == session.account && j.optString("hostId") == session.host && j.optString("migrationApp") == app.name

    private fun checkOwner() {
        check(!Thread.currentThread().isInterrupted && WorkspaceTarget.selected(context) == home && SyncApi.accountCookie(home) == session.cookie) { mobileText("登录已变化，请重新打开文件列表。", "The login has changed. Please reopen the file list.") }
    }

    private fun job(active: Boolean = false): JSONObject {
        checkOwner()
        val j = SyncStore(context).use { it.job(jobId) }
        check(j != null && belongs(j) && readGrant != null) { mobileText("备份来源或读取权限已变化，请重新打开目录。", "The backup source or read permissions have changed. Please reopen the directory.") }
        if (active) check(!j.optBoolean("paused") && !j.optBoolean("authRequired") && j.optString("cookie") == session.cookie) {
            "请先恢复这个来源的备份，再释放手机文件。"
        }
        return j
    }

    fun recoverInterrupted() = synchronized(lock) {
        job()
        if (!writable()) return@synchronized
        for ((key, value) in receipts.all) {
            if (key.startsWith(ChatPreviewFiles.PREFIX)) continue
            val record = JSONObject(value as String)
            if (record.has("pending")) recover(record, ChatSpaceFile.read(record))
        }
    }

    private fun uri(path: String) = DocumentsContract.buildDocumentUriUsingTree(tree, "$root/${SyncApi.safePath(path)}")
    private fun doc(path: String) = DocumentFile.fromSingleUri(context, uri(path)) ?: error(mobileText("无法读取手机文件。", "Unable to read the phone files."))
    private fun localRecord(key: String, data: JSONObject): ChatSpaceFile? {
        val remote = data.getJSONObject("remote")
        val path = SyncApi.safePath(data.getString("path"))
        val size = remote.getLong("size")
        val sha = remote.getString("sha256")
        if (key != uri(path).toString() || remote.optString("path") != path || remote.optString("kind") != "file" ||
            data.optString("hash") != sha || !sha.matches(Regex("[a-f0-9]{64}")) || size !in 1..FILE_LIMIT ||
            ChatSpacePolicy.isPreview(path)) return null
        if (app == MigrationApp.QQ && QqChatFiles.isTree(tree) && !QqChatFiles.includes(path, false)) return null
        if (app == MigrationApp.WECHAT && WechatChatFiles.isTree(tree) && !WechatChatFiles.includes(path, false)) return null
        val stamp = data.getString("stamp").split(':')
        if (stamp.size != 2 || stamp.first().toLongOrNull() != size) return null
        return ChatSpaceFile(path, size, sha, canonicalId(remote.getString("id")), remote.getInt("revision"),
            stamp.last().toLongOrNull() ?: 0L)
    }

    fun due(file: ChatSpaceFile, now: Long) = ChatSpacePolicy.due(file.changed, ages.getLong(file.key, 0L), now)

    fun list(): ChatSpaceList = synchronized(lock) {
        job()
        val archived = mutableSetOf<String>()
        val released = mutableListOf<ChatSpaceFile>()
        val previews = mutableMapOf<String, String>()
        val returned = mutableListOf<ChatSpaceFile>()
        val directories = mutableMapOf<String, Set<String>>()
        val records = receipts.all.filterKeys { !it.startsWith(ChatPreviewFiles.PREFIX) }.values.map { JSONObject(it as String) }
        for (record in records) {
            val file = ChatSpaceFile.read(record)
            archived.add(file.key)
            if (record.has("pending")) {
                if (!writable()) continue
                recover(record, file)
                directories.clear()
            }
            val present = ChatSpacePolicy.listed(root, file.path) { parent -> directories.getOrPut(parent) { childIds(parent) } }
            val warm = record.has("warmStamp") && record.getString("warmStamp") == localStamp(file.path)
            if (warm) {
                previews[file.key] = "已取回原图"
                released.add(file)
                continue
            }
            val local = returnedCopy(file, record, present)
            if (local == null && file.size <= MAX_WARM_BYTES && record.has("nativeThumb")) previews[file.key] = "读取聊天缩略图时尝试取回原图"
            record.optJSONObject("previewFile")?.takeIf { ownsPreview(file, it) }?.let {
                previews[file.key] = "旧版占位图待清理"
            }
            if (local == null) released.add(file) else returned.add(local)
        }
        val confirmed = HashMap<String, Long>()
        val locals = SyncStore(context).use { store ->
            store.entries(jobId).mapNotNull { (key, item) ->
                localRecord(key, item)?.also { confirmed[it.key] = item.optLong("backedUpAt") }
            }
        }.filter { it.key !in archived && doc(it.path).let { d -> d.isFile && d.length() == it.size && d.lastModified() == it.changed } }
        checkOwner()
        val keys = locals.mapTo(mutableSetOf()) { it.key }.apply { addAll(archived) }
        val previous = ages.all.keys
        val added = keys - previous
        val removed = previous - keys
        if (added.isNotEmpty() || removed.isNotEmpty()) {
            val now = System.currentTimeMillis()
            val edit = ages.edit()
            added.forEach { key -> edit.putLong(key, confirmed[key]?.takeIf { it in 1..now } ?: now) }
            removed.forEach { edit.remove(it) }
            check(edit.commit()) { mobileText("无法保存文件保留时间。", "Unable to save the file for the specified retention time.") }
        }
        ChatSpaceList((locals + returned).sortedBy { it.changed }, released.sortedBy { it.path }, returned.mapTo(mutableSetOf()) { it.key }, previews)
    }

    private fun save(f: ChatSpaceFile, record: JSONObject) {
        val edit = receipts.edit().putString(f.key, record.toString())
        val index = ChatPreviewFiles.index(f.path)
        if (record.has("previewFile") || record.has("oldPreview")) edit.putString(index, f.key)
        else if (receipts.getString(index, null) == f.key) edit.remove(index)
        check(edit.commit()) { mobileText("无法保存恢复记录，操作已停止。", "Unable to save the recovery record, the operation has been stopped.") }
    }
    private fun forget(f: ChatSpaceFile) {
        check(ages.edit().putLong(f.key, System.currentTimeMillis()).commit())
        receipts.getString(f.key, null)?.let(::JSONObject)?.optJSONObject("nativeThumb")?.let { ChatRecall.clearView(context, it.getString("generation")) }
        val edit = receipts.edit().remove(f.key)
        val index = ChatPreviewFiles.index(f.path)
        if (receipts.getString(index, null) == f.key) edit.remove(index)
        check(edit.commit()) { mobileText("恢复记录未更新，请重新检查。", "The recovery records have not been updated. Please check again.") }
        preview(f).delete()
        ChatRecall.refresh(context)
    }

    private fun tempUri(f: ChatSpaceFile, token: String, prefix: String = "release"): Uri {
        canonicalId(token)
        val parent = DocumentsContract.getDocumentId(uri(f.path)).substringBeforeLast('/')
        return DocumentsContract.buildDocumentUriUsingTree(tree, "$parent/.cloustra-$prefix-$token")
    }

    private fun exists(u: Uri) = DocumentFile.fromSingleUri(context, u)?.exists() == true

    // Some Android providers throw a runtime exception when asked to open a missing document ID.
    private fun childIds(parent: String): Set<String> {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val cursor = resolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID), null, null, null)
            ?: error(mobileText("无法读取原目录。", "Unable to read the original directory."))
        return cursor.use {
            check(!it.extras.getBoolean(DocumentsContract.EXTRA_LOADING) && it.extras.getString(DocumentsContract.EXTRA_ERROR) == null)
            buildSet { while (it.moveToNext()) add(it.getString(0)) }
        }
    }

    private fun recover(record: JSONObject, f: ChatSpaceFile) {
        checkOwner()
        val token = record.getString("pending")
        val tmp = tempUri(f, token)
        val staged = tempUri(f, token, "publish")
        val parent = f.path.substringBeforeLast('/', "")
        val ids = if (parent.isEmpty()) childIds(root)
            else if (ChatSpacePolicy.listed(root, parent, ::childIds)) childIds("$root/$parent") else emptySet()
        val original = uri(f.path)
        val originalExists = DocumentsContract.getDocumentId(original) in ids
        val op = record.optString("operation")
        if (op == "retire" || op == "evict") {
            if (DocumentsContract.getDocumentId(tmp) in ids) {
                // Roll back on interruption, including a read racing expiry.
                val name = f.path.substringAfterLast('/')
                val destination = if (originalExists) "云舱保留-$token-${name.takeLast(60)}" else name
                check(DocumentsContract.renameDocument(resolver, tmp, destination) != null)
            } else if (!originalExists) finishRemoval(record, op)
            if (op == "retire" && record.has("previewFile")) record.remove("layout")
            record.remove("pending"); record.remove("operation")
            save(f, record)
            return
        }
        if (op == "prefetch" && record.optString("warmStamp") != localStamp(f.path)) {
            record.remove("warmStamp"); record.remove("warmAt")
        }
        val upgrading = record.optString("operation") == "upgrade"
        val old = record.optJSONObject("oldPreview")
        if (DocumentsContract.getDocumentId(tmp) in ids) {
            val name = f.path.substringAfterLast('/')
            val marker = record.optJSONObject("previewFile")
            // Only discard a known duplicate if both sides of the interrupted swap match the receipt.
            val completed = originalExists && runCatching {
                if (upgrading) {
                    verifyBytes(tmp, previewInfo(f, checkNotNull(old))); verifyBytes(original, marker?.let { previewInfo(f, it) } ?: f)
                } else if (record.optString("operation") == "restore") {
                    verifyBytes(tmp, previewInfo(f, checkNotNull(marker))); verifyBytes(original, f)
                } else {
                    verifyBytes(tmp, f); verifyBytes(original, previewInfo(f, checkNotNull(marker)))
                }
            }.isSuccess
            if (completed) check(DocumentsContract.deleteDocument(resolver, tmp))
            else {
                val restoredName = if (originalExists) "云舱保留-$token-${name.takeLast(60)}" else name
                check(DocumentsContract.renameDocument(resolver, tmp, restoredName) != null) { mobileText("暂存文件等待恢复，请重新授权原目录。", "Please temporarily save the file and wait for restoration. Please reauthorize the original directory.") }
            }
        }
        if (DocumentsContract.getDocumentId(staged) in ids) check(DocumentsContract.deleteDocument(resolver, staged))
        if (upgrading) {
            val mounted = listOfNotNull(record.optJSONObject("previewFile"), old).firstOrNull { ownsPreview(f, it) }
            record.remove("oldPreview")
            if (mounted == null) record.remove("previewFile") else record.put("previewFile", mounted)
        }
        record.remove("pending")
        record.remove("operation")
        save(f, record)
    }

    private data class Stamp(val dev: Long, val inode: Long, val length: Long, val mtime: Long)
    private data class DiskFile(val stamp: Stamp, val signature: String, val precise: Boolean)
    private class Changed : IllegalStateException("文件内容已变化，请先重新备份。")

    private fun diskFile(fd: java.io.FileDescriptor) = Os.fstat(fd).let {
        check(OsConstants.S_ISREG(it.st_mode) && it.st_ino != 0L) { mobileText("只支持本机普通文件。", "Only ordinary files on this machine are supported.") }
        val stamp = Stamp(it.st_dev, it.st_ino, it.st_size, it.st_mtime)
        val modifiedNanos = if (Build.VERSION.SDK_INT >= 27) it.st_mtim.tv_nsec else 0L
        val changedNanos = if (Build.VERSION.SDK_INT >= 27) it.st_ctim.tv_nsec else 0L
        DiskFile(stamp, "${it.st_dev}:${it.st_ino}:${it.st_size}:${it.st_mtime}:$modifiedNanos:${it.st_ctime}:$changedNanos",
            changedNanos != 0L)
    }

    private fun currentFile(u: Uri) = resolver.openFileDescriptor(u, "r")?.use { diskFile(it.fileDescriptor) }
        ?: error(mobileText("手机文件无法读取。", "The mobile device file cannot be read."))

    private fun returnedCopy(f: ChatSpaceFile, record: JSONObject, present: Boolean): ChatSpaceFile? {
        val original = uri(f.path)
        val previous = record.optString("localStamp")
        val seen = if (!present || doc(f.path).length() != f.size || doc(f.path).isDirectory) null else try {
            val live = currentFile(original)
            if (live.stamp.length != f.size) null
            else if (live.precise && live.signature == previous) live
            else verifyBytes(original, f).takeIf { it == currentFile(original) }
        } catch (_: Changed) { null } catch (failure: Exception) {
            // QQ or WeChat may remove the file between the directory listing and the read.
            if (ChatSpacePolicy.listed(root, f.path, ::childIds)) throw failure
            null
        }
        checkOwner()
        if (seen == null) {
            if (record.has("localStamp")) {
                record.remove("localStamp")
                record.remove("returnedAt")
                save(f, record)
            }
            return null
        }
        val changed = doc(f.path).lastModified()
        val priorTime = record.optLong("returnedAt")
        val since = ChatSpacePolicy.returnedSince(previous, priorTime, seen.signature, System.currentTimeMillis())
        if (previous != seen.signature || since != priorTime) {
            check(ages.edit().putLong(f.key, since).commit()) { mobileText("无法保存文件保留时间。", "Unable to save the file for the specified retention time.") }
            record.remove("previewFile")
            record.optJSONObject("nativeThumb")?.let { ChatRecall.clearView(context, it.getString("generation")) }
            record.remove("nativeThumb")
            record.remove("warmStamp")
            save(f, record.put("localStamp", seen.signature).put("returnedAt", since))
        }
        return f.copy(changed = changed)
    }

    private fun verifyBytes(u: Uri, f: ChatSpaceFile, manifest: JSONObject? = null, guard: () -> Unit = {}): DiskFile {
        val fd = resolver.openFileDescriptor(u, "r") ?: error(mobileText("本机文件无法读取。", "The local file cannot be read."))
        return ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
            val before = diskFile(input.fd)
            if (before.stamp.length != f.size) throw Changed()
            val total = MessageDigest.getInstance("SHA-256")
            val block = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(BLOCK)
            var done = 0L
            var index = 0
            while (done < f.size) {
                checkOwner()
                guard()
                val n = minOf(BLOCK.toLong(), f.size - done).toInt()
                var got = 0
                while (got < n) {
                    val next = input.read(buf, got, n - got)
                    check(next > 0) { mobileText("手机文件读取中断。", "Mobile phone file reading interruption.") }
                    got += next
                }
                total.update(buf, 0, n)
                if (manifest != null) {
                    block.update(buf, 0, n)
                    check(block.digest().hexDigest() == manifest.getJSONArray("blocks").getString(index)) { mobileText("手机文件与主机备份不同。", "Mobile files are different from Host backups.") }
                }
                index++
                done += n
            }
            if (input.read() != -1 || total.digest().hexDigest() != f.sha || diskFile(input.fd) != before) throw Changed()
            before
        }
    }

    private fun previewInfo(f: ChatSpaceFile, marker: JSONObject) =
        f.copy(size = marker.getLong("size"), sha = marker.getString("sha"))

    private fun parentId(f: ChatSpaceFile) = DocumentsContract.getDocumentId(uri(f.path)).substringBeforeLast('/')

    private fun stage(f: ChatSpaceFile, token: String): Uri {
        val parent = DocumentsContract.buildDocumentUriUsingTree(tree, parentId(f))
        val expected = tempUri(f, token, "publish")
        val created = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", ".cloustra-publish-$token")
            ?: error(mobileText("系统无法创建暂存文件。", "The system is unable to create a temporary file."))
        if (created != expected) {
            DocumentsContract.deleteDocument(resolver, created)
            error(mobileText("暂存文件名发生冲突，请重试。", "A conflict occurred with the temporary file name. Please try again."))
        }
        return created
    }

    private fun writeStaged(target: Uri, write: (java.io.OutputStream) -> Unit) {
        val fd = resolver.openFileDescriptor(target, "rwt") ?: error(mobileText("无法写入暂存文件。", "Unable to write the temporary file."))
        ParcelFileDescriptor.AutoCloseOutputStream(fd).use { output -> write(output); output.fd.sync() }
    }

    private fun publish(staged: Uri, f: ChatSpaceFile) {
        val original = uri(f.path)
        check(DocumentsContract.getDocumentId(original) !in childIds(parentId(f))) { mobileText("聊天应用已写入同名文件，已保留该文件。", "The chat application has written to a file with the same name. The file will be retained.") }
        val heldName = DocumentsContract.getDocumentId(staged).substringAfterLast('/')
        val parent = local(f.path)?.parentFile
        val stamp = parent?.let { ChatPreviewFiles.stamp(File(it, heldName)) }
        val result = DocumentsContract.renameDocument(resolver, staged, f.path.substringAfterLast('/'))
        if (result != original) {
            // Some providers allocate a numbered name if QQ creates its own original concurrently.
            // Remove only our own verified staging inode, never the winner of the race.
            if (result != null && stamp != null && DocumentsContract.getDocumentId(result).substringBeforeLast('/') == parentId(f)) {
                val sibling = File(parent, DocumentsContract.getDocumentId(result).substringAfterLast('/'))
                if (ChatPreviewFiles.stamp(sibling) == stamp) DocumentsContract.deleteDocument(resolver, result)
            }
            error(mobileText("目标文件名已变化，请重新检查。", "The target file name has changed. Please check again."))
        }
    }

    private fun local(path: String) = ChatPreviewFiles.localFile(context, tree, path)
    private fun localStamp(path: String) = local(path)?.let(ChatPreviewFiles::stamp)

    private fun prepareThumbnail(f: ChatSpaceFile, record: JSONObject, open: () -> InputStream) {
        val small = preview(f)
        val decoded = ChatImagePreview.decode(open)
        record.put("layout", ChatImagePreview.VERSION)
        if (decoded == null) { small.delete(); return }
        try {
            if (app.isChatTree(tree) && local(f.path) != null) {
                val candidates = SyncStore(context).use { it.entries(jobId).values }
                    .map { it.getString("path") }.filter { ChatImagePreview.candidate(f.path, it) }.distinct()
                val usable = candidates.mapNotNull { path ->
                    val file = local(path) ?: return@mapNotNull null
                    val stamp = ChatPreviewFiles.stamp(file) ?: return@mapNotNull null
                    if (file.length() !in 1..4L * 1024 * 1024) return@mapNotNull null
                    ChatImagePreview.Thumb(path, file, stamp)
                }
                // QQ's cache names for the two copies may be unrelated. In large histories narrow
                // the search to thumbnails from the same download window; skip ambiguous sets.
                val shortlist = if (usable.size <= 64) usable else usable.filter {
                    kotlin.math.abs(it.file.lastModified() - f.changed) <= 120_000
                }
                if (shortlist.size <= 64) {
                    val match = ChatImagePreview.match(decoded.second, shortlist.asSequence().mapNotNull { item ->
                        runCatching { ChatImagePreview.signature(item) }.getOrNull()?.let { item to it }
                    })
                    if (match != null && match.stamp == ChatPreviewFiles.stamp(match.file)) {
                        record.put("nativeThumb", JSONObject().put("path", match.path).put("stamp", match.stamp)
                            .put("generation", UUID.randomUUID().toString()))
                        small.delete()
                        return
                    }
                }
            }
            ChatImagePreview.saveListThumbnail(decoded.first, small, f.size)
        } finally { decoded.first.recycle() }
    }

    /** Retire only bytes recorded as ours. Journal the rename and verify the displaced inode before removal. */
    private fun removeOwned(f: ChatSpaceFile, record: JSONObject, expected: ChatSpaceFile, stamp: String, op: String, guard: () -> Unit) {
        val token = UUID.randomUUID().toString()
        val tmp = tempUri(f, token)
        check(!exists(tmp))
        save(f, record.put("pending", token).put("operation", op))
        try {
            guard()
            check(stamp == localStamp(f.path))
            check(DocumentsContract.renameDocument(resolver, uri(f.path), ".cloustra-release-$token") == tmp)
            verifyBytes(tmp, expected, guard = guard)
            check(ChatPreviewFiles.stamp(File(local(f.path)!!.parentFile, ".cloustra-release-$token")) == stamp)
            guard()
            check(DocumentsContract.deleteDocument(resolver, tmp))
            finishRemoval(record, op)
            save(f, record)
        } catch (failure: Throwable) {
            if (writable()) recover(record, f)
            throw failure
        }
    }

    private fun finishRemoval(record: JSONObject, op: String) {
        if (op == "retire") record.remove("previewFile")
        record.remove("warmStamp")
        record.remove("warmAt")
        record.remove("pending")
        record.remove("operation")
    }

    fun upgradePreviews(guard: () -> Unit): Boolean = synchronized(lock) {
        val candidates = records().filter(::needsUpgrade)
        for (record in candidates.take(6)) {
            guard(); job(true)
            val f = ChatSpaceFile.read(record)
            if (record.has("pending")) recover(record, f)
            val marker = record.optJSONObject("previewFile")
            val owned = marker != null && ownsPreview(f, marker)
            val prior = preview(f)
            if (owned) {
                val source = checkNotNull(local(f.path))
                library.withFile(archiveItem(record, f)) { digest, _ -> check(digest == f.sha) }
                prepareThumbnail(f, record) { ChatPreviewFiles.localRead(source) { source.inputStream() } }
                removeOwned(f, record, previewInfo(f, marker!!), marker.getString("stamp"), "retire") { guard(); job(true); check(writable()) }
            } else {
                if (prior.isFile) prepareThumbnail(f, record, prior::inputStream)
                // Keep the old backup exclusion when a mount no longer offers an inode. It may
                // still hold our former placeholder even though we cannot safely identify it.
                if (local(f.path) != null || !ChatSpacePolicy.listed(root, f.path, ::childIds)) record.remove("previewFile")
                save(f, record.put("layout", ChatImagePreview.VERSION))
            }
        }
        ChatRecall.refresh(context)
        candidates.size > 6
    }

    fun release(f: ChatSpaceFile, guard: () -> Unit = {}) = synchronized(lock) {
        guard()
        val j = job(true)
        check(writable()) { mobileText("请选择原目录并授权后重试。", "Please select the original directory and authorize it before retrying.") }
        val original = uri(f.path)
        val previous = receipts.getString(f.key, null)?.let(::JSONObject)
        check(doc(f.path).lastModified() == f.changed) { mobileText("手机文件已变化，请刷新。", "The mobile phone files have changed. Please refresh the page.") }
        val binding = canonicalId(j.getString("binding"))
        val api = session.api
        val state = api.json(api.path(binding, "state"))
        check(state.getString("mode") == "backup" && !state.optBoolean("paused") && state.getString("rootId") == j.getString("rootId")) {
            "主机备份来源已变化。"
        }
        val before: DiskFile
        val archive: LibraryItem
        if (previous == null) {
            val key = original.toString()
            val entry = SyncStore(context).use { it.entries(jobId)[key] }
            check(entry != null && localRecord(key, entry) == f) { mobileText("备份清单已变化，请刷新。", "The backup list has changed. Please refresh the page.") }
            val manifest = api.json(api.path(binding, "files/${f.sourceId}/manifest?revision=${f.revision}"))
            check(manifest.getLong("size") == f.size && manifest.getString("sha256") == f.sha &&
                manifest.getInt("blockBytes") == BLOCK && manifest.getJSONArray("blocks").length() == ((f.size + BLOCK - 1) / BLOCK).toInt()) {
                "主机备份版本已变化，请先重新检查。"
            }
            before = verifyBytes(original, f, manifest, guard)
            val source = LibraryItem(f.sourceId, f.path.substringAfterLast('/'), false, f.size, f.revision)
            archive = library.preserveFile(app, source, f.sha)
        } else {
            check(!previous.has("pending") && previous.has("localStamp") && ChatSpaceFile.read(previous).copy(changed = f.changed) == f) {
                "文件状态已变化，请刷新。"
            }
            before = verifyBytes(original, f, guard = guard)
            check(before.signature == previous.getString("localStamp")) { mobileText("手机文件已变化，请刷新。", "The mobile phone files have changed. Please refresh the page.") }
            archive = archiveItem(previous, f)
        }
        // The host hashes the revision-pinned download snapshot before issuing its manifest.
        library.withFile(archive) { digest, _ -> check(digest == f.sha) { mobileText("独立归档内容不一致。", "The independent archive content is inconsistent.") } }
        val token = UUID.randomUUID().toString()
        val tmp = tempUri(f, token)
        check(!exists(tmp))
        val record = f.toJson().put("archive", archive.id).put("archiveRevision", archive.revision).put("pending", token)
        job(true)
        guard()
        try {
            prepareThumbnail(f, record) { resolver.openInputStream(original) ?: error(mobileText("无法读取图片。", "Unable to read the image.")) }
            save(f, record)
            guard()
            check(writable() && DocumentsContract.renameDocument(resolver, original, ".cloustra-release-$token") == tmp) { mobileText("系统未能保留待释放文件。", "The system was unable to retain the files that need to be released.") }
            val renamed = verifyBytes(tmp, f, guard = guard)
            check(renamed.stamp == before.stamp) { mobileText("文件在释放期间被替换，已停止。", "The file replacement during the release period has been stopped.") }
            job(true)
            guard()
            check(writable() && currentFile(tmp) == renamed && DocumentsContract.deleteDocument(resolver, tmp)) { mobileText("系统未能释放此文件。", "The system is unable to release this file.") }
            record.remove("pending")
            save(f, record.put("previewChecked", true))
            ChatRecall.refresh(context)
            Unit
        } catch (t: Throwable) {
            val pending = receipts.getString(f.key, null)?.let(::JSONObject)
            if (writable() && pending?.has("pending") == true) recover(pending, f)
            throw t
        }
    }

    private fun archiveItem(record: JSONObject, f: ChatSpaceFile) =
        LibraryItem(canonicalId(record.getString("archive")), f.path.substringAfterLast('/'), false, f.size, record.getInt("archiveRevision"))

    private fun ownsPreview(f: ChatSpaceFile, marker: JSONObject) =
        ChatPreviewFiles.localFile(context, tree, f.path)?.let(ChatPreviewFiles::stamp) == marker.getString("stamp")

    /** Keep the preview readable during the download. Publish only a verified complete original. */
    private fun restorePreview(f: ChatSpaceFile, record: JSONObject, marker: JSONObject, guard: () -> Unit): RestoreCounts {
        val token = UUID.randomUUID().toString()
        val old = tempUri(f, token)
        check(!exists(old))
        save(f, record.put("pending", token).put("operation", "restore"))
        try {
            val staged = stage(f, token)
            library.withFile(archiveItem(record, f)) { digest, download ->
                check(digest == f.sha) { mobileText("归档内容已变化。", "The archived content has changed.") }
                writeStaged(staged, download)
            }
            verifyBytes(staged, f, guard = guard)
            guard()
            check(writable() && ownsPreview(f, marker)) { mobileText("聊天应用已更换图片，已保留本机文件。", "The chat application has changed its icon, and local files have been retained.") }
            check(DocumentsContract.renameDocument(resolver, uri(f.path), ".cloustra-release-$token") == old)
            verifyBytes(old, previewInfo(f, marker), guard = guard)
            guard()
            publish(staged, f)
            check(DocumentsContract.deleteDocument(resolver, old))
            forget(f)
            return RestoreCounts(copied = 1)
        } catch (failure: Throwable) {
            if (writable() && receipts.contains(f.key)) recover(record, f)
            throw failure
        }
    }

    private fun records() = receipts.all.filterKeys { !it.startsWith(ChatPreviewFiles.PREFIX) }.values.map { JSONObject(it as String) }

    fun recall(key: String, generation: String, guard: () -> Unit) = synchronized(lock) {
        fun allowed() { guard(); check(writable() && ChatRecall.networkAllowed(context, job(true))) }
        allowed()
        val record = receipts.getString(key, null)?.let(::JSONObject) ?: return@synchronized
        val f = ChatSpaceFile.read(record)
        if (record.has("pending")) recover(record, f)
        val thumb = record.optJSONObject("nativeThumb") ?: return@synchronized
        if (f.key != key || thumb.getString("generation") != generation || record.has("localStamp") ||
            thumb.getString("stamp") != localStamp(thumb.getString("path"))) return@synchronized
        if (ChatSpacePolicy.listed(root, f.path, ::childIds)) return@synchronized
        val warm = records().filter { it.has("warmStamp") }
        if (warm.size >= MAX_WARM_FILES || warm.sumOf { it.getLong("size") } + f.size > MAX_WARM_BYTES) return@synchronized
        if (local(f.path)?.parentFile?.isDirectory != true) return@synchronized
        val token = UUID.randomUUID().toString()
        save(f, record.put("pending", token).put("operation", "prefetch"))
        try {
            val staged = stage(f, token)
            library.withFile(archiveItem(record, f)) { digest, download ->
                check(digest == f.sha)
                writeStaged(staged, download)
                verifyBytes(staged, f, guard = ::allowed)
                allowed()
                val destination = checkNotNull(local(f.path))
                val stamp = checkNotNull(ChatPreviewFiles.stamp(File(destination.parentFile, ".cloustra-publish-$token")))
                record.put("warmStamp", stamp).put("warmAt", System.currentTimeMillis())
                save(f, record)
                // The gallery can read the verified bytes before the transfer's network cleanup.
                ChatRecall.expire(context, jobId, key, generation)
                check(ChatRecall.arm(context, ChatRecall.Target(jobId, key, destination, generation, stamp, original = true)))
                publish(staged, f)
                record.remove("pending"); record.remove("operation")
                save(f, record)
                android.util.Log.i("ChatRecall", "Published verified archive after native thumbnail read")
            }
        } catch (failure: Throwable) {
            if (writable() && record.has("pending")) recover(record, f)
            if (!ChatSpacePolicy.listed(root, f.path, ::childIds)) throw failure
        } finally { ChatRecall.refresh(context) }
    }

    fun finishWarm(key: String, generation: String, guard: () -> Unit) = synchronized(lock) {
        val record = receipts.getString(key, null)?.let(::JSONObject) ?: return@synchronized
        val f = ChatSpaceFile.read(record)
        if (record.has("pending")) recover(record, f)
        val thumb = record.optJSONObject("nativeThumb") ?: return@synchronized
        val stamp = record.optString("warmStamp")
        if (thumb.getString("generation") != generation || stamp.isEmpty()) return@synchronized
        fun allowed() { guard(); job(true); check(writable()) }
        allowed()
        if (stamp == localStamp(f.path)) {
            if (ChatRecall.wasViewed(context, generation)) { forget(f); return@synchronized }
            if (System.currentTimeMillis() - record.optLong("warmAt") < WARM_MILLIS) {
                ChatRecall.expire(context, jobId, key, generation)
                return@synchronized
            }
            library.withFile(archiveItem(record, f)) { digest, _ -> check(digest == f.sha) }
            removeOwned(f, record, f, stamp, "evict") {
                allowed(); check(!ChatRecall.wasViewed(context, generation))
            }
        } else {
            // A chat app replaced or removed the file. Never reclaim bytes at a different inode.
            record.remove("warmStamp"); record.remove("warmAt")
        }
        ChatRecall.clearView(context, generation)
        thumb.put("generation", UUID.randomUUID().toString())
        save(f, record)
        ChatRecall.refresh(context)
    }

    fun restore(f: ChatSpaceFile): RestoreCounts = synchronized(lock) {
        job()
        check(writable()) { mobileText("请授权原目录后取回。", "Please authorize the original directory before retrieving it.") }
        val record = receipts.getString(f.key, null)?.let(::JSONObject) ?: error(mobileText("恢复记录已经变化。", "The recovery records have changed."))
        check(!record.has("pending") && !record.has("localStamp") && ChatSpaceFile.read(record) == f) { mobileText("文件状态已变化，请刷新。", "The file status has changed. Please refresh the page.") }
        record.optJSONObject("previewFile")?.let { marker ->
            if (ownsPreview(f, marker)) return@synchronized restorePreview(f, record, marker) { job(); check(writable()) }
        }
        val archive = archiveItem(record, f)
        val folder = DocumentFile.fromTreeUri(context, tree) ?: error(mobileText("请重新选择原目录。", "Please select the original directory again."))
        val result = AppFileRestore(context, library, ::checkOwner) {}.restoreOne(archive, f.path, folder, f.sha)
        forget(f)
        result
    }

    fun enableAuto() {
        val current = job(true)
        check(writable()) { mobileText("请先授权该备份目录的读写权限。", "Please grant read and write permissions for the backup directory.") }
        ChatSpaceWorker.enable(context, current)
    }

    companion object {
        const val WARM_MILLIS = 2 * 60_000L
        const val MAX_WARM_FILES = 4
        const val MAX_WARM_BYTES = 16L * 1024 * 1024
        fun needsUpgrade(r: JSONObject) = !r.has("localStamp") && r.optInt("layout") < ChatImagePreview.VERSION
        internal val lock = Any()
        val operations = java.util.concurrent.Executors.newSingleThreadExecutor()
    }
}
