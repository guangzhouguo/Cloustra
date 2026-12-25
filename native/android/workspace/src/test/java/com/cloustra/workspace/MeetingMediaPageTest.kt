package com.cloustra.workspace

import java.net.URI
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MeetingMediaPageTest {
    private val home = URI("https://cloud.example:8443/")
    private val id = "00000000-0000-4000-8000-000000000001"

    @Test fun capturesOnTheMeetingHomeNumberAndQuickMeetingRoutes() {
        for (path in listOf("/social/", "/social/conferences", "/social/conferences/123456789/", "/social/meet/$id")) {
            assertTrue(path, MeetingMediaPage.matches(home.resolve(path)))
        }
        for (path in listOf("/account/", "/social/assets/demo.html", "/social/conferences/foo", "/social/conferences/123456789/other", "/social/meet/not-a-meeting")) {
            assertFalse(path, MeetingMediaPage.matches(home.resolve(path)))
        }
    }

    @Test fun originMustMatchSchemeHostAndPort() {
        assertTrue(MeetingMediaPage.sameOrigin(home, home.resolve("social/conferences/")))
        assertTrue(MeetingMediaPage.sameOrigin(URI("https://CLOUD.example:443/social/"), URI("https://cloud.example/")))
        for (origin in listOf("http://cloud.example:8443", "https://cloud.example", "https://other.example:8443", "https://user@cloud.example:8443")) {
            assertFalse(origin, MeetingMediaPage.sameOrigin(home, URI(origin)))
        }
    }
}
