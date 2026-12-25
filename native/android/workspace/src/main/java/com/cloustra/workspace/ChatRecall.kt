package com.cloustra.workspace

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.FileObserver
import android.os.IBinder
import android.system.Os
import android.system.OsConstants
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.cloustra.sync.ChatPreviewFiles
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import com.cloustra.sync.SyncStore
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Watch only a matched native thumbnail or a verified original in the short prefetch window. */
internal object ChatRecall {
    data class Target(val job: String, val key: String, val file: File, val generation: String, val stamp: String,
                      val original: Boolean = false)
    private val directories = mutableMapOf<File, Directory>()
    private val executor = Executors.newSingleThreadExecutor()
    private val dispatching = ConcurrentHashMap.newKeySet<String>()
    private val fetching = ConcurrentHashMap.newKeySet<String>()
    private val downloads = Executors.newSingleThreadExecutor()
    @Volatile var serviceRunning = false

    @Suppress("DEPRECATION")
    private class Directory(val context: Context, val folder: File) : FileObserver(folder.path, OPEN or ACCESS or CLOSE_NOWRITE or DELETE_SELF or MOVE_SELF) {
        val targets = ConcurrentHashMap<String, Target>()
        val ready = CountDownLatch(1)
        @Volatile var invalid = false
        override fun onEvent(event: Int, path: String?) {
            if (event and (DELETE_SELF or MOVE_SELF) != 0) { invalid = true; return }
            if (event and (OPEN or ACCESS or CLOSE_NOWRITE) == 0) return
            if (path == null || path.isEmpty()) { ready.countDown(); return }
            val target = targets[path] ?: return
            if (ChatPreviewFiles.reading(target.file)) return
            if (target.original) {
                if (ChatPreviewFiles.stamp(target.file) == target.stamp && !wasViewed(context, target.generation)) {
                    views(context).edit().putBoolean(target.generation, true).apply()
                    executor.execute { finish(context, target.job, target.key, target.generation, viewed = true) }
                }
                return
            }
            if (!dispatching.add(target.generation)) return
            executor.execute {
                try {
                    val stamp = ChatPreviewFiles.stamp(target.file)
                    if (stamp == target.stamp) queue(context, target)
                } catch (failure: Exception) {
                    android.util.Log.w("ChatRecall", "Could not queue image retrieval: ${failure.javaClass.simpleName}")
                } finally { dispatching.remove(target.generation) }
            }
        }
    }

    @Synchronized fun arm(ctx: Context, target: Target): Boolean {
        val dir = target.file.parentFile ?: return false
        var watcher = directories[dir]
        if (watcher == null || watcher.invalid) {
            watcher?.stopWatching()
            directories.remove(dir)
            watcher = Directory(ctx.applicationContext, dir)
            watcher.startWatching()
            // FileObserver silently ignores mounts it can't watch. Check a harmless directory open.
            val active = runCatching {
                Os.close(Os.open(dir.path, OsConstants.O_RDONLY or OsConstants.O_CLOEXEC, 0))
                watcher.ready.await(900, TimeUnit.MILLISECONDS)
            }.getOrDefault(false)
            if (!active) { watcher.stopWatching(); return false }
            directories[dir] = watcher
        }
        watcher.targets[target.file.name] = target
        return true
    }

