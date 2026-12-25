package com.cloustra.sync

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.CalendarContract
import android.provider.ContactsContract
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.text.Normalizer

/** Local source names are deliberately mapped onto protocol 1's existing source kinds. */
object MobileDataSources {
    fun wireType(source: String, workspaceSession: Boolean = false): String = when (source) {
        "photos", "videos" -> "photos"
        "contacts", "calendar", "audio" -> "app-backup"
        "folder" -> if (workspaceSession) "app-backup" else "folder"
        else -> error("不支持的数据来源")
    }
    fun requiresBackup(source: String) = wireType(source) != "folder"
    fun checkAccess(context: Context, job: JSONObject) {
        when (job.getString("source")) {
            "contacts" -> context.requireRead(Manifest.permission.READ_CONTACTS, "通讯录")
            "calendar" -> context.requireRead(Manifest.permission.READ_CALENDAR, "日历")
            "audio" -> context.requireRead(if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE, "音频")
            "photos", "videos" -> {
                if (Build.VERSION.SDK_INT < 33) context.requireRead(Manifest.permission.READ_EXTERNAL_STORAGE, "相册")
                else {
                    val video = job.getString("source") == "videos"
                    val images = !video && context.checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
                    val videos = (video || !job.optBoolean("photosOnly")) && context.checkSelfPermission(Manifest.permission.READ_MEDIA_VIDEO) == PackageManager.PERMISSION_GRANTED
                    val selected = Build.VERSION.SDK_INT >= 34 && context.checkSelfPermission(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
                    if (!images && !videos && !selected) throw SecurityException("相册授权已失效，请重新授权；主机备份保留")
                }
            }
            "folder" -> if (job.optBoolean("workspaceSession")) {
                val uri = Uri.parse(job.getString("uri"))
                if (context.contentResolver.persistedUriPermissions.none { it.uri == uri && it.isReadPermission })
                    throw SecurityException("文件夹授权已失效，请重新授权；主机备份保留")
            }
            else -> error("不支持的数据来源")
        }
    }
    fun create(context: Context, job: JSONObject): SyncSource = when (job.getString("source")) {
        "photos" -> PhotoSource(context, job.optBoolean("photosOnly"))
        "videos" -> PhotoSource(context, videosOnly = true)
        "contacts" -> ContactsSource(context)
        "calendar" -> CalendarSource(context, job.getString("deviceId"))
        "audio" -> AudioSource(context)
        "folder" -> {
            val uri = job.getString("uri")
            val tree = Uri.parse(uri)
            val filter: ((String, Boolean) -> Boolean)? = when {
                !job.optBoolean("workspaceSession") -> null
                job.optString("migrationApp") == "QQ" && QqChatFiles.isTree(tree) -> QqChatFiles::includes
                job.optString("migrationApp") == "WECHAT" && WechatChatFiles.isTree(tree) -> WechatChatFiles::includes
                else -> null
            }
            val previews = if (job.optBoolean("workspaceSession") && job.has("migrationApp"))
                ChatPreviewFiles(context, job.getString("id")) else null
            FolderSource(context, uri, filter, chatTree = tree.takeIf { previews != null }) { item ->
                previews?.markers(item.path)?.any { marker -> item.size == marker.getLong("size") &&
                    ChatPreviewFiles.localFile(context, tree, item.path)?.let(ChatPreviewFiles::stamp) == marker.getString("stamp") } == true
            }
        }
        else -> error("不支持的数据来源")
    }
}

private fun Context.requireRead(permission: String, label: String) {
    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED)
        throw SecurityException("${label}授权已失效，请重新授权；主机备份保留")
}

abstract class ReadOnlyBackupSource : SyncSource {
    final override fun install(remote: JSONObject, file: File, previous: SourceItem?): SourceItem =
        error("手机数据来源仅支持单向备份")
    final override fun recycle(item: SourceItem): Unit = error("备份不会删除手机数据")
    final override fun relocate(item: SourceItem, path: String) = item
}

