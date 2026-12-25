package com.cloustra.sync

import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

data class CalendarBackupEvent(
    val id: String, val start: Long, val end: Long? = null, val allDay: Boolean = false,
    val timezone: String = "UTC", val title: String = "", val description: String = "", val location: String = "",
    val duration: String = "", val recurrenceRule: String = "", val recurrenceDates: String = "",
    val exclusionRule: String = "", val exclusionDates: String = "", val originalId: String? = null,
    val originalTime: Long? = null, val originalAllDay: Boolean = false, val cancelled: Boolean = false,
    val calendarId: String = ""
)

/** Deterministic ICS: no export-time fields, so an unchanged calendar does not create new revisions. */
object CalendarBackupFormat {
    private val date = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC)
    private val time = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss")
    fun text(value: String) = value.replace("\\", "\\\\").replace("\r\n", "\n").replace("\r", "\n")
        .replace("\n", "\\n").replace(";", "\\;").replace(",", "\\,")
    private fun property(value: String) = value.replace("\r", "").replace("\n", "")
    private fun zone(value: String): ZoneId = try { ZoneId.of(value) } catch (_: Exception) { ZoneOffset.UTC }
    private fun timestamp(name: String, value: Long, allDay: Boolean, timezone: String): String {
        val instant = Instant.ofEpochMilli(value)
        if (allDay) return "$name;VALUE=DATE:${date.format(instant)}"
        val zone = zone(timezone)
        return if (zone.normalized() == ZoneOffset.UTC) "$name:${time.withZone(ZoneOffset.UTC).format(instant)}Z"
        else "$name;TZID=\"${property(zone.id)}\":${time.withZone(zone).format(instant)}"
    }
    /** RFC 5545 counts UTF-8 octets, not UTF-16 characters. Never split a Unicode code point. */
    fun fold(line: String): String {
        val result = StringBuilder(); var width = 0; var offset = 0
        while (offset < line.length) {
            val point = line.codePointAt(offset); val value = String(Character.toChars(point))
            val bytes = value.toByteArray(Charsets.UTF_8).size
            if (width + bytes > 75) { result.append("\r\n "); width = 1 }
            result.append(value); width += bytes; offset += Character.charCount(point)
        }
        return result.toString()
    }
    fun render(events: List<CalendarBackupEvent>, deviceId: String): String {
        val byId = events.associateBy { it.id }
        val lines = mutableListOf("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cloustra//Android backup//ZH", "CALSCALE:GREGORIAN")
        for (event in events) {
            val parent = event.originalId?.let { byId[it] }
            lines.add("BEGIN:VEVENT")
            lines.add("UID:${text(deviceId)}-${text(event.originalId ?: event.id)}@cloustra.android")
            // The provider has no universal last-modified column. A fixed stamp avoids fake changes.
            lines.add("DTSTAMP:19700101T000000Z")
            lines.add(timestamp("DTSTART", event.start, event.allDay, event.timezone))
            if (event.end != null) lines.add(timestamp("DTEND", event.end, event.allDay, event.timezone))
            else if (event.duration.isNotEmpty()) lines.add("DURATION:${property(event.duration)}")
            if (event.originalTime != null) lines.add(timestamp("RECURRENCE-ID", event.originalTime,
                parent?.allDay ?: event.originalAllDay, parent?.timezone ?: event.timezone))
            for ((name, value) in listOf("SUMMARY" to event.title, "DESCRIPTION" to event.description, "LOCATION" to event.location))
                if (value.isNotEmpty()) lines.add("$name:${text(value)}")
            for ((name, value) in listOf("RRULE" to event.recurrenceRule, "RDATE" to event.recurrenceDates,
                "EXRULE" to event.exclusionRule, "EXDATE" to event.exclusionDates))
                if (value.isNotEmpty()) lines.add("$name:${property(value)}")
            if (event.cancelled) lines.add("STATUS:CANCELLED")
            if (event.calendarId.isNotEmpty()) lines.add("X-CLOUSTRA-CALENDAR-ID:${text(event.calendarId)}")
            lines.add("END:VEVENT")
        }
        lines.add("END:VCALENDAR")
        return lines.joinToString("\r\n", postfix = "\r\n") { fold(it) }
    }
}
