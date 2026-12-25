package com.cloustra.workspace

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WorkspaceHostDirectoryTest {
    private val origin = URI("https://cloud.example/")
    private val home = URI("https://cloud.example:9001/")
    private val a = "00000000-0000-4000-8000-000000000001"
    private val b = "00000000-0000-4000-8000-000000000002"
    private val c = "00000000-0000-4000-8000-000000000003"
    private val primary = WorkspaceHost(a, home, "Linux", true)
    private val canonical = WorkspaceHost(b, origin.resolve("computers/$b/"), "Windows", true)
    private val alternate = WorkspaceHost(b, URI("https://cloud.example:9002/"), "Windows", true)
    private val directory = WorkspaceHostDirectory("owner", origin,
        listOf(primary.copy(root = origin.resolve("computers/$a/")), primary, canonical, alternate))

    private fun portal() = JSONObject().apply {
        put("account", JSONObject().put("id", c).put("activation", "active"))
        put("hosts", JSONArray().put(JSONObject().put("id", a).put("name", "Mini")
            .put("url", origin.resolve("computers/$a/").toString()).put("developmentUrl", home.toString())))
    }

    @Test fun portalBuildOnlyOffersCanonicalHostsAndDoesNotNeedAPreselectedComputer() {
        val list = WorkspaceHostDirectory.read(origin, portal(), accountEntry = true)
        assertEquals(a, list.entry(origin.resolve("computers/$a/?app=codex"))?.id)
        assertNull(list.entry(home))
        assertNull(list.entry(origin.resolve("computers/$b/")))
        assertNull(list.entry(origin.resolve("computers/$a/?token=x")))
        assertEquals(1, list.computers(origin).size)
    }

    @Test fun rejectsChangedOriginOrIdentityAndDoesNotMixReleaseAndDevelopmentPorts() {
        val inactive = portal().apply { getJSONObject("account").put("activation", "pending") }
        val wrongHost = portal().apply { getJSONArray("hosts").getJSONObject(0).put("url", canonical.root.toString()) }
        val foreign = portal().apply { getJSONArray("hosts").getJSONObject(0).put("url", "https://other.example/computers/$a/") }
        val dev = portal().put("development", true).put("hostId", a).put("accountOrigin", "https://cloud.example")
        for (invalid in listOf(inactive, wrongHost, foreign, dev, portal().put("hostId", b))) {
            assertThrows(IllegalArgumentException::class.java) { WorkspaceHostDirectory.read(origin, invalid, accountEntry = true) }
        }
        assertEquals(a, WorkspaceHostDirectory.read(home, dev).entry(home)?.id)
    }

    @Test fun listsComputersOnceAndReturnsToTheOriginalPersonalEntry() {
        assertEquals(listOf(primary, canonical), directory.computers(home))
    }

    @Test fun onlyLoadsTheSignedInterfaceInsideTheSelectedComputersStaticDirectory() {
        for (host in listOf(primary, canonical, alternate)) {
            val page = MobileWorkspacePath.entry(host.root)
            assertTrue(MobileWorkspacePath.isEntry(host.root, page))
            assertEquals("assets/app.js", MobileWorkspacePath.relative(host.root, page.resolve("assets/app.js")))
            for (path in listOf("api/account/session", "api/workspace/directory", "events", "/account/"))
                assertNull(MobileWorkspacePath.relative(host.root, host.root.resolve(path)))
        }
        assertNull(MobileWorkspacePath.relative(primary.root, MobileWorkspacePath.entry(canonical.root)))
        assertNull(MobileWorkspacePath.relative(canonical.root, MobileWorkspacePath.entry(origin.resolve("computers/$c/"))))
    }

    @Test fun selectsAnAccountComputerAcrossPortsAndCanReturnToDevelopment() {
        for (device in listOf(canonical, alternate, primary)) {
            val destination = URI(device.root.toString() + "?app=codex")
            assertTrue(WorkspaceHostDirectory.candidate(home, destination))
            assertEquals(device, directory.entry(destination))
        }
        val phone = canonical.root.resolve("api/phone-devices/$c/conversation")
        assertTrue(WorkspaceHostDirectory.candidate(home, phone))
        assertEquals(canonical, directory.entry(phone))
    }

    @Test fun navigationStaysWithTheSelectedComputerAndRestoresItsRoot() {
        val detail = canonical.root.resolve("office.html?town=1")
        assertEquals(canonical, directory.hostAt(detail))
        assertNull(directory.entry(detail))
        assertEquals(canonical, directory.entry(canonical.root))
        assertFalse(canonical.contains(origin.resolve("computers/$a/")))
        assertFalse(canonical.contains(alternate.root))
        assertNull(directory.entry(origin.resolve("computers/$c/")))
        assertNull(directory.entry(URI("https://cloud.example:9003/")))
        assertNull(directory.entry(URI(canonical.root.toString() + "?town=1")))
        assertFalse(WorkspaceHostDirectory.candidate(home, URI("https://other.example/computers/$b/")))
    }
}
