package com.cloustra.workspace

import android.Manifest

/** Keep media's limited-selection grant separate from contacts, calendars and folder grants. */
internal object MobileBackupAccess {
    fun permissions(source: String, sdk: Int): List<String> = when (source) {
        "contacts" -> listOf(Manifest.permission.READ_CONTACTS)
        "calendar" -> listOf(Manifest.permission.READ_CALENDAR)
        "audio" -> listOf(if (sdk >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE)
        "photos", "videos" -> if (sdk < 33) listOf(Manifest.permission.READ_EXTERNAL_STORAGE) else buildList {
            add(if (source == "photos") Manifest.permission.READ_MEDIA_IMAGES else Manifest.permission.READ_MEDIA_VIDEO)
            if (sdk >= 34) add(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        }
        else -> emptyList()
    }

    fun permits(source: String, sdk: Int, grants: Set<String>, folderRead: Boolean = false): Boolean {
        if (source == "folder") return folderRead
        val requested = permissions(source, sdk)
        return requested.isNotEmpty() && requested.any(grants::contains)
    }
}
