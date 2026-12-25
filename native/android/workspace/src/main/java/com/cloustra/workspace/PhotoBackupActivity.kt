package com.cloustra.workspace

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.widget.TextView
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import com.cloustra.sync.SyncStore
import com.cloustra.sync.SyncWorker
import java.security.SecureRandom
import java.text.DateFormat
import java.util.Date
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

class PhotoBackupActivity : NativeWorkspaceActivity() {
    private class Session(val account: String, val host: String, val sessionId: String, val cookie: String)
    private enum class Action { STATUS, ENABLE, PAUSE, CHECK }

    // Serialize setting changes across Activity recreation and permission dialogs.
    companion object {
        private val settings = Executors.newSingleThreadExecutor()
        private val localAccess = Executors.newSingleThreadExecutor()
    }
    private val home by lazy { WorkspaceTarget.requireHome(this) }
    private val handler = Handler(Looper.getMainLooper())
    private var owner: Session? = null
    private var enabled = false
    private var busy = false
    private var permissionOwner: Session? = null
    private var grantedOwner: Session? = null
    private lateinit var toggle: TextView
    private lateinit var checkNow: TextView
    private lateinit var status: TextView
    private lateinit var message: TextView
    private val refresh = object : Runnable {
        override fun run() {
            if (!busy && owner != null) runAction(Action.STATUS)
            handler.postDelayed(this, 5000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val ui = BackupUi(this)
        val layout = ui.page(mobileText("照片自动备份", "Automatic photo backup"), mobileText("返回工作台", "Back to workspace"))
        val summary = ui.panel()
        ui.pad(summary, 16, 16, 16, 16)
        ui.add(summary, ui.label(mobileText("在非计费网络下，将获准读取的照片单向备份到当前主机的文件中心。删除手机中的照片会保留主机副本。", "In non-billing networks, photos that are permitted to be read can be backed up unilaterally to the current host's file center. Deleting photos from the phone will still retain a copy on the host."), 15))
        status = ui.label(mobileText("正在检查工作台登录…", "Checking login to the workbench…"), 14, ui.muted)
        ui.add(summary, status, 10)
        ui.add(layout, summary)
        toggle = ui.button("", true) {
            when {
                owner == null -> runAction(Action.STATUS, verify = true)
                enabled -> runAction(Action.PAUSE)
                hasPermission() -> runAction(Action.ENABLE)
                else -> askPermission()
            }
        }
        ui.add(layout, toggle, 16)
        checkNow = ui.button(mobileText("立即检查新照片", "Check the new photos now")) { runAction(Action.CHECK) }
        ui.add(layout, checkNow, 8)
        if (Build.VERSION.SDK_INT >= 30) ui.add(layout, ui.button(mobileText("照片节省空间 · 离线预览", "Photos save space · Offline preview")) {
            localAccess.execute {
                val id = runCatching { PhotoSaver.offlineId(this@PhotoBackupActivity) }.getOrNull()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (id == null) message.text = mobileText("请用原帐号登录并开启一次照片自动备份。", "Log in with your original account and enable automatic photo backup once.")
                    else startActivity(Intent(this@PhotoBackupActivity, PhotoSaverActivity::class.java).putExtra("tierJobId",id))
                }
            }
        }, 8)
        message = ui.label("", 14, ui.muted)
        ui.add(layout, message, 10)
    }

    private fun hasPermission(): Boolean {
        val permission = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES else Manifest.permission.READ_EXTERNAL_STORAGE
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED ||
            (Build.VERSION.SDK_INT >= 34 && checkSelfPermission(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED)
    }

    private fun askPermission() {
        permissionOwner = owner
        val permissions = when {
            Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
            Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
            else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        requestPermissions(permissions, 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode != 1) return
        val requested = permissionOwner
        permissionOwner = null
        when {
            !hasPermission() -> message.text = mobileText("没有照片读取权限。请重新开启，或在系统设置中允许此应用读取照片。", "No permission to read photos. Please restart the application, or allow this app to read photos in the system settings.")
            requested == null -> message.text = mobileText("照片权限已授予，请再次确认开启。", "Photo permissions have been granted. Please confirm the activation again.")
            else -> { grantedOwner = requested; continueGrant() }
        }
    }

    private fun continueGrant() {
        val requested = grantedOwner ?: return
        if (busy) return
        grantedOwner = null
        if (owner?.cookie == requested.cookie && owner?.host == requested.host) runAction(Action.ENABLE)
        else message.text = mobileText("帐号状态已变化，请再次确认开启照片备份。", "The account status has changed. Please confirm to enable photo backup again.")
    }

    private fun readSession(cookie: String): Session {
        val data = SyncApi(home, cookie, "").json("account/session")
        val account = data.getJSONObject("account")
        val host = data.getString("hostId")
        WorkspaceTarget.requireOwner(this, home, data)
        return Session(account.getString("id"), host, data.getJSONObject("session").getString("id"), cookie)
    }

    private fun findJob(store: SyncStore, session: Session) = store.jobs().firstOrNull {
        it.optBoolean("photosOnly") && it.optString("source") == "photos" && it.optString("home") == home &&
            it.optString("accountId") == session.account && it.optString("hostId") == session.host
    }

    private fun newJob(session: Session): JSONObject {
        val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }
        return JSONObject().put("id", UUID.randomUUID().toString()).put("deviceId", UUID.randomUUID().toString())
            .put("deviceSecret", Base64.encodeToString(secret, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))
            .put("home", home).put("accountId", session.account).put("hostId", session.host)
            .put("source", "photos").put("photosOnly", true).put("mode", "backup").put("wifiOnly", true)
            .put("name", "${Build.MODEL} 照片").put("uri", "").put("rootId", "")
    }

    private fun enable(store: SyncStore, session: Session, job: JSONObject?) {
        check(hasPermission()) { mobileText("请先允许应用访问照片。", "Please allow the application to access the photos.") }
        val csrf = SyncApi.credentials(home, session.cookie)
        val target = job ?: newJob(session)
        var binding = target.optString("binding")
        if (job != null && job.optString("sessionId") != session.sessionId) {
            val api = SyncApi(home, session.cookie, csrf)
            val requestId = UUID.nameUUIDFromBytes(("photo-rebind:" + job.getString("id") + ":" + session.sessionId).toByteArray())
            val proof = JSONObject().put("requestId", requestId.toString()).put("deviceId", job.getString("deviceId"))
                .put("deviceSecret", job.getString("deviceSecret"))
            binding = if (binding.isNotEmpty()) api.json(api.path(binding, "rebind"), "POST", proof).getString("id")
                else try { api.json("files/sync/recover", "POST", proof).getString("id") }
                catch (error: SyncHttpError) { if (error.status != 404) throw error; "" }
        }
        check(SyncApi.accountCookie(home) == session.cookie && hasPermission()) { mobileText("登录或照片权限已变化，请重新确认。", "The login or photo permissions have changed. Please reconfirm.") }
        val start: (JSONObject) -> Unit = {
            it.put("cookie", session.cookie).put("csrf", csrf).put("sessionId", session.sessionId)
                .put("paused", false).put("authRequired", false).put("state", "等待系统调度").remove("error")
            if (binding.isNotEmpty()) it.put("binding", binding)
        }
        val id = target.getString("id")
        if (job == null) { start(target); store.saveJob(target) }
        else checkNotNull(store.updateJob(id, start))
        SyncWorker.schedule(this, id, true)
    }

    private fun pause(store: SyncStore, job: JSONObject, reason: String, needsAuth: Boolean = false) {
        val id = job.getString("id")
        store.updateJob(id) {
            it.put("paused", true).put("authRequired", needsAuth).put("state", reason)
                .put("cookie", "").put("csrf", "").remove("error")
        }
        SyncWorker.pause(this, id)
    }

    private fun runAction(action: Action, verify: Boolean = false) {
        if (busy) return
        busy = true
        toggle.isEnabled = false
        checkNow.isEnabled = false
        if (action != Action.STATUS) message.text = ""
        val previous = owner
        settings.execute {
            val result = runCatching {
                val cookie = SyncApi.accountCookie(home) ?: error(mobileText("请返回工作台登录后再开启照片备份。", "Please return to the workbench and log in before enabling photo backup."))
                val session = if (verify || previous == null || previous.cookie != cookie || action != Action.STATUS) readSession(cookie) else previous
                if (action != Action.STATUS) check(previous != null && previous.account == session.account && previous.host == session.host && previous.cookie == cookie) {
                    mobileText("工作台帐号已变化，请重新确认后再操作。", "The workbench account has changed. Please reconfirm before proceeding.")
                }
                SyncStore(this).use { store ->
                    val job = findJob(store, session)
                    val active = job != null && !job.optBoolean("paused")
                    if (active && (job!!.optString("cookie") != cookie || !hasPermission())) {
                        pause(store, job, mobileText("照片或帐号授权已变化，请重新开启", "Photo or account authorization has changed. Please restart"), true)
                    }
                    when (action) {
                        Action.ENABLE -> enable(store, session, findJob(store, session))
                        Action.PAUSE -> job?.let { pause(store, it, mobileText("已暂停", "Paused")) }
                        Action.CHECK -> {
                            val current = findJob(store, session)
                            check(current != null && !current.optBoolean("paused")) { mobileText("请先开启照片备份。", "Please enable photo backup first.") }
                            SyncWorker.enqueueNow(this, current.getString("id"), true)
                        }
                        Action.STATUS -> Unit
                    }
                    val current = findJob(store, session)
                    if (current != null && Build.VERSION.SDK_INT >= 30) PhotoSaver.markVerified(this,current.getString("id"),cookie)
                    val count = current?.let { store.entryCount(it.getString("id")) } ?: 0
                    val last = current?.optLong("lastSyncAt") ?: 0
                    val time = if (last > 0) DateFormat.getDateTimeInstance(DateFormat.DEFAULT, DateFormat.DEFAULT, if (MobileLanguage.english) java.util.Locale.ENGLISH else java.util.Locale.SIMPLIFIED_CHINESE).format(Date(last)) else mobileText("尚未完成", "Not completed yet")
                    val label = if (current == null) mobileText("未开启", "Off") else backupStatus(current.optString("state")) + mobileText("\n已备份照片 ", "\nPhotos backed up: ") + count +
                        mobileText(" 张\n最近成功检查：", "\nLast successful check: ") + time + mobileText("\n文件中心 → ", "\nFile Center → ") + current.getString("name") +
                        current.optString("error").takeIf { it.isNotBlank() }?.let { "\n" + backupStatus(it) }.orEmpty()
                    Triple(session, current != null && !current.optBoolean("paused"), label)
                }
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                busy = false
                result.onSuccess { (session, active, text) ->
                    owner = session; enabled = active; status.text = text
                    if (action == Action.CHECK) message.text = mobileText("已安排检查，等待系统调度。", "Inspection has been scheduled. Waiting for system scheduling.")
                }.onFailure { error ->
                    owner = null; enabled = false
                    status.text = error.message ?: mobileText("暂时无法读取备份状态，请重试。", "Unable to read the backup status for now. Please try again.")
                }
                toggle.text = when { owner == null -> mobileText("重新检查工作台登录", "Recheck the workbench login"); enabled -> mobileText("暂停照片备份", "Pause photo backup"); else -> mobileText("开启照片自动备份", "Enable Automatic Photo Backup") }
                toggle.isEnabled = true
                checkNow.isEnabled = enabled
                continueGrant()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        runAction(Action.STATUS, verify = true)
        handler.postDelayed(refresh, 5000)
    }
    override fun onPause() { handler.removeCallbacks(refresh); super.onPause() }
}
