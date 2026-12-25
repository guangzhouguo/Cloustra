package com.cloustra.workspace

import android.content.Context
import android.net.Uri
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

class ChatSpaceWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val ctx = applicationContext
        val id = inputData.getString("job") ?: return@withContext Result.failure()
        val token = inputData.getString("consent") ?: return@withContext Result.failure()
        val settings = prefs(ctx)
        fun allowed() = !isStopped && settings.getString(id, "") == token
        if (!allowed()) return@withContext Result.success()
        try {
            val job = SyncStore(ctx).use { it.job(id) } ?: return@withContext Result.success()
            if (job.optBoolean("paused") || job.optBoolean("authRequired") || !job.optBoolean("workspaceSession") ||
                job.optString("mode") != "backup" || !token.startsWith(job.getString("sessionId") + "/") ||
                SyncApi.accountCookie(job.getString("home")) != job.optString("cookie")) return@withContext Result.success()
            val app = MigrationApp.valueOf(job.getString("migrationApp"))
            val session = PhoneDevice(ctx).session()
            val space = ChatFileSpace(ctx, session, app, Uri.parse(job.getString("uri")))
            check(space.jobId == id && space.writable()) { mobileText("请重新授权原备份目录。", "Please reauthorize the original backup directory.") }
            val now = System.currentTimeMillis()
            val files = space.list().local.filter { space.due(it, now) }.sortedBy { it.key }
            // A changed file or unavailable archive must not hold up every later file.
            val after = settings.getString("after/$id", "").orEmpty()
            val ordered = files.dropWhile { it.key <= after } + files.takeWhile { it.key <= after }
            val batch = ordered.take(8)
            var completed = 0
            var failed = 0
            for (f in batch) {
                if (!allowed()) return@withContext Result.success()
                runCatching { space.release(f) {
                    check(allowed() && space.due(f, System.currentTimeMillis())) { mobileText("自动释放已取消，或文件仍在保留期内。", "Automatic release has been canceled, or the file is still within the retention period.") }
                } }.onSuccess { completed++ }.onFailure { failed++ }
                if (allowed()) settings.edit().putString("after/$id", f.key).apply()
            }
            if (allowed()) {
                val stamp = android.text.format.DateFormat.format("MM-dd HH:mm", System.currentTimeMillis())
                val status = if (failed > 0) "$stamp · 已释放 $completed 个，$failed 个待重试"
                    else if (completed > 0) "$stamp · 已释放 $completed 个" else "$stamp · 已检查，目前没有到期文件"
                settings.edit().putString("status/$id", status).apply()
                if (files.size > batch.size && completed > 0) {
                    val request = OneTimeWorkRequestBuilder<ChatSpaceWorker>().setConstraints(constraints(job))
                        .setInputData(workDataOf("job" to id, "consent" to token)).build()
                    WorkManager.getInstance(ctx).enqueueUniqueWork("chat-space-next-$id", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
                }
            }
            if (failed == batch.size && failed > 0 && runAttemptCount < 2 && allowed()) Result.retry() else Result.success()
        } catch (failure: Exception) {
            if (allowed()) settings.edit().putString("status/$id", failure.message?.take(160) ?: "等待下次检查").apply()
            if (allowed() && runAttemptCount < 2) Result.retry() else Result.success()
        }
    }

    companion object {
        private fun prefs(ctx: Context) = ctx.getSharedPreferences("chat-space-auto", Context.MODE_PRIVATE)
        private fun constraints(job: JSONObject) = Constraints.Builder()
            .setRequiredNetworkType(if (job.optBoolean("wifiOnly", true)) NetworkType.UNMETERED else NetworkType.CONNECTED)
            .setRequiresBatteryNotLow(true).setRequiresCharging(job.optBoolean("chargingOnly")).build()
        fun enabled(ctx: Context, id: String) = prefs(ctx).contains(id)
        fun status(ctx: Context, id: String) = prefs(ctx).getString("status/$id", "").orEmpty()
        fun checkNow(ctx: Context, id: String) {
            val token = prefs(ctx).getString(id, null) ?: return
            val job = SyncStore(ctx).use { it.job(id) } ?: return
            val request = OneTimeWorkRequestBuilder<ChatSpaceWorker>().setConstraints(constraints(job))
                .setInputData(workDataOf("job" to id, "consent" to token)).build()
            WorkManager.getInstance(ctx).enqueueUniqueWork("chat-space-check-$id", ExistingWorkPolicy.KEEP, request)
        }
        fun enable(ctx: Context, job: JSONObject) {
            val id = job.getString("id")
            val token = job.getString("sessionId") + "/" + UUID.randomUUID()
            check(prefs(ctx).edit().putString(id, token).remove("status/$id").commit())
            val request = PeriodicWorkRequestBuilder<ChatSpaceWorker>(6, TimeUnit.HOURS).setConstraints(constraints(job))
                .setInputData(workDataOf("job" to id, "consent" to token)).build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("chat-space-$id", ExistingPeriodicWorkPolicy.UPDATE, request)
        }
        fun disable(ctx: Context, id: String) {
            check(prefs(ctx).edit().remove(id).remove("status/$id").remove("after/$id").commit())
            WorkManager.getInstance(ctx).apply {
                cancelUniqueWork("chat-space-$id")
                cancelUniqueWork("chat-space-next-$id")
                cancelUniqueWork("chat-space-check-$id")
            }
        }
    }
}
