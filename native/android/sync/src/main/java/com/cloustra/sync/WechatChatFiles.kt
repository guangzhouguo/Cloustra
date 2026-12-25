package com.cloustra.sync

import android.net.Uri
import android.provider.DocumentsContract

object WechatChatFiles {
    const val ROOT = "Android/data/com.tencent.mm/MicroMsg"
    private val account = Regex("[a-fA-F0-9]{32}")
    private val mediaDirs = setOf("image", "image2", "voice", "voice2", "video", "attachment")

    fun isTree(uri: Uri): Boolean =
        uri.authority == "com.android.externalstorage.documents" && DocumentsContract.isTreeUri(uri) &&
            DocumentsContract.getTreeDocumentId(uri).substringAfter(':', "") == ROOT

    fun includes(path: String, directory: Boolean): Boolean {
        val parts = path.split('/')
        if (parts.any { it.isBlank() || it.startsWith('.') }) return false
        if (parts.first() in setOf("Download", "WeiXin")) return parts.size > 1 || directory
        if (!account.matches(parts.first())) return false
        if (parts.size == 1) return directory
        return parts[1] in mediaDirs && (parts.size > 2 || directory) &&
            parts.drop(2).none { it.equals("temp", true) || it.equals("tmp", true) }
    }
}
