package com.cloustra.workspace

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import androidx.documentfile.provider.DocumentFile
import androidx.work.ForegroundInfo
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import java.io.IOException

class AppRestoreWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        var counts = RestoreCounts()
        return try {
            val session = PhoneDevice(applicationContext).session()
            check(session.key == inputData.getString("owner")) { mobileText("请用原云舱帐号登录同一台主机，再恢复。", "Log in to the same Host using your Cloustra account, and then restore it.") }
            val uri = Uri.parse(requireNotNull(inputData.getString("tree")))
            val resolver = applicationContext.contentResolver
            check(resolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission && it.isWritePermission }) { mobileText("请重新选择恢复目录。", "Please select the recovery directory again.") }
            val tree = DocumentFile.fromTreeUri(applicationContext, uri) ?: error(mobileText("恢复目录不可用。", "The restore directory is unavailable."))
            val checkActive = {
                check(!isStopped && WorkspaceTarget.selected(applicationContext) == session.home &&
                    SyncApi.accountCookie(session.home) == session.cookie) { "任务已停止或帐号、主机已切换。" }
            }
            setForegroundAsync(notification()).get()
            val library = AppMigrationLibrary(session.api, session.account)
            val job = AppFileRestore(applicationContext, library, checkActive) {
                counts = it
                setProgressAsync(workDataOf("message" to it.description()))
            }
            counts = job.run(inputData.getString("source"), tree)
            Result.success(workDataOf("message" to counts.description()))
        } catch (e: Exception) {
            if (!isStopped && runAttemptCount < 4 && (e is IOException || e is SyncHttpError && e.status in 500..599)) Result.retry()
            else Result.failure(workDataOf("message" to (counts.description() + "。 " + (e.message ?: "恢复中断，请重试。")).take(480)))
        }
    }

    private fun notification(): ForegroundInfo {
        val ctx = applicationContext
        val channel = "cloustra-app-restore"
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(channel, "手机换机恢复", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, AppRestoreActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notice = Notification.Builder(ctx, channel).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("云舱正在恢复手机文件").setContentText("点此查看恢复进度").setContentIntent(open).setOngoing(true).build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(84102, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(84102, notice)
    }
}
