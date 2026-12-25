package com.cloustra.workspace

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.SystemClock
import android.provider.DocumentsContract
import android.provider.Settings
import android.os.Looper
import android.util.Base64
import android.app.Dialog
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.documentfile.provider.DocumentFile
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import com.cloustra.sync.SyncStore
import com.cloustra.sync.SyncWorker
import java.security.SecureRandom
import android.text.format.DateFormat
import android.text.format.DateUtils
import java.util.Date
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

/** The workbench's existing account is the only authority for these local backup jobs. */
class MobileBackupActivity : NativeWorkspaceActivity() {
    private data class Session(val account: String, val host: String, val sessionId: String, val cookie: String)
    private data class Source(val id: String, val title: String, val detail: String, val icon: Int, val tone: BackupTone)
    private enum class Action { STATUS, ENABLE, PAUSE, CHECK, SETTINGS }
    private data class Request(
        val action: Action, val source: String = "", val uri: String = "",
        val wifiOnly: Boolean = true, val chargingOnly: Boolean = false, val app: MigrationApp? = null,
        val chatPicker: Boolean = false
    )
    private data class Snapshot(val session: Session, val jobs: List<BackupSourceState>)

    companion object {
        // Survives Activity recreation, so permission dialogs cannot race setting writes.
        private val settings = Executors.newSingleThreadExecutor()
        private const val DATA_PERMISSION = 201
        private const val FOLDER_PERMISSION = 202
        private const val QQ_TAP_SETTINGS = 203
        private val sources = listOf(
            Source("videos", "视频", "备份相册中已授权的视频。", R.drawable.backup_video, BackupTone.BLUE),
            Source("audio", "音频与录音", "备份系统媒体库中的音频。应用内的录音可先导出到备份目录。", R.drawable.backup_audio, BackupTone.VIOLET),
            Source("contacts", "通讯录", "联系人会导出为 VCF 文件，可在新手机导入。", R.drawable.backup_contacts, BackupTone.GOLD),
            Source("calendar", "日历", "日历事件会导出为 ICS 文件，可在新手机导入。", R.drawable.backup_calendar, BackupTone.ROSE)
        )
    }

