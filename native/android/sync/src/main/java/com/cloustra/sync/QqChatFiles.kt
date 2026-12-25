package com.cloustra.sync

import android.net.Uri
import android.provider.DocumentsContract

/** The common ancestor of QQ's received files on devices whose picker can grant this tree. */
object QqChatFiles {
    const val ROOT = "Android/data/com.tencent.mobileqq/Tencent"

    fun isTree(uri: Uri): Boolean =
        uri.authority == "com.android.externalstorage.documents" && DocumentsContract.isTreeUri(uri) &&
            DocumentsContract.getTreeDocumentId(uri).substringAfter(':', "") == ROOT

    private val temporary = setOf("temp", "tmp", "oritemp")
    private val account = Regex("[0-9]+")

    /** Include an ancestor only as a directory, so the scanner can prune unrelated QQ data before descent. */
    private fun media(parts: List<String>, directory: Boolean, vararg root: String): Boolean {
        val common = minOf(parts.size, root.size)
        if ((0 until common).any { parts[it] != root[it] }) return false
        if (parts.size <= root.size) return directory
        return parts.drop(root.size).none { it.lowercase() in temporary }
    }

    fun includes(path: String, directory: Boolean): Boolean {
        val parts = path.split('/')
        if (parts.any { it.isBlank() || it.startsWith('.') }) return false
        val rest = parts.drop(1)
        if (rest.isEmpty()) return directory && parts.first() in setOf("MobileQQ", "QQfile_recv")
        return when (parts.first()) {
            "MobileQQ" -> media(rest, directory, "chatpic") || media(rest, directory, "shortvideo") ||
                (account.matches(rest.first()) && media(rest, directory, rest.first(), "ptt"))
            "QQfile_recv" -> when {
                rest.first() == "nt_data" -> {
                    if (rest.size == 1) directory
                    else rest[1].startsWith("nt_qq_") && (
                        media(rest, directory, "nt_data", rest[1], "File") ||
                        media(rest, directory, "nt_data", rest[1], "guildFileTransfer", "download")
                    )
                }
                rest.first().startsWith("nt_qq_") -> media(rest, directory, rest.first(), "File")
                else -> true // Regular received attachments may have any filename, extension or subfolder.
            }
            else -> false
        }
    }
}
