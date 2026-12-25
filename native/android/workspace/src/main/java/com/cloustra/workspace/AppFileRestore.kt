package com.cloustra.workspace

import android.content.Context
import androidx.documentfile.provider.DocumentFile
import com.cloustra.sync.SyncApi
import java.security.MessageDigest
import java.util.UUID

internal data class RestoreCounts(var copied: Int = 0, var same: Int = 0, var conflicts: Int = 0) {
    fun description() = "已恢复 ${copied} 个文件，相同文件 ${same} 个，同名保留两份 ${conflicts} 个"
}

/** A chosen source is always looked up on the host again, including when retrying on a fresh phone. */
internal class AppFileRestore(private val context: Context, private val library: AppMigrationLibrary,
                              private val checkActive: () -> Unit, private val progress: (RestoreCounts) -> Unit) {
    private val counts = RestoreCounts()
    private val seenFolders = mutableSetOf<String>()

    fun run(sourceId: String?, root: DocumentFile): RestoreCounts {
        check(root.isDirectory && root.canRead() && root.canWrite()) { mobileText("所选恢复目录已不可用，请重新授权。", "The selected recovery directory is no longer available. Please reauthorize.") }
        var sources = 0
        for (app in MigrationApp.entries) {
            for (source in library.sources(app)) {
                if (sourceId != null && source.id != sourceId) continue
                checkActive()
                val target = if (sourceId == null) directory(directory(root, app.label), source.name) else root
                restoreDirectory(source.id, target, 0)
                sources++
            }
        }
        check(sources > 0) { mobileText("当前帐号和主机中找不到所选旧手机备份。", "The selected old phone backup cannot be found in the current account or host.") }
        return counts
    }

    private fun directory(parent: DocumentFile, name: String): DocumentFile {
        SyncApi.safePath(name)
        require('/' !in name)
        val child = parent.findFile(name) ?: parent.createDirectory(name) ?: error(mobileText("系统无法创建恢复目录。", "The system is unable to create a recovery directory."))
        check(child.isDirectory && child.name == name) { mobileText("恢复目录遇到同名文件，请选择其他位置。", "When trying to restore the directory, files with the same name are encountered. Please select another location.") }
        return child
    }

    private fun restoreDirectory(id: String, target: DocumentFile, depth: Int) {
        check(depth <= 32 && seenFolders.add(id)) { mobileText("备份目录层级或结构异常。", "The backup directory level or structure is abnormal.") }
        for (entry in library.children(id)) {
            checkActive()
            SyncApi.safePath(entry.name)
            require('/' !in entry.name)
            if (entry.directory) restoreDirectory(entry.id, directory(target, entry.name), depth + 1)
            else {
                writeFile(entry, target, entry.name)
                progress(counts)
            }
        }
    }

    fun restoreOne(entry: LibraryItem, relativePath: String, root: DocumentFile, sha: String): RestoreCounts {
        val parts = SyncApi.safePath(relativePath).split('/')
        var parent = root
        for (part in parts.dropLast(1)) parent = directory(parent, part)
        writeFile(entry, parent, parts.last(), sha)
        return counts
    }

    private fun writeFile(entry: LibraryItem, target: DocumentFile, requestedName: String, expectedSha: String? = null) {
        library.withFile(entry) { hash, download ->
            check(expectedSha == null || hash == expectedSha) { mobileText("归档内容已经变化，无法取回这份原件。", "The archived content has changed, and it is no longer possible to retrieve the original document.") }
            val original = target.findFile(requestedName)
            if (original != null && matches(original, entry.size, hash)) {
                counts.same++
                return@withFile
            }
            var name = requestedName
            if (original != null) {
                val dot = name.lastIndexOf('.').takeIf { it > 0 && name.length - it <= 32 } ?: name.length
                val stem = name.take(dot)
                val extension = name.substring(dot)
                var suffix = 0
                while (true) {
                    val index = if (suffix == 0) "" else "-$suffix"
                    name = "${stem.take(144)} (云舱恢复 ${hash.take(8)}$index)$extension"
                    val other = target.findFile(name) ?: break
                    if (matches(other, entry.size, hash)) {
                        counts.same++
                        return@withFile
                    }
                    check(++suffix <= 1000) { mobileText("同名文件过多，请选择其他恢复目录。", "There are too many files with the same name. Please choose another recovery directory.") }
                }
            }
            checkActive()
            val temp = target.createFile("application/octet-stream", ".cloustra-restore-${UUID.randomUUID()}")
                ?: error(mobileText("系统未允许在此目录写入文件。", "The system does not allow writing files in this directory."))
            var published = false
            try {
                val output = context.contentResolver.openOutputStream(temp.uri, "wt") ?: error(mobileText("无法写入恢复文件。", "Unable to write the recovery file."))
                output.use(download)
                check(matches(temp, entry.size, hash)) { mobileText("写入手机后的完整性校验失败。", "Failed to perform integrity verification after writing to the mobile phone.") }
                checkActive()
                check(target.findFile(name) == null && temp.renameTo(name)) { mobileText("目录在恢复期间有变化，或文件提供方不支持改名，请重试。", "The directory may have changed during the recovery process, or the file provider does not support renaming. Please try again.") }
                published = true
                check(temp.name == name) { mobileText("系统调整了恢复文件名，请在所选目录核对。", "The system has adjusted the file names for restoration. Please check the selected directory.") }
                counts.copied++
                if (original != null) counts.conflicts++
            } finally {
                if (!published) temp.delete()
            }
        }
    }

    private fun matches(file: DocumentFile, size: Long, expected: String): Boolean {
        if (!file.isFile || file.length() != size) return false
        val digest = MessageDigest.getInstance("SHA-256")
        var read = 0L
        val input = context.contentResolver.openInputStream(file.uri) ?: error(mobileText("无法校验所选目录中的文件。", "Unable to verify the files in the selected directory."))
        input.use {
            val buffer = ByteArray(65536)
            while (true) {
                checkActive()
                val count = it.read(buffer)
                if (count < 0) break
                read += count
                if (read > size) return false
                digest.update(buffer, 0, count)
            }
        }
        return read == size && digest.digest().hexDigest() == expected
    }
}