/** Fixed keys/paths update the same remote files, preserving server revision history. */
abstract class SnapshotBackupSource : ReadOnlyBackupSource() {
    private var snapshots = emptyMap<String, ByteArray>()
    protected abstract fun export(): Map<String, ByteArray>
    override fun scan(): List<SourceItem> {
        snapshots = export()
        return snapshots.map { (path, bytes) ->
            require(bytes.size <= EXPORT_LIMIT) { "导出数据超过 64 MiB，未上传不完整备份" }
            SourceItem(path, path, bytes.sha256(), bytes.size.toLong(), Uri.EMPTY)
        }
    }
    override fun input(item: SourceItem): InputStream =
        (snapshots[item.key] ?: error("导出快照已失效")).inputStream()
    override fun stable(item: SourceItem): Boolean = export()[item.key]?.sha256() == item.stamp
    companion object { const val EXPORT_LIMIT = 64 * 1024 * 1024 }
}

class ContactsSource(private val context: Context) : SnapshotBackupSource() {
    override fun export(): Map<String, ByteArray> {
        context.requireRead(Manifest.permission.READ_CONTACTS, "通讯录")
        val contacts = ContactsContract.Contacts.CONTENT_URI
        val keys = context.contentResolver.query(contacts,
            arrayOf(ContactsContract.Contacts.LOOKUP_KEY, ContactsContract.Contacts.CONTACT_LAST_UPDATED_TIMESTAMP), null, null,
            ContactsContract.Contacts.LOOKUP_KEY + " ASC")?.use { cursor ->
            require(cursor.count <= 20000) { "通讯录超过 20000 项，未上传不完整备份" }
            buildList<Pair<String, Long>> { while (cursor.moveToNext()) add((cursor.getString(0) ?: error("通讯录读取未完成")) to cursor.getLong(1)) }
        } ?: error("通讯录读取未完成，主机备份保留")
        val output = ByteArrayOutputStream()
        for ((key, modifiedAt) in keys) {
            context.requireRead(Manifest.permission.READ_CONTACTS, "通讯录")
            val uri = Uri.withAppendedPath(ContactsContract.Contacts.CONTENT_VCARD_URI, Uri.encode(key))
            val input = context.contentResolver.openInputStream(uri) ?: error("联系人导出未完成")
            val card = ByteArrayOutputStream()
            input.use { stream ->
                val buffer = ByteArray(8192)
                while (true) {
                    val size = stream.read(buffer)
                    if (size < 0) break
                    require(output.size().toLong() + card.size() + size <= EXPORT_LIMIT) { "通讯录导出超过 64 MiB，未上传不完整备份" }
                    card.write(buffer, 0, size)
                }
            }
            val stableCard = ContactBackupFormat.stableRevision(card.toByteArray(), modifiedAt)
            require(output.size().toLong() + stableCard.size <= EXPORT_LIMIT) { "通讯录导出超过 64 MiB，未上传不完整备份" }
            output.write(stableCard)
        }
        return mapOf("通讯录/contacts.vcf" to output.toByteArray())
    }
}