    private val home by lazy { WorkspaceTarget.requireHome(this) }
    private val handler = Handler(Looper.getMainLooper())
    private var qqSettingsReturned = false
    private var qqServiceDeadline = 0L
    private val continueQqBackup = object : Runnable {
        override fun run() {
            if (PhoneTapService.connected != null || SystemClock.uptimeMillis() >= qqServiceDeadline) {
                startQqBackup(offerSettings = false)
            } else handler.postDelayed(this, 200)
        }
    }
    private var owner: Session? = null
    private var busy = false
    private var permissionRequest: Pair<Session, Request>? = null
    private var grantedRequest: Pair<Session, Request>? = null
    private lateinit var ui: BackupUi
    private lateinit var overview: BackupOverview
    private lateinit var message: TextView
    private lateinit var apps: LinearLayout
    private lateinit var dataRows: LinearLayout
    private var wifiOnly = true
    private var chargingOnly = false
    private var jobs = emptyList<BackupSourceState>()
    private var showingJobsFor: Session? = null
    private var rendered = false
    private val dialogs = mutableSetOf<Dialog>()
    private var pendingTap: Pair<Session, () -> Unit>? = null
    private val refresh = object : Runnable {
        override fun run() {
            if (!busy && owner != null) runAction(Request(Action.STATUS))
            handler.postDelayed(this, 5000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        wifiOnly = savedInstanceState?.getBoolean("wifiOnly", true) ?: true
        chargingOnly = savedInstanceState?.getBoolean("chargingOnly", false) ?: false
        ui = BackupUi(this)
        val body = ui.page(mobileText("手机数据备份", "Phone backup"), mobileText("返回工作台", "Back to workspace"), R.drawable.backup_settings, mobileText("备份设置", "Backup settings"), ::showSettings)
        overview = BackupOverview(ui)
        ui.add(body, overview.view)
        message = ui.label("", 14, ui.ink).apply {
            background = ui.shape(ui.toneSurface(BackupTone.GOLD), 12)
            ui.pad(this, 13, 10, 13, 10)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
        }
        ui.add(body, message, 10)
        ui.section(body, mobileText("应用备份", "Application Backup"))
        apps = ui.horizontal()
        ui.add(body, apps)
        val migration = ui.panel()
        ui.row(migration, mobileText("备份 QQ 聊天记录", "Backup QQ chat records"), R.drawable.backup_qq, MigrationApp.QQ.tone,
            mobileText("云舱打开 QQ 的电脑备份，由你确认要备份的聊天", "Cloustra opens the QQ computer backup. You need to confirm which chats you want to backup")) { startQqBackup() }
        ui.row(migration, mobileText("换机恢复", "Device Replacement and Recovery"), R.drawable.backup_restore, BackupTone.PINE, mobileText("取回旧手机的微信和 QQ 文件", "Retrieve files from the old mobile phone, including WeChat and QQ messages")) {
            startActivity(Intent(this, AppRestoreActivity::class.java))
        }
        ui.add(body, migration, 8)
        ui.section(body, mobileText("手机数据", "Mobile phone data"))
        dataRows = ui.panel()
        ui.add(body, dataRows)
        render(emptyList(), checking = true)
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putBoolean("wifiOnly", wifiOnly)
        state.putBoolean("chargingOnly", chargingOnly)
    }

    private fun notice(text: String) {
        message.text = text
        message.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
    }

    private fun startQqBackup(offerSettings: Boolean = true) {
        val launch = packageManager.getLaunchIntentForPackage(MigrationApp.QQ.packageId)
        if (launch == null) { notice(mobileText("请先在手机上安装 QQ。", "Please install QQ on your mobile phone first.")); return }
        val service = PhoneTapService.connected
        if (service != null) {
            runCatching {
                service.armQqBackup()
                startActivity(launch)
            }.onFailure { service.cancel(); notice(mobileText("无法操作 QQ，请解锁手机后重试。", "Unable to operate QQ. Please unlock your phone and try again.")) }
        } else if (offerSettings) {
            sheet(mobileText("开启点屏辅助", "Enable Pointing Assistance"), mobileText("请在系统无障碍设置中开启「云舱 · 确认后点屏」，然后返回。云舱会帮你打开 QQ 的电脑备份。", "Please enable \"Cloustra · Confirm and Tap Screen\" in the accessibility settings of the system, then return. Cloustra will help you open the QQ computer backup.")) { dialog, body ->
                ui.add(body, ui.button(mobileText("去开启", "Go and turn it on"), true) {
                    dialog.dismiss()
                    runCatching { startActivityForResult(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS), QQ_TAP_SETTINGS) }
                        .onFailure { notice(mobileText("请在系统无障碍设置中开启「云舱 · 确认后点屏」。", "Please enable \"Cloustra · Confirmed Pointing\" in the accessibility settings of the system.")) }
                })
            }
        } else notice(mobileText("点屏辅助尚未连接。开启「云舱 · 确认后点屏」后可再次备份。", "The screen pointer assistance is not connected. You can try backing up again after enabling \"Cloustra · Confirmed Screen Pointer\"."))
    }

    private fun sheet(title: String, hint: String = "", content: (Dialog, LinearLayout) -> Unit) {
        val dialog = ui.sheet(title, hint, content)
        dialogs.add(dialog)
        dialog.setOnDismissListener { dialogs.remove(dialog) }
    }

    /** A tap during the periodic status read still runs once, under the same account. */
    private fun whenReady(action: () -> Unit) {
        val session = owner
        if (session == null) {
            notice(if (busy) mobileText("正在检查工作台登录，请稍候。", "Checking login to the workbench, please wait.") else mobileText("请先登录工作台，再到备份设置中重新检查连接。", "Please log in to the workbench first, and then re-check the connection in the backup settings."))
        } else if (busy) {
            if (pendingTap == null) pendingTap = session to action
        } else action()
    }

    private fun permissions(source: String) = MobileBackupAccess.permissions(source, Build.VERSION.SDK_INT).toTypedArray()

    private fun hasPermission(source: String, uri: String): Boolean {
        val grants = permissions(source).filter { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }.toSet()
        val folderRead = source == "folder" && contentResolver.persistedUriPermissions.any { it.uri.toString() == uri && it.isReadPermission }
        return MobileBackupAccess.permits(source, Build.VERSION.SDK_INT, grants, folderRead)
    }

    private fun requestEnable(source: String, uri: String = "", job: BackupSourceState? = null) {
        val session = owner ?: return
        val request = Request(Action.ENABLE, source, uri, job?.wifiOnly ?: wifiOnly,
            job?.chargingOnly ?: chargingOnly, job?.app)
        when {
            hasPermission(source, uri) -> runAction(request)
            source == "folder" -> {
                notice(mobileText("请重新选择原备份目录以恢复读取权限。", "Please reselect the original backup directory to restore read access."))
                chooseFolder(request.app, request.app?.isChatTree(Uri.parse(uri)) == true)
            }
            else -> { permissionRequest = session to request; requestPermissions(permissions(source), DATA_PERMISSION) }
        }
    }

    private fun chooseFolder(app: MigrationApp? = null, chatPicker: Boolean = false) {
        val session = owner ?: return
        permissionRequest = session to Request(Action.ENABLE, "folder", wifiOnly = wifiOnly, chargingOnly = chargingOnly,
            app = app, chatPicker = chatPicker)
        val picker = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        if (app != null) {
            val path = when {
                chatPicker -> app.chatRoot
                app == MigrationApp.WECHAT -> "Download/WeiXin"
                else -> "Download/QQ"
            }
            picker.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:$path"))
        }
        startActivityForResult(picker, FOLDER_PERMISSION)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode != DATA_PERMISSION) return
        val requested = permissionRequest
        permissionRequest = null
        if (requested == null) { notice(mobileText("权限选择已结束，请再次确认开启备份。", "Permission selection has been completed. Please confirm to enable backup again.")); return }
        if (!hasPermission(requested.second.source, requested.second.uri)) {
            notice(mobileText("未取得读取权限，未开启该来源。可再次开启或到系统设置中授权。", "No read permission has been obtained. The source is not enabled. You can enable it again or go to system settings to grant permissions."))
            return
        }
        grantedRequest = requested
        continueGrant()
    }

