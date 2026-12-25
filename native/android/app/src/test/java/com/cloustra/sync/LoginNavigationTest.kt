package com.cloustra.sync

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginNavigationTest {
    private val preview = URI("https://example.test:19438/")
    private val portal = preview.resolve("/account/")

    @Test fun expiredPreviewOpensPortalOnTheSamePortAndKeepsHostApiBase() {
        assertEquals(portal, preview.accountPortalOnFailure(preview, true, 401))
        assertEquals("/api/files/sync/session", preview.resolve("api/files/sync/session").path)
        val device = URI("https://example.test/computers/test-device/")
        assertEquals(URI("https://example.test/account/"), device.accountPortalOnFailure(device, true, 401))
    }

    @Test fun successfulEntriesAssetsAndPortalErrorsDoNotTriggerLogin() {
        assertNull(preview.accountPortalOnFailure(preview, true, 200))
        assertNull(preview.accountPortalOnFailure(preview, true, 403))
        assertNull(preview.accountPortalOnFailure(preview, false, 401))
        assertNull(preview.accountPortalOnFailure(preview.resolve("/api/files"), true, 401))
        assertNull(portal.accountPortalOnFailure(portal, true, 401))
    }

    @Test fun rejectsOtherOriginsAndCredentialBearingUrls() {
        for (url in listOf("http://example.test:19438/", "https://example.test/", "https://other.test:19438/", "https://name@example.test:19438/")) {
            assertFalse(preview.allowsLoginNavigation(URI(url)))
            assertNull(preview.accountPortalOnFailure(URI(url), true, 401))
        }
    }

    @Test fun backupEntryRequiresAnExplicitMainFrameTapOnTheSignedInOrigin() {
        val entry = preview.resolve("/_cloustra/android/data-backup")
        assertTrue(preview.isBackupEntry(entry, true, true))
        assertFalse(preview.isBackupEntry(entry, false, true))
        assertFalse(preview.isBackupEntry(entry, true, false))
        assertFalse(preview.isBackupEntry(URI("https://other.test/_cloustra/android/data-backup"), true, true))
        assertFalse(preview.isBackupEntry(URI("$entry?source=contacts"), true, true))
        assertFalse(preview.isBackupEntry(preview.resolve("/account/"), true, true))
    }
}