class CalendarSource(private val context: Context, private val deviceId: String) : SnapshotBackupSource() {
    override fun export(): Map<String, ByteArray> {
        context.requireRead(Manifest.permission.READ_CALENDAR, "日历")
        val events = readRows(CalendarContract.Events.CONTENT_URI, arrayOf(
            "_id", "calendar_id", "title", "description", "eventLocation", "dtstart", "dtend",
            "duration", "eventTimezone", "eventEndTimezone", "allDay", "rrule", "rdate", "exrule", "exdate",
            "original_id", "originalInstanceTime", "originalAllDay", "eventStatus", "organizer", "accessLevel",
            "availability", "hasAlarm"), "deleted=0")
        val calendars = readRows(CalendarContract.Calendars.CONTENT_URI,
            arrayOf("_id", "calendar_displayName", "calendar_timezone", "calendar_color"))
        val eventIds = (0 until events.length()).map { events.getJSONObject(it).getString("_id") }.toSet()
        // Keep provider metadata alongside the interoperable ICS, including attendee/alarm details.
        val reminders = readRows(CalendarContract.Reminders.CONTENT_URI, arrayOf("_id", "event_id", "minutes", "method"), eventIds = eventIds)
        val attendees = readRows(CalendarContract.Attendees.CONTENT_URI,
            arrayOf("_id", "event_id", "attendeeName", "attendeeEmail", "attendeeRelationship", "attendeeType", "attendeeStatus"), eventIds = eventIds)
        val backup = JSONObject().put("format", 1).put("platform", "android")
            .put("calendars", calendars).put("events", events).put("reminders", reminders).put("attendees", attendees)
        val records = (0 until events.length()).map { index ->
            val row = events.getJSONObject(index)
            CalendarBackupEvent(
                id = row.getString("_id"), originalId = row.optString("original_id").takeIf { it.isNotEmpty() },
                start = row.getString("dtstart").toLong(), end = row.optString("dtend").toLongOrNull(),
                allDay = row.optString("allDay") == "1", timezone = row.optString("eventTimezone"),
                title = row.optString("title"), description = row.optString("description"), location = row.optString("eventLocation"),
                duration = row.optString("duration"), recurrenceRule = row.optString("rrule"), recurrenceDates = row.optString("rdate"),
                exclusionRule = row.optString("exrule"), exclusionDates = row.optString("exdate"),
                originalTime = row.optString("originalInstanceTime").toLongOrNull(), originalAllDay = row.optString("originalAllDay") == "1",
                cancelled = row.optString("eventStatus") == "2", calendarId = row.getString("calendar_id")
            )
        }
        return mapOf("日历/calendar.ics" to CalendarBackupFormat.render(records, deviceId).toByteArray(Charsets.UTF_8),
            "日历/calendar.json" to backup.toString(2).toByteArray(Charsets.UTF_8))
    }
    private fun readRows(uri: Uri, columns: Array<String>, selection: String? = null, eventIds: Set<String>? = null): JSONArray {
        context.requireRead(Manifest.permission.READ_CALENDAR, "日历")
        val result = JSONArray()
        context.contentResolver.query(uri, columns, selection, null, "_id ASC")?.use { cursor ->
            require(cursor.count <= 50000) { "日历数据超过 50000 项，未上传不完整备份" }
            var characters = 0L
            while (cursor.moveToNext()) {
                if (eventIds != null && cursor.getString(cursor.getColumnIndexOrThrow("event_id")) !in eventIds) continue
                val row = JSONObject()
                columns.forEachIndexed { index, key ->
                    if (!cursor.isNull(index)) { val value = cursor.getString(index); characters += value.length; row.put(key, value) }
                }
                require(characters <= EXPORT_LIMIT / 4) { "日历导出超过容量限制，未上传不完整备份" }
                result.put(row)
            }
        } ?: error("日历读取未完成，主机备份保留")
        return result
    }
}

class AudioSource(private val context: Context) : ReadOnlyBackupSource() {
    private fun permission() = context.requireRead(if (Build.VERSION.SDK_INT >= 33)
        Manifest.permission.READ_MEDIA_AUDIO else Manifest.permission.READ_EXTERNAL_STORAGE, "音频")
    private fun columns() = mutableListOf(MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED).apply {
        if (Build.VERSION.SDK_INT >= 30) add(MediaStore.MediaColumns.GENERATION_MODIFIED)
    }.toTypedArray()
    override fun scan(): List<SourceItem> {
        permission()
        val projection = arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME) + columns()
        return context.contentResolver.query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, projection, null, null,
            MediaStore.MediaColumns._ID + " ASC")?.use { cursor -> buildList {
            while (cursor.moveToNext()) {
                val id = cursor.getLong(0)
                val name = Normalizer.normalize(cursor.getString(1) ?: "audio.bin", Normalizer.Form.NFC)
                    .replace(Regex("[\\\\/:<>\"|?*\\x00-\\x1f]"), "_").trim().trim('.').takeLast(140).ifEmpty { "audio.bin" }
                val uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
                val stamp = "${cursor.getLong(2)}:${cursor.getLong(3)}:${if (Build.VERSION.SDK_INT >= 30) cursor.getLong(4) else 0}"
                add(SourceItem(uri.toString(), "音频/$id-$name", stamp, cursor.getLong(2), uri))
            }
        } } ?: error("音频列表读取未完成，主机备份保留")
    }
    override fun input(item: SourceItem): InputStream { permission(); return context.contentResolver.openInputStream(item.uri) ?: error("音频已不可读") }
    override fun stable(item: SourceItem): Boolean {
        permission()
        return context.contentResolver.query(item.uri, columns(), null, null, null)?.use { cursor ->
            cursor.moveToFirst() && "${cursor.getLong(0)}:${cursor.getLong(1)}:${if (Build.VERSION.SDK_INT >= 30) cursor.getLong(2) else 0}" == item.stamp
        } ?: false
    }
}