    @Deprecated("Activity result compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == QQ_TAP_SETTINGS) { qqSettingsReturned = true; return }
        if (requestCode != FOLDER_PERMISSION) return
        val requested = permissionRequest
        permissionRequest = null
        if (resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        runCatching {
            check(requested != null) { mobileText("请重新选择备份目录。", "Please select a backup directory again.") }
            if (requested.second.chatPicker) {
                val app = checkNotNull(requested.second.app)
                require(app.isChatTree(uri)) { mobileText("请选择${app.displayName}的 ${app.chatRoot} 目录，然后开启聊天文件备份。", "Please select the ${app.chatRoot} directory of ${app.displayName}, and then start the chat file backup.") }
            }
            check(data.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0) { mobileText("所选目录未提供读取授权。", "The selected directory does not have read permissions.") }
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            grantedRequest = requested.first to requested.second.copy(uri = uri.toString())
            continueGrant()
        }.onFailure { notice(it.message ?: mobileText("无法保留此目录的读取权限，请选择其他目录。", "Unable to retain the read permission for this directory. Please select another directory.")) }
    }

    private fun continueGrant() {
        val requested = grantedRequest ?: return
        if (busy) return
        grantedRequest = null
        if (owner == requested.first && SyncApi.accountCookie(home) == requested.first.cookie) runAction(requested.second)
        else notice(mobileText("工作台帐号已变化，请重新确认要备份的来源。", "The workbench account has changed. Please reconfirm the source to be backed up."))
    }

    private fun readSession(cookie: String): Session {
        val data = SyncApi(home, cookie, "").json("account/session")
        val account = data.getJSONObject("account")
        val host = data.getString("hostId")
        WorkspaceTarget.requireOwner(this, home, data)
        return Session(account.getString("id"), host, data.getJSONObject("session").getString("id"), cookie)
    }

    private fun ownJobs(store: SyncStore, session: Session) = store.jobs().filter {
        (it.optBoolean("workspaceSession") || it.optBoolean("photosOnly")) && it.optString("home") == home &&
            it.optString("accountId") == session.account && it.optString("hostId") == session.host
    }

    private fun findJob(store: SyncStore, session: Session, request: Request) = ownJobs(store, session).firstOrNull {
        it.optString("source") == request.source && (request.source != "folder" || it.optString("uri") == request.uri)
    }

    private fun newJob(session: Session, request: Request): JSONObject {
        val label = if (request.source == "folder") {
            val uri = Uri.parse(request.uri)
            val folder = DocumentFile.fromTreeUri(this, uri)
            check(folder?.isDirectory == true && folder.canRead()) { "无法读取所选目录，请重新授权。" }
            if (request.app?.isChatTree(uri) == true) "聊天文件" else folder.name ?: "文件夹"
        } else sources.first { it.id == request.source }.title
        val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }
        return JSONObject().put("id", UUID.randomUUID().toString()).put("deviceId", UUID.randomUUID().toString())
            .put("deviceSecret", Base64.encodeToString(secret, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))
            .put("home", home).put("accountId", session.account).put("hostId", session.host)
            .put("source", request.source).put("workspaceSession", true).put("mode", "backup")
            .put("wifiOnly", request.wifiOnly).put("chargingOnly", request.chargingOnly)
            .put("name", listOfNotNull(Build.MODEL, request.app?.label, label).joinToString(" · ").take(180))
            .put("uri", request.uri).put("rootId", "").apply { request.app?.let { put("migrationApp", it.name) } }
    }