    private fun queue(ctx: Context, t: Target) {
        val job = SyncStore(ctx).use { it.job(t.job) } ?: return
        if (!active(ctx, job)) return
        val requestedAt = System.currentTimeMillis()
        // A visible recall service can serve a fresh read now. WorkManager remains the durable retry
        // if Android stops the process or the network isn't permitted. Both use the same receipt lock.
        if (serviceRunning && networkAllowed(ctx, job) && fetching.add(t.generation)) downloads.execute {
            try {
                if (System.currentTimeMillis() - requestedAt in 0..ChatFileSpace.WARM_MILLIS) {
                    space(ctx, job)?.recall(t.key, t.generation) { check(serviceRunning) }
                }
            } catch (failure: Exception) {
                android.util.Log.d("ChatRecall", "Immediate retrieval deferred: ${failure.javaClass.simpleName}")
            } finally { fetching.remove(t.generation) }
        }
        val request = OneTimeWorkRequestBuilder<ChatRecallWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(
                if (job.optBoolean("wifiOnly", true)) NetworkType.UNMETERED else NetworkType.CONNECTED).build())
            .setInputData(workDataOf("job" to t.job, "key" to t.key, "generation" to t.generation, "requestedAt" to requestedAt)).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("chat-recall-" + t.generation, ExistingWorkPolicy.KEEP, request).result.get()
    }

    private fun views(ctx: Context) = ctx.getSharedPreferences("chat-original-views", 0)
    fun wasViewed(ctx: Context, generation: String) = views(ctx).getBoolean(generation, false)
    fun clearView(ctx: Context, generation: String) { views(ctx).edit().remove(generation).apply() }
    private fun finish(ctx: Context, id: String, key: String, generation: String, viewed: Boolean, delay: Long = 0) {
        val request = OneTimeWorkRequestBuilder<ChatRecallWorker>().setInitialDelay(delay, TimeUnit.MILLISECONDS)
            .setInputData(workDataOf("job" to id, "key" to key, "generation" to generation, "finishWarm" to true)).build()
        val name = if (viewed) "chat-viewed-" else "chat-expire-"
        WorkManager.getInstance(ctx).enqueueUniqueWork(name + generation, ExistingWorkPolicy.KEEP, request)
    }
    fun expire(ctx: Context, id: String, key: String, generation: String, delay: Long = ChatFileSpace.WARM_MILLIS) =
        finish(ctx, id, key, generation, viewed = false, delay = delay)

    fun active(ctx: Context, job: JSONObject): Boolean {
        val home = WorkspaceTarget.selected(ctx) ?: return false
        return job.optString("home") == home && job.optBoolean("workspaceSession") && job.optString("mode") == "backup" &&
            job.optString("migrationApp") in setOf("QQ", "WECHAT") && !job.optBoolean("paused") && !job.optBoolean("authRequired") &&
            job.optString("cookie").isNotEmpty() && SyncApi.accountCookie(home) == job.optString("cookie") &&
            ctx.contentResolver.persistedUriPermissions.any { it.uri.toString() == job.optString("uri") && it.isReadPermission && it.isWritePermission }
    }

    fun networkAllowed(ctx: Context, job: JSONObject): Boolean {
        val manager = ctx.getSystemService(ConnectivityManager::class.java)
        val network = manager.getNetworkCapabilities(manager.activeNetwork) ?: return false
        return network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            (!job.optBoolean("wifiOnly", true) || network.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
    }

    fun space(ctx: Context, job: JSONObject): ChatFileSpace? {
        if (!active(ctx, job)) return null
        val session = PhoneDevice(ctx).session()
        if (job.optString("accountId") != session.account || job.optString("hostId") != session.host) return null
        return ChatFileSpace(ctx, session, MigrationApp.valueOf(job.getString("migrationApp")), Uri.parse(job.getString("uri")))
            .takeIf { it.jobId == job.getString("id") }
    }

    private const val UPGRADE_PREFS = "chat-recall-layout-v3"
    fun scheduleUpgrade(ctx: Context, job: JSONObject, next: Boolean = false) {
        val id = job.getString("id")
        val request = OneTimeWorkRequestBuilder<ChatRecallWorker>().setInputData(workDataOf("job" to id, "upgrade" to true))
            .setConstraints(Constraints.Builder().setRequiresStorageNotLow(true).setRequiredNetworkType(
                if (job.optBoolean("wifiOnly", true)) NetworkType.UNMETERED else NetworkType.CONNECTED).build()).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("chat-display-upgrade-$id",
            if (next) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP, request)
    }
    fun upgraded(ctx: Context, id: String) { ctx.getSharedPreferences(UPGRADE_PREFS, 0).edit().putBoolean(id, true).apply() }

    fun refresh(ctx: Context, fromService: Boolean = false, upgrade: Boolean = false, done: () -> Unit = {}) {
        val context = ctx.applicationContext
        executor.execute {
            try { synchronized(ChatFileSpace.lock) {
                val keep = mutableSetOf<Target>()
                for (job in SyncStore(context).use { it.jobs() }) {
                    if (!active(context, job)) continue
                    val id = job.getString("id")
                    val receipts = ChatPreviewFiles(context, id).receipts
                    val records = receipts.all.filterKeys { !it.startsWith(ChatPreviewFiles.PREFIX) }.values.map { JSONObject(it as String) }
                    if (records.any { it.has("pending") }) {
                        val cookie = job.getString("cookie")
                        val api = SyncApi(job.getString("home"), cookie, job.getString("csrf"))
                        val session = PhoneDevice.Session(job.getString("accountId"), job.getString("hostId"), job.getString("home"), cookie, api)
                        val space = ChatFileSpace(context, session, MigrationApp.valueOf(job.getString("migrationApp")), Uri.parse(job.getString("uri")))
                        space.recoverInterrupted()
                    }
                    if (upgrade && records.any(ChatFileSpace::needsUpgrade) &&
                        !context.getSharedPreferences(UPGRADE_PREFS, 0).getBoolean(id, false)) {
                        scheduleUpgrade(context, job)
                    }
                    val tree = Uri.parse(job.getString("uri"))
                    val targets = ArrayList<Target>()
                    for ((key, value) in receipts.all) {
                        if (key.startsWith(ChatPreviewFiles.PREFIX)) continue
                        val record = JSONObject(value as String)
                        if (record.has("pending") || record.has("localStamp")) continue
                        val thumb = record.optJSONObject("nativeThumb") ?: continue
                        val gen = thumb.getString("generation")
                        val warm = record.has("warmStamp")
                        val path = if (warm) record.getString("path") else thumb.getString("path")
                        val stamp = if (warm) record.getString("warmStamp") else thumb.getString("stamp")
                        if (warm) {
                            val delay = (record.getLong("warmAt") + ChatFileSpace.WARM_MILLIS - System.currentTimeMillis())
                                .coerceIn(0, ChatFileSpace.WARM_MILLIS)
                            expire(context, id, key, gen, delay)
                        }
                        val file = ChatPreviewFiles.localFile(context, tree, path) ?: continue
                        if (ChatPreviewFiles.stamp(file) == stamp) targets.add(Target(id, key, file, gen, stamp, warm))
                    }
                    // One chat thumbnail associated with multiple originals is ambiguous.
                    for (group in targets.groupBy { it.file }.values) group.singleOrNull()?.let {
                        if (arm(context, it)) keep.add(it)
                    }
                }
                synchronized(this) {
                    val iter = directories.values.iterator()
                    while (iter.hasNext()) {
                        val dir = iter.next()
                        dir.targets.entries.removeAll { it.value !in keep }
                        if (dir.targets.isEmpty()) { dir.stopWatching(); iter.remove() }
                    }
                }
                val intent = Intent(context, ChatRecallService::class.java)
                if (keep.isEmpty()) context.stopService(intent)
                else if (!fromService) try { context.startForegroundService(intent) }
                    catch (_: IllegalStateException) { /* On the next foreground launch, promote the existing watchers. */ }
            } } catch (failure: Exception) {
                android.util.Log.w("ChatRecall", "Could not refresh image watchers: ${failure.javaClass.simpleName}")
            } finally { done() }
        }
    }
}

class ChatRecallWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        val id = inputData.getString("job") ?: return Result.failure()
        try {
            val job = SyncStore(ctx).use { it.job(id) } ?: return Result.success()
            val space = ChatRecall.space(ctx, job) ?: return Result.success()
            if (inputData.getBoolean("upgrade", false)) {
                if (space.upgradePreviews { check(!isStopped) }) ChatRecall.scheduleUpgrade(ctx, job, next = true)
                else ChatRecall.upgraded(ctx, id)
            } else {
                val key = inputData.getString("key") ?: return Result.failure()
                val gen = inputData.getString("generation") ?: return Result.failure()
                if (inputData.getBoolean("finishWarm", false)) {
                    space.finishWarm(key, gen) { check(!isStopped) }
                } else if (System.currentTimeMillis() - inputData.getLong("requestedAt", 0) in 0..ChatFileSpace.WARM_MILLIS) {
                    space.recall(key, gen) { check(!isStopped) }
                }
            }
            return Result.success()
        } catch (e: Exception) {
            if (e is SecurityException || e is SyncHttpError && e.status in setOf(401,403,404,410)) return Result.failure()
            return Result.retry()
        }
    }
}

class ChatRecallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        val channel = "chat-image-recall"
        nm.createNotificationChannel(NotificationChannel(channel, mobileText("聊天原图取回", "Retrieve the original chat image"), NotificationManager.IMPORTANCE_LOW))
        val action = PendingIntent.getActivity(this, 0, Intent(this, MobileBackupActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        startForeground(7513, Notification.Builder(this, channel).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(mobileText("聊天原图按需取回", "Retrieve the original chat image as needed")).setContentText(mobileText("读取已匹配的聊天缩略图时，云舱会尝试取回原件", "When reading the matched chat thumbnails, Cloustra attempts to retrieve the original content"))
            .setOngoing(true).setContentIntent(action).build())
        ChatRecall.serviceRunning = true
    }
    override fun onDestroy() { ChatRecall.serviceRunning = false; super.onDestroy() }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ChatRecall.refresh(this, fromService = true)
        return START_STICKY
    }
}

class ChatRecallStartup : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            val pending = goAsync()
            ChatRecall.refresh(context, upgrade = true, done = pending::finish)
        }
    }
}
