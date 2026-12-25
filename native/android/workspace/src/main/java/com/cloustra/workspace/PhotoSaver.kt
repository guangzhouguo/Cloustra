package com.cloustra.workspace

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.ConnectivityManager
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import androidx.work.*
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncStore
import com.cloustra.sync.TierArchive
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

data class SaverRow(val key: String, val uri: Uri, val name: String, val preview: File, val state: String, val size: Long)

internal object SaverPolicy {
    const val DAY = 86_400_000L
    val choices = setOf(15, 30, 60)
    fun due(ageStart: Long, days: Int, now: Long) =
        days in choices && ageStart > 0 && ageStart <= now - days.toLong() * DAY
    fun within(tree: String, volume: String, relativePath: String): Boolean {
        val (vol, path) = tree.split(':', limit = 2).takeIf { it.size == 2 } ?: return false
        val allowedVolume = if (vol == "primary") "external_primary" else vol
        return allowedVolume.equals(volume, true) && path.isNotBlank() &&
            ("${relativePath.trimEnd('/')}/").startsWith("${path.trimEnd('/')}/")
    }
}

class PhotoSaver(context: Context, private val jobId: String, private val now: () -> Long = System::currentTimeMillis, private val stopped: () -> Boolean = { false }) {
    private val ctx = context.applicationContext
    private val prefs = ctx.getSharedPreferences("tier-${UUID.fromString(jobId)}", Context.MODE_PRIVATE)
    private val home by lazy { WorkspaceTarget.requireHome(ctx) }
    private val media by lazy { TierMedia(ctx) }
    companion object {
        private val lock = ReentrantLock()
        private var tidied = false
        // All saver work runs in the app process. Before its first operation, discard staging
        // left behind by a killed process, but never a preview named by any account's journal.
        private fun tidyAfterRestart(ctx: Context) = lock.withLock {
            if (!tidied) {
                val kept = SaverCatalog(ctx).use { db -> db.allRecords().map { it.getString("preview") }.toHashSet() }
                ctx.cacheDir.listFiles()?.filter { it.name.endsWith(".tmp") &&
                    (it.name.startsWith("tier-source-") || it.name.startsWith("photo-restore-")) }?.forEach { it.delete() }
                File(ctx.noBackupFilesDir,"tier-previews").listFiles()?.filter { it.isFile && it.absolutePath !in kept }?.forEach { it.delete() }
                tidied = true
            }
        }
        internal fun markVerified(ctx: Context, id: String, cookie: String) {
            ctx.getSharedPreferences("tier-${UUID.fromString(id)}", Context.MODE_PRIVATE).edit().putString("login", digest(cookie)).apply()
        }
        /** Local stop is also available offline and after an account has signed out. */
        internal fun stopAutomatic(ctx: Context, id: String) {
            val key = UUID.fromString(id).toString()
            check(ctx.getSharedPreferences("tier-$key", Context.MODE_PRIVATE).edit().putBoolean("enabled", false).commit())
            val work = WorkManager.getInstance(ctx)
            work.cancelUniqueWork("cloustra-saver-$key")
            work.cancelUniqueWork("cloustra-saver-$key-now")
        }
        private fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        fun offlineId(ctx: Context): String? {
            val home = WorkspaceTarget.selected(ctx) ?: return null
            val cookie = SyncApi.accountCookie(home) ?: return null
            return SyncStore(ctx).use { store -> store.jobs().firstOrNull { j ->
                j.optBoolean("photosOnly") && j.optString("home") == home && j.optString("source") == "photos" &&
                    (j.optString("cookie") == cookie || ctx.getSharedPreferences("tier-${j.getString("id")}", Context.MODE_PRIVATE).getString("login", null) == digest(cookie))
            }?.getString("id") }
        }
    }
    private fun session(active: Boolean = false): Pair<JSONObject, String> {
        check(Build.VERSION.SDK_INT >= 30) { mobileText("节省空间需要 Android 11 或以上版本。", "Space-saving features are available in Android 11 or later versions.") }
        val job = SyncStore(ctx).use { it.job(jobId) } ?: error(mobileText("照片备份任务不存在。", "The photo backup task does not exist."))
        val cookie = SyncApi.accountCookie(home) ?: error(mobileText("请先登录原云舱帐号。", "Please log in to your original Cloustra account first."))
        check(job.optBoolean("photosOnly") && job.optString("source") == "photos" && job.optString("home") == home &&
            (job.optString("cookie") == cookie || prefs.getString("login", null) == digest(cookie))) { "请切回备份这些照片的帐号和主机。" }
        if (active) check(!job.optBoolean("paused") && job.optString("cookie") == cookie) { mobileText("请先重新开启照片自动备份。", "Please restart the automatic photo backup process.") }
        return job to cookie
    }
    fun settings(): Pair<Boolean,Int> {
        session()
        return prefs.getBoolean("enabled",false) to prefs.getInt("days",15)
    }
    fun configure(enabled: Boolean, days: Int) {
        require(days in SaverPolicy.choices)
        session(enabled)
        if (enabled) check(ctx.checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED) { mobileText("请允许读取未删减的照片原件。", "Please allow me to read the unedited original photos.") }
        check(prefs.edit().putBoolean("enabled",enabled).putInt("days",days).commit())
        val work = WorkManager.getInstance(ctx)
        val name = "cloustra-saver-$jobId"
        if (!enabled) { work.cancelUniqueWork(name); work.cancelUniqueWork("$name-now") } else {
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build()
            work.enqueueUniquePeriodicWork(name, ExistingPeriodicWorkPolicy.UPDATE,
                PeriodicWorkRequestBuilder<PhotoSaverWorker>(6,TimeUnit.HOURS).setConstraints(constraints)
                    .setInputData(workDataOf("job" to jobId)).build())
        }
    }
    private fun tree() = prefs.getString("tree", null)?.let(Uri::parse)
    fun autoFolder(): String? { session(); return tree()?.let(DocumentsContract::getTreeDocumentId) }
    fun setAutoFolder(tree: Uri?) {
        session(tree != null)
        val previous = this.tree()
        if (tree != null) {
            require(tree.scheme == "content" && tree.authority == "com.android.externalstorage.documents" && DocumentsContract.isTreeUri(tree)) { mobileText("请选择系统存储中的相册子文件夹。", "Please select the album folder in the system storage.") }
            val path = DocumentsContract.getTreeDocumentId(tree).substringAfter(':', "")
            require(path.isNotBlank() && path.split('/').all { it.isNotBlank() && it != "." && it != ".." }) { mobileText("请选择具体相册文件夹，不能选择整个存储卷。", "Please select a specific album folder; you cannot select the entire storage volume.") }
            ctx.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        }
        check(prefs.edit().apply { if (tree == null) remove("tree") else putString("tree", tree.toString()) }.commit())
        if (tree != null && prefs.getBoolean("enabled",false)) {
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build()
            WorkManager.getInstance(ctx).enqueueUniqueWork("cloustra-saver-$jobId-now", ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<PhotoSaverWorker>().setConstraints(constraints).setInputData(workDataOf("job" to jobId)).build())
        }
        // SAF grants belong to the app. Do not revoke a different job's folder or interrupt a rollback.
        if (previous != null && previous != tree) {
            val shared = SyncStore(ctx).use { db -> db.jobs().any { other ->
                ctx.getSharedPreferences("tier-${other.getString("id")}",Context.MODE_PRIVATE).getString("tree",null) == previous.toString()
            } } || SaverCatalog(ctx).use { db -> db.allRecords().any { it.has("renameDoc") && it.optString("renameTree") == previous.toString() } }
            if (!shared) runCatching { ctx.contentResolver.releasePersistableUriPermission(previous,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        }
    }
    private fun api(active: Boolean): TierArchive {
        val (j,cookie) = session(active)
        val binding = j.optString("binding").takeIf { it.isNotBlank() } ?: error(mobileText("请先完成一次照片备份。", "Please complete a photo backup first."))
        if (active && j.optBoolean("wifiOnly",true)) check(!ctx.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered) {
            "请连接 Wi-Fi 等非计费网络，再整理照片。"
        }
        val details = SyncApi(home,cookie,"").json("account/session")
        check(details.getJSONObject("account").getString("id") == j.getString("accountId") && details.getString("hostId") == j.getString("hostId")) { mobileText("当前帐号或主机已经变化。", "The current account or host has changed.") }
        val guard = {
            check(!stopped() && SyncApi.accountCookie(home) == cookie && (!active || prefs.getBoolean("enabled",false))) { mobileText("自动整理已停止或帐号已切换。", "Automatic organization has been stopped or the account has been switched.") }
        }
        val csrf = if (active) j.getString("csrf") else ""
        return TierArchive(SyncApi(home,cookie,csrf,guard), binding, guard)
    }
    private fun JSONObject.view(): SaverRow = SaverRow(getString("key"),Uri.parse(getString("uri")),getString("name"),
        File(getString("preview")),getString("state"),getLong("size"))
    private fun due(row: JSONObject) = SaverPolicy.due(row.getLong("age"),prefs.getInt("days",15),now())
    private fun accessible(uri: Uri) = ctx.contentResolver.query(uri,arrayOf(MediaStore.MediaColumns.IS_PENDING),null,null,null)?.use {
        it.moveToFirst() && it.getInt(0) == 0
    } == true

    /** Interrupted removals are never replayed. Keep a working restore action even if permission or media vanished. */
    private fun reconcile(db: SaverCatalog): List<JSONObject> {
        val records = db.all(jobId)
        for (row in records) {
            when (row.getString("state")) {
                "releasing" -> {
                    if (row.has("renameDoc")) {
                        // If the storage volume is temporarily unavailable, keep the recovery journal.
                        try { media.recoverTreeRename(Uri.parse(row.getString("renameTree")),Uri.parse(row.getString("renameDoc")),row.getString("temporaryName"),row.getString("name")) }
                        catch (_: Exception) { continue }
                        row.remove("renameDoc")
                    }
                    val same = runCatching { media.inspect(row.getString("uri"))?.identity == row.getString("identity") }.getOrDefault(false)
                    db.save(jobId,row.put("state", if (same) "ready" else "released"))
                }
                "restoring" -> {
                    val reserved = row.optString("reserved").takeIf { it.isNotBlank() }?.let(Uri::parse)
                    val published = reserved != null && runCatching { accessible(reserved) }.getOrDefault(false)
                    if (published) row.put("restoredIdentity",media.inspect(reserved.toString())?.identity.orEmpty())
                    else if (reserved != null) runCatching {
                        ctx.contentResolver.delete(reserved,"is_pending=1 AND owner_package_name=?",arrayOf(ctx.packageName))
                    }
                    db.save(jobId,row.put("state", if (published) "restored" else "released"))
                }
            }
        }
        return records
    }
    fun rows(): List<SaverRow> {
        session()
        return SaverCatalog(ctx).use { db ->
            // Looking at an offline preview never waits for a multi-file network transfer.
            val records = if (lock.tryLock()) try { reconcile(db) } finally { lock.unlock() } else db.all(jobId)
            records.map { item -> item.view().let { if (it.state == "ready" && !due(item)) it.copy(state="waiting") else it } }
        }
    }
    fun pending(): List<SaverRow> = lock.withLock {
        session(true)
        if (!prefs.getBoolean("enabled",false)) emptyList() else SaverCatalog(ctx).use { db ->
            reconcile(db).filter { it.getString("state") == "ready" && due(it) &&
                media.inspect(it.getString("uri"))?.identity == it.getString("identity") }.map { it.view() }
        }
    }
    /** Only candidates in the ordinary backup index. An independent copy preserves original EXIF. */
    fun scan(): Int = lock.withLock {
        session(true)
        check(settings().first) { mobileText("请先开启节省空间。", "Please enable space-saving mode first.") }
        tidyAfterRestart(ctx)
        val archive by lazy { api(true) }
        val cookie = session(true).second
        val cursor = prefs.getString("cursor", "").orEmpty()
        val orderedKeys = SyncStore(ctx).use { it.photoEntryPage(jobId,cursor,1000) }
        var prepared = 0
        var lastError: Exception? = null
        var lastKey = cursor
        SaverCatalog(ctx).use { db ->
            val records = reconcile(db)
            val existing = records.groupBy { it.optString("uri") }
            for ((key,stamp) in orderedKeys) {
                check(!stopped() && prefs.getBoolean("enabled",false) && SyncApi.accountCookie(home) == cookie) { mobileText("已停止整理。", "Sorting has been stopped.") }
                lastKey = key
                val photo = media.inspect(key) ?: continue
                if (stamp != "${photo.size}:${photo.modifiedSeconds}:${photo.generationModified}") continue
                if (!SaverPolicy.due(photo.ageStart,prefs.getInt("days",15),now())) continue
                if (existing[photo.uri.toString()].orEmpty().any { it.optString("identity") == photo.identity && it.optString("state") != "restored" }) continue
                try {
                    val original = media.snapshot(photo)
                    var orphan: File? = null
                    try {
                        val preview = media.writePreview(original)
                        orphan = preview
                        if (!preview.isFile || preview.length() !in 1 until original.size) continue
                        val ref = archive.ensureVerified(original.file)
                        check(ref.getString("sha256") == original.sha256 && ref.getLong("size") == original.size)
                        val prior = records.firstOrNull { it.optString("state") == "restored" && it.optString("reserved") == photo.uri.toString() &&
                            it.getJSONObject("archive").getString("sha256") == original.sha256 }
                        val row = JSONObject().put("key",prior?.getString("key") ?: UUID.randomUUID().toString())
                            .put("uri",photo.uri.toString()).put("identity",photo.identity).put("name",photo.name)
                            .put("volume",photo.volume).put("directory",photo.relativePath).put("taken",photo.takenAt)
                            .put("age",photo.ageStart).put("size",original.size).put("preview",preview.absolutePath)
                            .put("archive",ref).put("state","ready")
                        db.save(jobId,row)
                        orphan = null
                        prior?.let { it.view().preview.delete() }
                        prepared++
                    } finally { orphan?.delete(); original.file.delete() }
                } catch (_: TierMedia.Ineligible) { continue }
                  catch (e: Exception) { lastError = e }
                if (prepared >= 12 || lastError != null) break
            }
        }
        if (lastKey != cursor) prefs.edit().putString("cursor",lastKey).apply()
        if (prepared == 0) lastError?.let { throw it }
        prepared
    }
    fun release(rows: List<SaverRow>): Int = remove(rows.associateBy { it.key }, null)
    internal fun automatic(): Int = tree()?.let { remove(null,it) } ?: 0

    private fun remove(approved: Map<String,SaverRow>?, folder: Uri?): Int = lock.withLock {
        session(true)
        if (!settings().first) return@withLock 0
        val archive by lazy { api(true) }
        var count = 0
        SaverCatalog(ctx).use { db ->
            val candidates = reconcile(db).filter { it.getString("state") == "ready" && due(it) && (approved == null || approved[it.getString("key")] == it.view()) &&
                (folder == null || SaverPolicy.within(DocumentsContract.getTreeDocumentId(folder),it.getString("volume"),it.getString("directory"))) }
            for (row in candidates) {
                if (count >= 25) break
                val photo = media.inspect(row.getString("uri")) ?: continue
                // A reused media ID or a later edit can never authorize deleting a different photo.
                // Keep the old archive available for a user-initiated restore.
                if (photo.identity != row.getString("identity")) { db.save(jobId,row.put("state","released")); continue }
                val preview = row.view().preview
                check(preview.isFile && preview.length() > 0 && android.graphics.BitmapFactory.decodeFile(preview.path)?.let { it.recycle();true } == true) { mobileText("本机预览不可用，已保留原图。", "Local preview is not available. The original image will be retained.") }
                archive.verify(row.getJSONObject("archive"))
                val hash = row.getJSONObject("archive").getString("sha256")
                fun allowed() = !stopped() && session(true).second.isNotEmpty() && settings().first && due(row) && (folder == null || tree() == folder)
                check(allowed()) { mobileText("设置已更改，已停止释放空间。", "The settings have been changed; space is no longer freed.") }
                db.save(jobId,row.put("state","releasing"))
                val removed = if (folder == null) media.deleteIfUnchanged(photo,hash,::allowed)
                    else media.deleteInTreeIfUnchanged(photo,hash,folder,UUID.randomUUID().toString(),::allowed) { doc, temp ->
                        check(allowed()) { mobileText("已取消自动整理。", "Automatic reorganization has been canceled.") }
                        db.save(jobId,row.put("renameTree",folder.toString()).put("renameDoc",doc.toString()).put("temporaryName",temp))
                    }
                if (removed) {
                    row.remove("renameDoc"); db.save(jobId,row.put("state","released"));count++
                } else if (!row.has("renameDoc")) db.save(jobId,row.put("state","ready"))
            }
        }
        count
    }
    fun restore(row: SaverRow) = lock.withLock {
        session()
        tidyAfterRestart(ctx)
        val archive by lazy { api(false) }
        SaverCatalog(ctx).use { db ->
            val current = reconcile(db).singleOrNull { it.getString("key") == row.key } ?: error(mobileText("找不到这张照片。", "This photo cannot be found."))
            val state = current.getString("state")
            check(state in setOf("ready","released","restored")) { mobileText("请先重新连接原相册，完成上一次整理。", "Please reconnect to the original album again to complete the last organization.") }
            val location = if (state == "restored") current.optString("reserved") else current.getString("uri")
            val local = media.inspect(location)
            if (local != null && ((state != "restored" && local.identity == current.getString("identity")) ||
                    (state == "restored" && current.optString("restoredIdentity") == local.identity))) error(mobileText("原图已经在系统相册中。", "The original image is already in the system photo album."))
            val ref = current.getJSONObject("archive")
            val f = File(ctx.cacheDir,"photo-restore-${UUID.randomUUID()}.tmp")
            try {
                archive.restore(ref,f)
                session()
                current.remove("reserved")
                db.save(jobId,current.put("state","restoring"))
                val restored = media.restore(f,ref.getString("sha256"),current.getString("name"),current.getString("directory"),
                    current.getString("volume"),current.getLong("taken")) { uri -> db.save(jobId,current.put("reserved",uri.toString())) }
                current.put("restoredIdentity",media.inspect(restored.toString())?.identity.orEmpty())
                db.save(jobId,current.put("reserved",restored.toString()).put("state","restored"))
            } finally { f.delete() }
        }
        Unit
    }
}

class PhotoSaverWorker(context: Context, params: WorkerParameters): Worker(context,params) {
    override fun doWork(): Result {
        val id = inputData.getString("job") ?: return Result.failure()
        val saver = PhotoSaver(applicationContext,id) { isStopped }
        return try {
            if (saver.settings().first) {
                // Failure to prepare one new original must not starve other verified candidates.
                val prepared = runCatching { saver.scan() }
                if (!isStopped) saver.automatic()
                prepared.getOrThrow()
            }
            Result.success()
        } catch (_: Exception) { Result.retry() }
    }
}