    private fun enable(store: SyncStore, session: Session, request: Request, job: JSONObject?) {
        check(hasPermission(request.source, request.uri)) { mobileText("读取授权已变化，请重新开启此来源。", "The read authorization has changed. Please restart this source.") }
        val csrf = SyncApi.credentials(home, session.cookie)
        val target = job ?: newJob(session, request)
        val api = SyncApi(home, session.cookie, csrf) {
            check(SyncApi.accountCookie(home) == session.cookie) { mobileText("工作台帐号已变化，请重新登录。", "The workbench account has changed. Please log in again.") }
        }
        var rootId = target.optString("rootId")
        if (request.app != null) {
            check(target.optString("migrationApp") == request.app.name) { mobileText("这个目录已用于另一个备份来源，请选择该应用的专用目录。", "This directory has been used for another backup source. Please select a dedicated directory for this application.") }
            if (rootId.isEmpty()) {
                // Keep the stable source ID if the connection is interrupted during remote folder creation.
                if (job == null) store.saveJob(target.put("paused", true).put("state", "等待创建换机目录"))
                rootId = AppMigrationLibrary(api, session.account).prepareSource(request.app, target.getString("name"), target.getString("id"))
            }
        }
        var binding = target.optString("binding")
        if (job != null && job.optString("sessionId") != session.sessionId) {
            val requestId = UUID.nameUUIDFromBytes(("mobile-rebind:" + job.getString("id") + ":" + session.sessionId).toByteArray())
            val proof = JSONObject().put("requestId", requestId.toString()).put("deviceId", job.getString("deviceId"))
                .put("deviceSecret", job.getString("deviceSecret"))
            binding = if (binding.isNotEmpty()) api.json(api.path(binding, "rebind"), "POST", proof).getString("id")
            else try { api.json("files/sync/recover", "POST", proof).getString("id") }
            catch (error: SyncHttpError) { if (error.status != 404) throw error; "" }
        }
        check(SyncApi.accountCookie(home) == session.cookie && hasPermission(request.source, request.uri)) { mobileText("登录或读取权限已变化，请重新确认。", "Login or read permissions have changed. Please reconfirm.") }
        val start: (JSONObject) -> Unit = {
            it.put("cookie", session.cookie).put("csrf", csrf).put("sessionId", session.sessionId)
                .put("paused", false).put("authRequired", false).put("state", "等待系统调度").remove("error")
            if (binding.isNotEmpty()) it.put("binding", binding)
            if (rootId.isNotEmpty()) it.put("rootId", rootId)
        }
        val id = target.getString("id")
        if (job != null && job.optString("sessionId") != session.sessionId && ChatSpaceWorker.enabled(this, id))
            ChatSpaceWorker.disable(this, id)
        if (job == null) { start(target); store.saveJob(target) } else checkNotNull(store.updateJob(id, start))
        SyncWorker.schedule(this, id, target.optBoolean("wifiOnly", true))
    }

    private fun pause(store: SyncStore, job: JSONObject, reason: String, authRequired: Boolean = false) {
        val id = job.getString("id")
        store.updateJob(id) {
            it.put("paused", true).put("authRequired", authRequired).put("state", reason)
                .put("cookie", "").put("csrf", "").remove("error")
        }
        SyncWorker.pause(this, id)
        if (ChatSpaceWorker.enabled(this, id)) ChatSpaceWorker.disable(this, id)
    }

