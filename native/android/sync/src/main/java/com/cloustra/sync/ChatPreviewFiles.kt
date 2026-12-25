package com.cloustra.sync

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream

/** Only previews created by this installation carry a release receipt. Never open one to classify it. */
class ChatPreviewFiles(context: Context, jobId: String) {
    val receipts = context.getSharedPreferences("chat-space-" + java.util.UUID.fromString(jobId), Context.MODE_PRIVATE)
    fun markers(path: String): List<JSONObject> {
        val key = receipts.getString(index(path), null) ?: return emptyList()
        val record = receipts.getString(key, null)?.let(::JSONObject) ?: return emptyList()
        if (record.getString("path") != path) return emptyList()
        return listOfNotNull(record.optJSONObject("previewFile"), record.optJSONObject("oldPreview"))
    }
    fun matchesBytes(path: String, size: Long, sha: String): Boolean =
        markers(path).any { it.getLong("size") == size && it.getString("sha") == sha }

    companion object {
        const val PREFIX = "@preview/"
        fun index(path: String) = PREFIX + path

        // FileObserver cannot identify the reader. Ignore reads performed by our own matcher and backup.
        private data class Read(var count: Int = 0, var until: Long = 0)
        private val reads = HashMap<String, Read>()
        fun reading(file: File): Boolean = synchronized(reads) {
            val entry = reads[file.path] ?: return@synchronized false
            entry.count > 0 || entry.until >= SystemClock.elapsedRealtime()
        }
        fun localRead(file: File, open: () -> InputStream): InputStream {
            val entry = synchronized(reads) {
                val now = SystemClock.elapsedRealtime()
                if (reads.size >= 128) reads.entries.removeAll { it.value.count == 0 && it.value.until < now }
                reads.getOrPut(file.path) { Read() }.also { it.count++ }
            }
            fun finished() = synchronized(reads) { entry.count--; entry.until = SystemClock.elapsedRealtime() + 350 }
            val stream = try { open() } catch (failure: Throwable) { finished(); throw failure }
            return object : FilterInputStream(stream) {
                private var closed = false
                override fun close() {
                    if (closed) return
                    closed = true
                    try { super.close() } finally { finished() }
                }
            }
        }

        // A SAF grant alone does not imply that FileObserver can see the corresponding mount.
        fun localFile(context: Context, tree: Uri, relative: String): File? {
            if (tree.authority != "com.android.externalstorage.documents") return null
            val id = DocumentsContract.getTreeDocumentId(tree)
            val volume = id.substringBefore(':')
            val root = id.substringAfter(':', "")
            if (root.isBlank()) return null
            val base = if (volume.equals("primary", true)) Environment.getExternalStorageDirectory()
                else if (Build.VERSION.SDK_INT >= 30) context.getSystemService(StorageManager::class.java)
                    .storageVolumes.firstOrNull { it.uuid.equals(volume, true) }?.directory else null
            base ?: return null
            return runCatching {
                val path = File(File(base.canonicalFile, SyncApi.safePath(root)), SyncApi.safePath(relative))
                path.takeIf { it == it.canonicalFile && it.parentFile?.canRead() == true }
            }.getOrNull()
        }

        // mtime, size and inode survive a same-directory rename. Looking them up emits no OPEN.
        fun stamp(file: File): String? = runCatching {
            Os.lstat(file.path).takeIf { OsConstants.S_ISREG(it.st_mode) && it.st_ino != 0L }?.let {
                val ns = if (Build.VERSION.SDK_INT >= 27) it.st_mtim.tv_nsec else 0
                "${it.st_dev}:${it.st_ino}:${it.st_size}:${it.st_mtime}:$ns"
            }
        }.getOrNull()
    }
}
