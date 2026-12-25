package com.cloustra.workspace

import org.junit.Assert.*
import org.junit.Test

class PhotoSaverConsentTest {
    private val selected = ReleasePhoto("catalog-entry", "content://media/external_primary/images/media/42", "/previews/first-archive.jpg", 1000L)

    @Test fun activityRecreationDoesNotAuthorizeAReplacementWhileSystemDialogWasOpen() {
        val grant = PhotoReleaseConsent.capture("alice-host1", listOf(selected))
        val recovered = PhotoReleaseConsent.read(grant.job, grant.stamps.keys.toList(), grant.stamps.values.toList())!!
        assertTrue(recovered.allows("alice-host1", selected))
        assertFalse(recovered.allows("alice-host2", selected))
        assertFalse(recovered.allows("alice-host1", selected.copy(key = "new-catalog-entry")))
        assertFalse(recovered.allows("alice-host1", selected.copy(uri = selected.uri.replace("42", "43"))))
        // Same media URI, same catalog entry and same byte length, but a new archive.
        assertFalse(recovered.allows("alice-host1", selected.copy(preview = "/previews/replacement.jpg")))
        assertFalse(recovered.allows("alice-host1", selected.copy(size = selected.size + 1)))
    }

    @Test fun partialOrAmbiguousStateDoesNotAuthorizeAnything() {
        assertNull(PhotoReleaseConsent.read("j", listOf("a","b"), listOf("v")))
        assertNull(PhotoReleaseConsent.read("j", listOf("a","a"), listOf("v","w")))
        assertNull(PhotoReleaseConsent.read("j", emptyList(), emptyList()))
    }
}