    private fun runAction(request: Request, verify: Boolean = false) {
        if (busy) return
        busy = true
        val previous = owner
        if (request.action != Action.STATUS) notice(mobileText("正在处理…", "Processing…"))
        settings.execute {
            val result = runCatching {
                val cookie = SyncApi.accountCookie(home) ?: error(mobileText("请返回工作台登录后开启备份。", "Please return to the workbench and enable backup after logging in."))
                val session = if (verify || previous == null || previous.cookie != cookie || request.action != Action.STATUS)
                    readSession(cookie) else previous
                if (request.action != Action.STATUS) check(previous == session) { mobileText("工作台帐号已变化，请重新确认后再操作。", "The workbench account has changed. Please reconfirm before proceeding.") }
                SyncStore(this).use { store ->
                    for (candidate in store.jobs()) {
                        if ((!candidate.optBoolean("workspaceSession") && !candidate.optBoolean("photosOnly")) || candidate.optString("home") != home || candidate.optBoolean("paused")) continue
                        // A newer client may have added a source this version does not understand.
                        if (candidate.optString("source") !in sources.map { it.id } + listOf("folder", "photos")) continue
                        if (candidate.optString("cookie") != cookie || !hasPermission(candidate.optString("source"), candidate.optString("uri")))
                            pause(store, candidate, mobileText("帐号或读取授权已变化，请重新开启", "The account or read permission has changed. Please restart"), true)
                    }
                    val job = findJob(store, session, request)
                    when (request.action) {
                        Action.ENABLE -> enable(store, session, request, job)
                        Action.PAUSE -> job?.let { pause(store, it, mobileText("已暂停", "Paused")) }
                        Action.CHECK -> {
                            check(job != null && !job.optBoolean("paused")) { mobileText("请先开启该来源的自动备份。", "Please enable automatic backup for this source.") }
                            SyncWorker.enqueueNow(this, job.getString("id"))
                        }
                        Action.SETTINGS -> {
                            check(job != null) { mobileText("未找到此备份来源。", "No such backup source was found.") }
                            check(SyncApi.accountCookie(home) == session.cookie) { mobileText("登录已变化，请重新确认。", "Login has changed, please reconfirm.") }
                            val updated = checkNotNull(store.updateJob(job.getString("id")) {
                                it.put("wifiOnly", request.wifiOnly).put("chargingOnly", request.chargingOnly)
                            })
                            if (!updated.optBoolean("paused")) {
                                SyncWorker.pause(this, updated.getString("id"))
                                SyncWorker.schedule(this, updated.getString("id"), request.wifiOnly)
                                if (ChatSpaceWorker.enabled(this, updated.getString("id"))) ChatSpaceWorker.enable(this, updated)
                            }
                        }
                        Action.STATUS -> Unit
                    }
                    Snapshot(session, ownJobs(store, session).map { job ->
                        BackupSourceState(job.optString("source"), job.optString("uri"), job.optString("name"),
                            MigrationApp.entries.find { it.name == job.optString("migrationApp") },
                            job.optBoolean("paused"), job.optBoolean("authRequired"), job.optString("state"), job.optString("error"),
                            store.entryCount(job.getString("id")), job.optLong("lastSyncAt"),
                            job.optBoolean("wifiOnly", true), job.optBoolean("chargingOnly"))
                    })
                }
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                busy = false
                result.onSuccess {
                    owner = it.session
                    if (previous == null) notice("")
                    render(it.jobs)
                    if (request.action != Action.STATUS) notice(when (request.action) {
                        Action.CHECK -> mobileText("已安排检查，仍遵守此来源的网络和充电条件。", "Inspection has been scheduled. The network and charging conditions at this source are still being complied with.")
                        Action.PAUSE -> mobileText("已暂停，主机上的备份文件会保留。", "Paused. Backup files on the host will be retained.")
                        Action.SETTINGS -> mobileText("备份条件已保存。", "Backup conditions have been saved.")
                        else -> mobileText("已开启此来源的自动备份，等待系统调度。", "Automatic backup for this source is enabled. Waiting for system scheduling.")
                    })
                }.onFailure {
                    if (request.action == Action.STATUS) { owner = null; render(emptyList()) }
                    notice(it.message ?: mobileText("未能完成操作，请重试。", "Operation failed. Please try again."))
                }
                continueGrant()
                val tap = pendingTap
                pendingTap = null
                if (!busy && tap != null && tap.first == owner && SyncApi.accountCookie(home) == owner?.cookie) tap.second()
            }
        }
    }

    private fun stamp(time: Long): String {
        if (time <= 0) return ""
        val day = if (DateUtils.isToday(time)) mobileText("今天", "Today") else DateFormat.getDateFormat(this).format(Date(time))
        return "$day ${DateFormat.getTimeFormat(this).format(Date(time))}"
    }

