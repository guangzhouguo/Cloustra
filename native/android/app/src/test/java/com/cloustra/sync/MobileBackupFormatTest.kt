package com.cloustra.sync

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class MobileBackupFormatTest {
    private val event = CalendarBackupEvent("17", Instant.parse("2026-03-02T01:00:00Z").toEpochMilli(),
        title = "家庭日历", timezone = "America/New_York", recurrenceRule = "FREQ=WEEKLY;COUNT=4")

    @Test fun unchangedExportHasSameHashButEditingContentsChangesItWithoutChangingIdentity() {
        val first = CalendarBackupFormat.render(listOf(event), "device")
        assertEquals(first.toByteArray().sha256(), CalendarBackupFormat.render(listOf(event.copy()), "device").toByteArray().sha256())
        val edited = CalendarBackupFormat.render(listOf(event.copy(title = "修改后的日历")), "device")
        assertNotEquals(first.toByteArray().sha256(), edited.toByteArray().sha256())
        assertEquals(first.lineSequence().first { it.startsWith("UID:") }, edited.lineSequence().first { it.startsWith("UID:") })
    }

    @Test fun allDayEventsStayOnTheirUtcDateAndUseExclusiveEndDate() {
        val start = Instant.parse("2026-01-02T00:00:00Z").toEpochMilli()
        val text = CalendarBackupFormat.render(listOf(event.copy(start = start, end = start + 86400000,
            allDay = true, timezone = "America/Los_Angeles", recurrenceRule = "")), "device")
        assertTrue(text.contains("DTSTART;VALUE=DATE:20260102\r\n"))
        assertTrue(text.contains("DTEND;VALUE=DATE:20260103\r\n"))
    }

    @Test fun recurringEventsRetainWallClockTimezoneAndExceptionsReferToTheSameSeries() {
        val exception = event.copy(id = "18", originalId = "17", originalTime = event.start,
            timezone = "UTC", recurrenceRule = "", start = event.start + 3600000)
        val text = CalendarBackupFormat.render(listOf(event, exception), "device")
        assertTrue(text.contains("DTSTART;TZID=\"America/New_York\":20260301T200000"))
        assertTrue(text.contains("RECURRENCE-ID;TZID=\"America/New_York\":20260301T200000"))
        assertEquals(2, text.lineSequence().count { it == "UID:device-17@cloustra.android" })
        assertTrue(text.contains("RRULE:FREQ=WEEKLY;COUNT=4"))
    }

    @Test fun unicodeLinesRoundTripAndUserTextCannotInjectCalendarComponents() {
        val title = "中文😀".repeat(40) + "\nEND:VEVENT;外部,字段\\"
        val rendered = CalendarBackupFormat.render(listOf(event.copy(title = title)), "device")
        assertTrue(rendered.split("\r\n").all { it.toByteArray(Charsets.UTF_8).size <= 75 })
        val unfolded = rendered.replace("\r\n ", "")
        assertTrue(unfolded.contains("SUMMARY:" + CalendarBackupFormat.text(title) + "\r\n"))
        assertEquals(1, unfolded.lineSequence().count { it == "END:VEVENT" })
    }

    @Test fun newSourcesUseExistingHostProtocolAndRequireBackup() {
        for (source in listOf("contacts", "calendar", "audio")) {
            assertEquals("app-backup", MobileDataSources.wireType(source))
            assertTrue(MobileDataSources.requiresBackup(source))
        }
        assertEquals("photos", MobileDataSources.wireType("videos"))
        assertTrue(MobileDataSources.requiresBackup("videos"))
        assertFalse(MobileDataSources.requiresBackup("folder"))
        assertEquals("app-backup", MobileDataSources.wireType("folder", workspaceSession = true))
        assertEquals("folder", MobileDataSources.wireType("folder"))
        assertThrows(IllegalStateException::class.java) { MobileDataSources.wireType("private-app-data") }
    }

    @Test fun contactProviderExportTimeDoesNotCreateFakeRevisionsOrCorruptTextAndPhotos() {
        fun card(rev: String) = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:中文😀\r\nREV:$rev\r\nPHOTO;ENCODING=b:AAAA\r\n BBBB\r\nEND:VCARD\r\n".toByteArray()
        val first = ContactBackupFormat.stableRevision(card("20260101T100000Z"), 100000)
        assertArrayEquals(first, ContactBackupFormat.stableRevision(card("20260101T110000Z"), 100000))
        assertNotEquals(first.sha256(), ContactBackupFormat.stableRevision(card("20260101T110000Z"), 200000).sha256())
        assertTrue(first.toString(Charsets.UTF_8).contains("FN:中文😀\r\n"))
        assertTrue(first.toString(Charsets.UTF_8).contains("PHOTO;ENCODING=b:AAAA\r\n BBBB\r\n"))
        val folded = "BEGIN:VCARD\r\nREV:20260101T\r\n 120000Z\r\nNOTE;ENCODING=QUOTED-PRINTABLE:说明=\r\nREV:这不是属性\r\nEND:VCARD\r\n"
        val normalized = ContactBackupFormat.stableRevision(folded.toByteArray(), 0).toString(Charsets.UTF_8)
        assertTrue(normalized.contains("REV:19700101T000000Z\r\nNOTE;"))
        assertFalse(normalized.contains(" 120000Z"))
        assertTrue(normalized.contains("说明=\r\nREV:这不是属性"))
    }
}
