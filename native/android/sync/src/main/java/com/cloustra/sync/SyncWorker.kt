package com.cloustra.sync

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.work.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context,params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val id=inputData.getString("job")?:return@withContext Result.failure()
        locks.getOrPut(id){Mutex()}.withLock {
            SyncStore(applicationContext).use { store ->
                val job=store.job(id)?:return@withLock Result.success()
                if(job.optBoolean("paused"))return@withLock Result.success()
                try {
                    val photosOnly = job.optBoolean("photosOnly")
                    val workspaceSession = photosOnly || job.optBoolean("workspaceSession")
                    val backupOnly = MobileDataSources.requiresBackup(job.getString("source")) || job.optBoolean("workspaceSession")
                    if (backupOnly) job.put("mode", "backup")
                    // Workspace backups use bounded batches; Android may forbid background FGS starts.
                    if (!workspaceSession) setForeground(notification(id))
                    job.put("state","正在同步");kotlin.check(store.saveProgress(job)){"任务设置已变化，已停止旧传输"}
                    val home = job.getString("home")
                    val cookie = job.getString("cookie")
                    val checkCurrent = {
                        check(!isStopped) { "同步已暂停" }
                        val current = store.job(id)
                        check(current != null && !current.optBoolean("paused") && current.optLong("controlRevision") == job.optLong("controlRevision")) { "任务设置已变化，已停止旧传输" }
                        val currentCookie = if (workspaceSession) SyncApi.accountCookie(home) else SyncApi.sessionCookie(home)
                        if (cookie.isEmpty() || currentCookie != cookie) {
                            throw SecurityException("工作台登录已变化，请重新开启备份")
                        }
                        MobileDataSources.checkAccess(applicationContext, job)
                    }
                    val api = SyncApi(home, cookie, job.getString("csrf"), checkCurrent)
                    if(job.optString("binding").isEmpty()) {
                        val input=JSONObject().put("requestId",id).put("deviceId",job.getString("deviceId")).put("deviceSecret",job.getString("deviceSecret")).put("name",job.getString("name")).put("platform","android").put("source",MobileDataSources.wireType(job.getString("source"), job.optBoolean("workspaceSession"))).put("mode",job.getString("mode"))
                        if(job.optString("rootId").isNotEmpty())input.put("rootId",job.getString("rootId"))
                        val binding=api.json("files/sync/bindings","POST",input);UUID.fromString(binding.getString("id"));job.put("binding",binding.getString("id"));kotlin.check(store.saveProgress(job)){"任务设置已变化，已停止旧传输"}
                    }
                    val source = MobileDataSources.create(applicationContext, job)
                    val runner = MobileSyncRunner(applicationContext, store, job, api, source, checkCurrent)
                    val more=runner.run();job.put("state",if(more)"已完成一批，等待继续" else "已同步").put("lastSyncAt",System.currentTimeMillis()).remove("error");kotlin.check(store.saveProgress(job)){"任务设置已变化，已停止旧传输"}
                    if(more)enqueueNow(applicationContext,id)
                    Result.success()
                } catch (error: Exception) {
                    if (isStopped) return@withLock Result.failure()
                    job.put("state","需要处理").put("error", error.message?.take(200) ?: "同步未完成")
                    if (error is SecurityException || error is SyncHttpError && error.status in listOf(401,403)) {
                        job.put("paused",true).put("authRequired",true).put("cookie","").put("csrf","")
                    }
                    if (!store.saveProgress(job)) return@withLock Result.success()
                    if (job.optBoolean("paused") || isStopped) Result.failure() else Result.retry()
                }
            }
        }
    }
    private fun notification(id: String): ForegroundInfo {
        val manager=applicationContext.getSystemService(NotificationManager::class.java);manager.createNotificationChannel(NotificationChannel("cloustra-sync","文件备份与同步",NotificationManager.IMPORTANCE_LOW))
        val launch = applicationContext.packageManager.getLaunchIntentForPackage(applicationContext.packageName)
        val notification = Notification.Builder(applicationContext,"cloustra-sync")
            .setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("云舱正在备份或同步")
            .setContentText("点击返回云舱").setOngoing(true).apply {
                if (launch != null) setContentIntent(PendingIntent.getActivity(applicationContext, 0, launch,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            }.build()
        return if(Build.VERSION.SDK_INT>=29)ForegroundInfo(1000+(id.hashCode()and 0x7fffffff)%10000,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)else ForegroundInfo(1000,notification)
    }
    companion object {
        private val locks=ConcurrentHashMap<String,Mutex>()
        private fun constraints(wifi: Boolean, charging: Boolean)=Constraints.Builder().setRequiredNetworkType(if(wifi)NetworkType.UNMETERED else NetworkType.CONNECTED).setRequiresBatteryNotLow(true).setRequiresCharging(charging).build()
        fun schedule(context: Context,id: String,wifi: Boolean){
            val charging = SyncStore(context).use { it.job(id)?.optBoolean("chargingOnly") ?: false }
            val request=PeriodicWorkRequestBuilder<SyncWorker>(15,TimeUnit.MINUTES).setInputData(workDataOf("job" to id)).setConstraints(constraints(wifi, charging)).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("cloustra-periodic-$id",ExistingPeriodicWorkPolicy.UPDATE,request);enqueueNow(context,id,wifi)
        }
        fun enqueueNow(context: Context,id: String,wifi: Boolean?=null){
            val job = SyncStore(context).use { it.job(id) }
            val unmetered = wifi ?: job?.optBoolean("wifiOnly", true) ?: true
            val request=OneTimeWorkRequestBuilder<SyncWorker>().setInputData(workDataOf("job" to id)).setConstraints(constraints(unmetered, job?.optBoolean("chargingOnly") ?: false)).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,15,TimeUnit.SECONDS).build()
            WorkManager.getInstance(context).enqueueUniqueWork("cloustra-now-$id",ExistingWorkPolicy.APPEND_OR_REPLACE,request)
        }
        fun pause(context: Context,id: String){WorkManager.getInstance(context).cancelUniqueWork("cloustra-periodic-$id");WorkManager.getInstance(context).cancelUniqueWork("cloustra-now-$id")}
    }
}