    private fun render(next: List<BackupSourceState>, checking: Boolean = false) {
        overview.update(owner != null, checking, next, stamp(next.maxOfOrNull { it.lastCheck } ?: 0))
        if (rendered && showingJobsFor == owner && next == jobs) return
        if (showingJobsFor != null && showingJobsFor != owner) dialogs.toList().forEach { it.dismiss() }
        jobs = next
        showingJobsFor = owner
        rendered = true
        apps.removeAllViews()
        for (app in MigrationApp.entries) {
            val count = folders(app).size
            val summary = when {
                owner == null -> mobileText("查看备份目录", "View backup directory")
                count == 0 -> mobileText("添加备份目录", "Add backup directory")
                else -> mobileText("$count 个备份目录", "$count backup directories")
            }
            ui.flex(apps, ui.appTile(app, summary) { showFolders(app) }, if (apps.childCount == 0) 0 else 10)
        }
        dataRows.removeAllViews()
        val photo = jobs.firstOrNull { it.source == "photos" }
        sourceRow(mobileText("照片", "Photos"), R.drawable.backup_photo, BackupTone.PINE, photo) {
            startActivity(Intent(this, PhotoBackupActivity::class.java))
        }
        for (source in sources) {
            val job = jobs.firstOrNull { it.source == source.id }
            sourceRow(backupStatus(source.title), source.icon, source.tone, job) {
                showSource(backupStatus(source.title), backupStatus(source.detail), source.id, "", job)
            }
        }
        val count = folders(null).size
        ui.row(dataRows, mobileText("自选文件夹", "Custom Folder"), R.drawable.backup_folder, BackupTone.GOLD,
            state = if (count > 0) mobileText("$count 个目录", "$count directories") else mobileText("选择目录", "Select a directory")) { showFolders(null) }
    }

    private fun sourceRow(title: String, icon: Int, tone: BackupTone, job: BackupSourceState?, action: () -> Unit) {
        val state = if (owner == null) mobileText("待连接", "Not connected") else job?.shortState ?: mobileText("未开启", "Off")
        val color = when {
            job == null -> ui.muted
            job.needsAuth || job.error.isNotBlank() -> ui.warning
            job.paused -> ui.muted
            else -> ui.accent
        }
        ui.row(dataRows, title, icon, tone, state = state, stateColor = color, action = action)
    }

    private fun folders(app: MigrationApp?) = jobs.filter { it.source == "folder" && it.app == app }

    private fun folderLabel(job: BackupSourceState): String {
        val uri = Uri.parse(job.uri)
        if (job.app?.isChatTree(uri) == true) return mobileText("${job.app.displayName} 聊天文件", "${job.app.displayName} Chat File")
        val path = if (uri.authority == "com.android.externalstorage.documents") runCatching {
            DocumentsContract.getTreeDocumentId(uri).substringAfter(':', "")
        }.getOrNull() else null
        return path?.takeIf { it.isNotBlank() } ?: job.name
    }

