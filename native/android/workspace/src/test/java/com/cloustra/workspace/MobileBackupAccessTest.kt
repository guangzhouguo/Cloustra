package com.cloustra.workspace

import android.Manifest
import org.junit.Assert.*
import org.junit.Test

class MobileBackupAccessTest {
    @Test fun openingTheHubDoesNotRevokeExistingPhotoOrLimitedMediaAccess() {
        assertTrue(MobileBackupAccess.permits("photos", 33, setOf(Manifest.permission.READ_MEDIA_IMAGES)))
        assertTrue(MobileBackupAccess.permits("photos", 32, setOf(Manifest.permission.READ_EXTERNAL_STORAGE)))
        val selected = setOf(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        assertTrue(MobileBackupAccess.permits("photos", 34, selected))
        assertTrue(MobileBackupAccess.permits("videos", 34, selected))
        assertFalse(MobileBackupAccess.permits("photos", 33, selected))
        assertFalse(MobileBackupAccess.permits("photos", 34, emptySet()))
        assertFalse(MobileBackupAccess.permits("photos", 33, setOf(Manifest.permission.READ_MEDIA_VIDEO)))
    }

    @Test fun mediaAccessCannotAuthorizePersonalRecordsOrUnselectedDirectories() {
        val media = setOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        for (source in listOf("audio", "contacts", "calendar", "folder"))
            assertFalse(source, MobileBackupAccess.permits(source, 34, media))
        assertFalse(MobileBackupAccess.permits("calendar", 34, setOf(Manifest.permission.READ_CONTACTS)))
        assertTrue(MobileBackupAccess.permits("folder", 34, emptySet(), folderRead = true))
        assertFalse(MobileBackupAccess.permits("unknown", 34, media, folderRead = true))
    }
}