private class MobileSyncRunner(private val context: Context,private val store: SyncStore,private val job: JSONObject,private val api: SyncApi,private val source: SyncSource,private val check: ()->Unit) {
    private val id=job.getString("id")
    private val binding=job.getString("binding")
    private val previews = if (job.optBoolean("workspaceSession") && job.has("migrationApp")) ChatPreviewFiles(context, id) else null
    private var backup=job.getString("mode")=="backup"
    private fun path(suffix: String)=api.path(binding,suffix)
    private fun cache(pending: JSONObject)=File(context.noBackupFilesDir,"sync-staging/${pending.optString("payloadId",JSONObject(pending.getString("manifest")).getString("requestId"))}")
    private fun remember(item: SourceItem, remote: JSONObject, hash: String, stamp: String = item.stamp) {
        val entry = JSONObject().put("key", item.key).put("path", item.path).put("stamp", stamp)
            .put("hash", hash).put("remote", remote)
        if (backup && job.optBoolean("workspaceSession") && job.has("migrationApp"))
            entry.put("backedUpAt", System.currentTimeMillis())
        store.saveEntry(id, item.key, entry)
    }
    private fun stage(item: SourceItem,base: JSONObject?): JSONObject? {
        val (file,manifest)=materialize(context,source,item,UUID.randomUUID().toString()){check()}
        if (previews?.matchesBytes(item.path, manifest.getLong("size"), manifest.getString("sha256")) == true) {
            file.delete()
            return null
        }
        if(base!=null)manifest.put("fileId",base.getString("id")).put("baseRevision",base.getInt("revision"))
        val pending=JSONObject().put("kind","upload").put("key",item.key).put("path",item.path).put("stamp",item.stamp).put("manifest",manifest.toString()).put("commitId",UUID.randomUUID().toString())
        store.pending(id,pending);return pending
    }
    private fun upload(pending: JSONObject,items: List<SourceItem>): JSONObject {
        val manifest=JSONObject(pending.getString("manifest"));var uploadId=manifest.getString("requestId");UUID.fromString(uploadId)
        val commit=JSONObject().put("requestId",pending.getString("commitId"));var result:JSONObject?=null
        try{result=api.json(path("uploads/$uploadId/commit"),"POST",commit)}catch(error:SyncHttpError){if(error.status !in listOf(404,409,410))throw error}
        if(result==null){
            val prepared=try{api.json(path("uploads"),"POST",manifest)}catch(error:SyncHttpError){
                if(error.status!=410)throw error
                pending.put("payloadId",pending.optString("payloadId",uploadId));uploadId=UUID.randomUUID().toString();manifest.put("requestId",uploadId);pending.put("manifest",manifest.toString()).put("commitId",UUID.randomUUID().toString());store.pending(id,pending);commit.put("requestId",pending.getString("commitId"));api.json(path("uploads"),"POST",manifest)
            };UUID.fromString(prepared.getString("uploadId"));val missing=prepared.getJSONArray("missing")
            RandomAccessFile(cache(pending),"r").use{file->for(i in 0 until missing.length()){check();val index=missing.getInt(i);require(index in 0 until manifest.getJSONArray("blocks").length());val length=minOf(BLOCK.toLong(),manifest.getLong("size")-index.toLong()*BLOCK).toInt();val bytes=ByteArray(length);file.seek(index.toLong()*BLOCK);file.readFully(bytes);require(bytes.sha256()==manifest.getJSONArray("blocks").getString(index));api.call(path("uploads/$uploadId/blocks/$index"),"PUT",bytes=bytes)}}
            result=api.json(path("uploads/$uploadId/commit"),"POST",commit)
        }
        val remote=result!!.getJSONObject("file");UUID.fromString(remote.getString("id"));SyncApi.safePath(remote.getString("path"))
        val local=items.firstOrNull{it.key==pending.getString("key")}?:source.scan().firstOrNull{it.path==pending.getString("path")}
        // A host-side conflict copy must not rename a read-only backup source.
        if(local!=null){val moved=if(!backup&&local.path!=remote.getString("path"))source.relocate(local,remote.getString("path"))else local;store.removeEntry(id,pending.getString("key"));remember(moved,remote,manifest.getString("sha256"),pending.getString("stamp"))}
        else store.saveEntry(id,pending.getString("key"),JSONObject().put("key",pending.getString("key")).put("path",pending.getString("path")).put("stamp",pending.getString("stamp")).put("hash",manifest.getString("sha256")).put("remote",remote))
        store.pending(id,null);cache(pending).delete();return remote
    }
    private fun download(remote: JSONObject,previous: SourceItem?): SourceItem {
        val remoteId=remote.getString("id");UUID.fromString(remoteId);SyncApi.safePath(remote.getString("path"));val revision=remote.getInt("revision")
        val manifest=api.json(path("files/$remoteId/manifest?revision=$revision"));require(manifest.getInt("blockBytes")==BLOCK&&manifest.getString("sha256")==remote.getString("sha256"));val size=manifest.getLong("size");require(size in 0..FILE_LIMIT)
        val file=File(context.noBackupFilesDir,"download-$remoteId");val blocks=manifest.getJSONArray("blocks");require(blocks.length()==((size+BLOCK-1)/BLOCK).toInt());val whole=MessageDigest.getInstance("SHA-256")
        RandomAccessFile(file,"rw").use{output->output.setLength(size);for(index in 0 until blocks.length()){
            check();val length=minOf(BLOCK.toLong(),size-index.toLong()*BLOCK).toInt();val old=ByteArray(length);output.seek(index.toLong()*BLOCK);output.readFully(old)
            val bytes=if(old.sha256()==blocks.getString(index))old else api.call(path("files/$remoteId/blocks/$index?revision=$revision"));require(bytes.size==length&&bytes.sha256()==blocks.getString(index));output.seek(index.toLong()*BLOCK);output.write(bytes);output.fd.sync();whole.update(bytes)
        }}
        require(whole.digest().joinToString(""){"%02x".format(it.toInt()and 255)}==manifest.getString("sha256"))
        val installed=source.install(remote,file,previous);remember(installed,remote,manifest.getString("sha256"));file.delete();return installed
    }
    fun run(): Boolean {
        check();var snapshot=api.json(path("state"));require(snapshot.getInt("protocol")==1);backup=snapshot.getString("mode")=="backup"
        require(backup || !(MobileDataSources.requiresBackup(job.getString("source")) || job.optBoolean("workspaceSession"))) { "手机数据备份不能切换为双向同步，请在主机恢复单向备份" }
        job.put("mode",snapshot.getString("mode"));if(!backup)snapshot=api.json(path("snapshot"))
        if(job.optInt("generation")!=snapshot.getInt("generation")){val retained=store.pending(id)?.takeIf{it.getString("kind")=="upload"};if(retained!=null){val manifest=JSONObject(retained.getString("manifest"));retained.put("payloadId",retained.optString("payloadId",manifest.getString("requestId")));manifest.put("requestId",UUID.randomUUID().toString());manifest.remove("fileId");manifest.remove("baseRevision");retained.put("manifest",manifest.toString()).put("commitId",UUID.randomUUID().toString())};store.reset(id,retained);job.put("generation",snapshot.getInt("generation"));kotlin.check(store.saveProgress(job)){"任务设置已变化，已停止旧传输"}}
        store.pending(id)?.let { pending ->
            if (pending.getString("kind") == "upload") {
                val available = source.scan()
                val manifest = JSONObject(pending.getString("manifest"))
                if (backup && (available.none { it.key == pending.getString("key") } ||
                    previews?.matchesBytes(pending.getString("path"), manifest.getLong("size"), manifest.getString("sha256")) == true)) {
                    // A staged item may no longer be in the user's currently authorized source.
                    store.pending(id, null)
                    cache(pending).delete()
                } else upload(pending, available)
            } else {
                // Switching to backup must never replay an older two-way deletion.
                if (!backup) {
                    api.json(path("delete"),"POST",pending.getJSONObject("body"))
                    store.removeEntry(id,pending.getString("key"))
                }
                store.pending(id,null)
            }
            snapshot = api.json(path(if(backup)"state" else "snapshot"))
        }
        var operations=0;val locals=source.scan();val bases=store.entries(id);val remote=mutableMapOf<String,JSONObject>()
        if(!backup){val rows=snapshot.getJSONArray("files");require(snapshot.getBoolean("complete")&&rows.length()<=10000);for(i in 0 until rows.length()){val row=rows.getJSONObject(i);if(row.getString("kind")=="file"){UUID.fromString(row.getString("id"));SyncApi.safePath(row.getString("path"));remote[row.getString("id")]=row}}}
        val removedIds=snapshot.optJSONArray("removedIds");val explicitRemoved=(0 until (removedIds?.length()?:0)).map{removedIds!!.getString(it)}.toSet();val handled=mutableSetOf<String>();val localKeys=locals.map{it.key}.toSet()
        if(!backup){val removed=bases.filter{!localKeys.contains(it.key)&&remote.containsKey(it.value.getJSONObject("remote").getString("id"))};require(removed.size<20||removed.size*2<bases.size){"检测到大量删除，请先在主机文件中心确认，已暂停传播"}}
        for(item in locals){
            check();val base=bases[item.key]?:bases.values.firstOrNull{it.getString("path")==item.path};val previous=base?.getJSONObject("remote");val current=if(backup)previous else previous?.let{remote[it.getString("id")]}
            if(previous!=null)handled.add(previous.getString("id"))
            val changed=base==null||base.getString("stamp")!=item.stamp||base.getString("path")!=item.path
            if(!changed&&current!=null){if(!backup&&(current.getString("sha256")!=base!!.getString("hash")||current.getString("path")!=base.getString("path"))){download(current,item);operations++};if(operations>=20)break;continue}
            if(!backup&&previous!=null&&current==null&&!changed&&explicitRemoved.contains(previous.getString("id"))){source.recycle(item);store.removeEntry(id,item.key);operations++;continue}
            val pending=stage(item,if(backup||current!=null||previous!=null&&explicitRemoved.contains(previous.getString("id")))previous else null) ?: continue
            if(previous==null&&!backup){val same=remote.values.firstOrNull{it.getString("path")==item.path};val manifest=JSONObject(pending.getString("manifest"));if(same!=null&&same.getString("sha256")==manifest.getString("sha256")){remember(item,same,manifest.getString("sha256"));store.pending(id,null);cache(pending).delete();handled.add(same.getString("id"));continue}}
            val saved=upload(pending,locals);handled.add(saved.getString("id"));operations++;if(operations>=20)break
        }
        if(!backup&&operations<20){for((key,base)in bases){val previous=base.getJSONObject("remote");if(localKeys.contains(key)||handled.contains(previous.getString("id")))continue;val current=remote[previous.getString("id")]?:continue
            val body=JSONObject().put("requestId",UUID.randomUUID().toString()).put("fileId",previous.getString("id")).put("baseRevision",previous.getInt("revision"));store.pending(id,JSONObject().put("kind","delete").put("key",key).put("body",body));val result=api.json(path("delete"),"POST",body);store.removeEntry(id,key);store.pending(id,null);handled.add(previous.getString("id"));if(result.optBoolean("conflict"))download(current,null);operations++;if(operations>=20)break
        }}
        if(!backup&&operations<20){val known=store.entries(id).values.map{it.getJSONObject("remote").getString("id")}.toSet();for(row in remote.values){if(handled.contains(row.getString("id"))||known.contains(row.getString("id")))continue;download(row,null);operations++;if(operations>=20)break}}
        api.json(path("ack"),"POST",JSONObject().put("cursor",snapshot.getLong("cursor")).put("generation",snapshot.getInt("generation")))
        return operations>=20
    }
}