    private fun showFolders(app: MigrationApp?) {
        val group = folders(app)
        val title = app?.let { mobileText("${it.displayName}备份目录", "${it.displayName} Backup Directory") } ?: mobileText("自选文件夹", "Custom Folder")
        val offerChat = app != null && Build.VERSION.SDK_INT < 30 &&
            group.none { app.isChatTree(Uri.parse(it.uri)) }
        val hint = when {
            offerChat -> mobileText("备份${app!!.displayName}下载到可读取目录的聊天图片、语音、视频和附件。开启时请选择系统打开的 ${app.chatRoot.substringAfterLast('/')} 文件夹。", "Backup ${app!!.displayName} of chat images, voices, videos, and attachments to a readable directory. When enabling this feature, please select the ${app.chatRoot.substringAfterLast('/')} folder automatically opened by the system.")
            group.isEmpty() -> mobileText("添加保存图片、录音或附件的目录，云舱会保留原来的文件夹结构。", "Add directories to save pictures, recordings, or attachments. Cloustra will maintain the original folder structure.")
            else -> mobileText("点开目录可查看备份进度和条件。删除手机上的文件后，主机副本仍会保留。", "Click on the directory to view the backup progress and conditions. After deleting the files from the phone, the host copy will still be retained.")
        }
        sheet(title, hint) { dialog, body ->
            if (group.isNotEmpty()) {
                val list = ui.panel()
                for (job in group.sortedBy(::folderLabel)) {
                    val path = folderLabel(job)
                    ui.row(list, path, R.drawable.backup_folder, app?.tone ?: BackupTone.GOLD,
                        detail = mobileText("${job.shortState} · ${job.files} 个文件", "${job.shortState} · ${job.files} files")) {
                        dialog.dismiss()
                        val detail = if (app?.isChatTree(Uri.parse(job.uri)) == true)
                            mobileText("备份${app.displayName}已下载到可读取目录的聊天图片、语音、视频和附件，保留原文件名和目录。", "Backup of ${app.displayName} has been downloaded to the chat images, voice, video, and attachments in the readable directory. The original file names and directories are retained.") else
                            mobileText("文件中心保存这个目录及其子目录中的文件。", "The File Center saves files in this directory and its subdirectories.")
                        showSource(path, detail, "folder", job.uri, job)
                    }
                }
                ui.add(body, list, 6)
            }
            if (app != null && group.isNotEmpty()) {
                val space = ui.panel()
                ui.row(space, mobileText("释放手机空间", "Free up space on your phone"), R.drawable.backup_restore, app.tone, detail = mobileText("手动释放、满 15 天自动释放和取回原件", "Manual release, automatic release after 15 days, and retrieval of the original document")) {
                    dialog.dismiss()
                    whenReady {
                        if (group.size == 1) openChatSpace(app, group.single())
                        else sheet(mobileText("选择备份目录", "Select the backup directory"), mobileText("查看这个目录里可以释放或取回的文件。", "Check this directory for files that can be released or retrieved.")) { picker, choices ->
                            val directories = ui.panel()
                            for (job in group.sortedBy(::folderLabel)) {
                                ui.row(directories, folderLabel(job), R.drawable.backup_folder, app.tone,
                                    detail = mobileText("已备份 ${job.files} 个文件", "${job.files} files have been backed up")) {
                                    picker.dismiss()
                                    openChatSpace(app, job)
                                }
                            }
                            ui.add(choices, directories)
                        }
                    }
                }
                ui.add(body, space, 12)
            }
            if (app != null && offerChat) ui.add(body, ui.button(mobileText("开启 ${app.displayName} 聊天文件备份", "Enable ${app.displayName} chat file backup"), true) {
                dialog.dismiss()
                whenReady { chooseFolder(app, chatPicker = true) }
            }, 14)
            ui.add(body, ui.button(if (app == null) mobileText("添加文件夹", "Add Folder") else mobileText("添加${app.displayName}备份目录", "Add a ${app.displayName} backup folder"), !offerChat) {
                dialog.dismiss()
                whenReady { chooseFolder(app) }
            }, 14)
        }
    }

    private fun openChatSpace(app: MigrationApp, job: BackupSourceState) {
        startActivity(Intent(this, ChatSpaceActivity::class.java).putExtra("app", app.name).putExtra("tree", job.uri))
    }

    private fun showSource(title: String, detail: String, source: String, uri: String, job: BackupSourceState?) {
        sheet(title, detail) { dialog, body ->
            if (job != null) {
                val summary = ui.column().apply {
                    background = ui.shape(ui.paper, 14)
                    ui.pad(this, 14, 13, 14, 13)
                }
                ui.add(summary, ui.label(backupStatus(job.state.ifBlank { job.shortState }) + mobileText(" · 已备份 ${job.files} 个文件", " · ${job.files} files backed up"), 16, ui.ink, true))
                ui.add(summary, ui.label(mobileText("最近成功检查  ", "Recently Successful Checks ") + stamp(job.lastCheck).ifBlank { mobileText("尚无记录", "No records available") }, 13, ui.muted), 6)
                ui.add(summary, ui.label(mobileText("文件中心  ${job.name}", "File Center · ${job.name}"), 13, ui.muted), 4)
                if (job.error.isNotBlank()) ui.add(summary, ui.label(backupStatus(job.error), 14, ui.warning), 6)
                ui.add(body, summary, 4)
                val active = !job.paused
                if (active) ui.add(body, ui.button(mobileText("立即检查", "Check now"), true) {
                    dialog.dismiss()
                    whenReady { runAction(Request(Action.CHECK, source, uri)) }
                }, 12)
                val options = ui.panel()
                ui.row(options, mobileText("备份条件", "Backup conditions"), R.drawable.backup_settings, BackupTone.SLATE,
                    detail = conditions(job.wifiOnly, job.chargingOnly)) {
                    dialog.dismiss()
                    showConditions(source, uri, job)
                }
                ui.add(body, options, 10)
            }
            val active = job?.paused == false
            val action = when { active -> mobileText("暂停备份", "Pause Backup"); job != null -> mobileText("恢复备份", "Restore backup"); else -> mobileText("授权并开启", "Authorize and enable") }
            ui.add(body, ui.button(action, !active) {
                dialog.dismiss()
                whenReady {
                    if (active) runAction(Request(Action.PAUSE, source, uri))
                    else requestEnable(source, uri, job)
                }
            }, 10)
        }
    }

