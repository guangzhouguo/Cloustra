package com.cloustra.workspace

import org.junit.Assert.*
import org.junit.Test

class WorkspaceTargetTest {
    private val origin = "https://accounts.example/"
    private val id = "12345678-1234-4234-a234-123456789abc"
    private val other = "a2345678-1234-4234-a234-123456789abc"
    private val home = origin + "computers/$id/"

    @Test fun portalDeviceLinksSelectTheCanonicalComputer() {
        assertEquals(home, WorkspaceTarget.stableHome(origin, home + "?app=codex#workspace"))
        assertTrue(WorkspaceTarget.matchesHost(true, home, id, home, false))
        val secondHome = origin + "computers/$other/"
        assertEquals(secondHome, WorkspaceTarget.stableHome(origin, secondHome))
        assertFalse(WorkspaceTarget.matchesHost(true, home, other, secondHome, false))
        assertFalse(WorkspaceTarget.matchesHost(true, home, other, home, false))
    }

    @Test fun stableNativeControlsRequireTheSharedHostRoot() {
        for (page in listOf(origin, origin + "account/", home + "spaces/",
            home.replace("https://", "http://"), home.replace("accounts.example", "accounts.example:19438"),
            home.replace("accounts.example", "other.example"), home.replace("https://", "https://user@"),
            home.replace("computers/", "computers/%2e%2e/"), home.replace(id, "invalid"))) {
            assertNull(page, WorkspaceTarget.stableHome(origin, page))
        }
        assertFalse(WorkspaceTarget.matchesHost(true, home, id, home + "?token=x", false))
        assertFalse(WorkspaceTarget.matchesHost(true, home, id, home, true))
    }

    @Test fun developerBuildsStillRequireTheirConfiguredPreview() {
        val dev = "https://accounts.example:19438/"
        assertTrue(WorkspaceTarget.matchesHost(false, dev, id, dev, true))
        assertFalse(WorkspaceTarget.matchesHost(false, dev, id, home, true))
        assertFalse(WorkspaceTarget.matchesHost(false, dev, id, dev, false))
    }
}