    private fun conditions(wifi: Boolean, charging: Boolean) =
        (if (wifi) mobileText("仅非计费网络", "Non-billing networks only") else mobileText("允许计费网络", "Billing Network")) + if (charging) mobileText(" · 仅充电时", " · Only during charging") else ""

    private fun showConditions(source: String, uri: String, job: BackupSourceState) {
        sheet(mobileText("备份条件", "Backup conditions")) { dialog, body ->
            val wifi = ui.toggle(mobileText("仅 Wi-Fi 等非计费网络", "Non-billing networks such as Wi-Fi only"), job.wifiOnly)
            val charging = ui.toggle(mobileText("仅充电时备份", "Backup Only During Charging"), job.chargingOnly)
            ui.add(body, wifi)
            ui.add(body, charging)
            ui.add(body, ui.button(mobileText("保存条件", "Saving conditions"), true) {
                dialog.dismiss()
                whenReady { runAction(Request(Action.SETTINGS, source, uri, wifi.isChecked, charging.isChecked)) }
            }, 12)
        }
    }

    private fun showSettings() {
        sheet(mobileText("备份设置", "Backup settings")) { dialog, body ->
            ui.add(body, ui.label(mobileText("本次新增来源的默认条件", "Default conditions for new sources added this time"), 16, bold = true), 8)
            ui.add(body, ui.toggle(mobileText("仅 Wi-Fi 等非计费网络", "Non-billing networks such as Wi-Fi only"), wifiOnly).apply {
                setOnCheckedChangeListener { _, checked -> wifiOnly = checked }
            })
            ui.add(body, ui.toggle(mobileText("仅充电时备份", "Backup Only During Charging"), chargingOnly).apply {
                setOnCheckedChangeListener { _, checked -> chargingOnly = checked }
            })
            val options = ui.panel()
            ui.row(options, mobileText("重新检查连接", "Recheck the connection"), R.drawable.backup_refresh, BackupTone.PINE, detail = mobileText("验证工作台登录和主机连接", "Verifying Workstation Login and Host Connection")) {
                dialog.dismiss()
                if (owner == null) runAction(Request(Action.STATUS), verify = true)
                else whenReady { runAction(Request(Action.STATUS), verify = true) }
            }
            ui.add(body, options, 8)
            ui.add(body, ui.button(mobileText("暂停本机全部数据备份", "Pause all local data backups")) {
                dialog.dismiss()
                confirmPauseAll()
            }, 12)
        }
    }

    private fun confirmPauseAll() {
        sheet(mobileText("暂停全部备份？", "Pause all backups?"), mobileText("这会暂停本机的自动备份、相册和聊天文件自动释放。主机上的副本会保留。", "This will pause the automatic backup of this device and release automatically the chat files and photo albums. Copies on the host will be retained.")) { dialog, body ->
            ui.add(body, ui.button(mobileText("确认暂停", "Confirm the pause")) {
                dialog.dismiss()
                if (owner == null) pauseAll() else whenReady(::pauseAll)
            }, 10)
        }
    }

    private fun pauseAll() {
        if (busy) return
        busy = true
        settings.execute {
            val result = runCatching {
                SyncStore(this).use { store ->
                    store.jobs().filter { it.optString("home") == home && (it.optBoolean("workspaceSession") || it.optBoolean("photosOnly")) }
                        .forEach {
                            pause(store, it, mobileText("已暂停", "Paused"))
                            if (it.optBoolean("photosOnly")) PhotoSaver.stopAutomatic(this, it.getString("id"))
                        }
                }
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                busy = false
                notice(result.fold({ mobileText("已暂停本机全部数据备份和自动释放，主机副本与离线预览保留。", "All local data backups have been paused and automatically released. Host copies and offline previews are retained.") }, { it.message ?: mobileText("暂停失败，请重试。", "Try again. The pause failed.") }))
                if (owner != null) runAction(Request(Action.STATUS))
            }
        }
    }

    override fun onResume() {
        super.onResume()
        runAction(Request(Action.STATUS), verify = true)
        handler.postDelayed(refresh, 5000)
    }
    override fun onPostResume() {
        super.onPostResume()
        if (qqSettingsReturned) {
            qqSettingsReturned = false
            qqServiceDeadline = SystemClock.uptimeMillis() + 2_000
            continueQqBackup.run()
        }
    }

    override fun onPause() {
        pendingTap = null
        handler.removeCallbacks(refresh)
        handler.removeCallbacks(continueQqBackup)
        super.onPause()
    }
    override fun onDestroy() { dialogs.toList().forEach { it.dismiss() }; super.onDestroy() }
}
