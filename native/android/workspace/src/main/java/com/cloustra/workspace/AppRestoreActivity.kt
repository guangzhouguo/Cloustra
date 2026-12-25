package com.cloustra.workspace

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.lifecycle.Observer
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.cloustra.sync.SyncApi
import java.util.concurrent.Executors

class AppRestoreActivity : NativeWorkspaceActivity() {
    private val io = Executors.newSingleThreadExecutor()
    private val home by lazy { WorkspaceTarget.requireHome(this) }
    private val work by lazy { WorkManager.getInstance(applicationContext) }
    private lateinit var ui: BackupUi
    private lateinit var restoreAll: TextView
    private lateinit var choices: LinearLayout
    private lateinit var notice: TextView
    private lateinit var progress: TextView
    private lateinit var cancel: TextView
    private var session: PhoneDevice.Session? = null
    private var selectedOwner: String? = null
    private var selectedSource: String? = null
    private var observed: androidx.lifecycle.LiveData<List<WorkInfo>>? = null
    private var activeId: java.util.UUID? = null
    private var refreshId = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        selectedOwner = savedInstanceState?.getString("owner")
        selectedSource = savedInstanceState?.getString("source")
        ui = BackupUi(this)
        val body = ui.page(mobileText("换机恢复", "Restore to a new phone"), mobileText("返回手机数据备份", "Back to phone backup"), R.drawable.backup_refresh, mobileText("刷新备份列表", "Refresh backups"), ::refresh)
        val overview = ui.column().apply {
            background = ui.shape(ui.toneSurface(BackupTone.PINE), 19)
            ui.pad(this, 16, 15, 16, 15)
        }
        val heading = ui.horizontal()
        heading.addView(ui.icon(R.drawable.backup_restore, ui.accent), ui.dp(25), ui.dp(25))
        ui.flex(heading, ui.label(mobileText("旧手机的备份", "Backups from your old phone"), 20, bold = true), 9)
        ui.add(overview, heading)
        notice = ui.label(mobileText("正在读取备份目录…", "Loading backup folders…"), 14, ui.muted).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        ui.add(overview, notice, 8)
        restoreAll = ui.button(mobileText("恢复全部目录", "Restore all folders"), true) { chooseDestination(null) }
        ui.add(overview, restoreAll, 14)
        ui.add(body, overview)
        progress = ui.label("", 14, ui.accent).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
        }
        ui.add(body, progress, 12)
        cancel = ui.button(mobileText("停止本次恢复", "Stop restoring")) { activeId?.let { work.cancelWorkById(it) } }
        ui.add(body, cancel, 8)
        choices = ui.column()
        ui.add(body, choices)
        ui.section(body, mobileText("迁移聊天记录", "Transfer chat history"))
        ui.add(body, ui.label(mobileText("要在聊天窗口继续查看历史消息，请在新手机登录原账号，打开微信或 QQ 的聊天记录迁移。", "Sign in to the original account on your new phone. Open chat history migration in WeChat or QQ to see past messages."), 14, ui.muted))
        val chat = ui.panel()
        for (app in MigrationApp.entries) ui.row(chat, mobileText("打开${app.label}", "Open ${app.label}"), app.icon, app.tone) {
            val intent = packageManager.getLaunchIntentForPackage(app.packageId)
            if (intent != null) startActivity(intent) else android.widget.Toast.makeText(this,
                mobileText("请先在这部手机安装${app.label}。", "Install ${app.label} on this phone first."), android.widget.Toast.LENGTH_LONG).show()
        }
        ui.add(body, chat, 10)
    }

    override fun onStart() { super.onStart(); refresh() }
    override fun onStop() {
        refreshId++
        observed?.removeObserver(observer); observed = null
        super.onStop()
    }
    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString("owner", selectedOwner)
        state.putString("source", selectedSource)
    }
    override fun onDestroy() { io.shutdownNow(); super.onDestroy() }

    private fun refresh() {
        val generation = ++refreshId
        choices.removeAllViews()
        observed?.removeObserver(observer); observed = null
        activeId = null
        cancel.visibility = View.GONE
        progress.visibility = View.GONE
        restoreAll.visibility = View.GONE
        session = null
        notice.text = mobileText("正在读取当前账号的备份…", "Loading backups for this account…")
        io.execute {
            val result = runCatching {
                val current = PhoneDevice(applicationContext).session()
                val library = AppMigrationLibrary(current.api, current.account)
                current to MigrationApp.entries.map { it to library.sources(it) }
            }
            runOnUiThread {
                if (isFinishing || isDestroyed || generation != refreshId) return@runOnUiThread
                result.onFailure { notice.text = it.message ?: mobileText("未能读取主机备份，请重试。", "Couldn’t load backups from the host. Try again.") }
                result.onSuccess { (current, groups) ->
                    if (SyncApi.accountCookie(home) != current.cookie) { notice.text = mobileText("帐号已切换，请重新读取。", "Account changed. Reload backups."); return@onSuccess }
                    session = current
                    observed?.removeObserver(observer)
                    observed = work.getWorkInfosForUniqueWorkLiveData(workName(current.key)).also { it.observeForever(observer) }
                    val count = groups.sumOf { it.second.size }
                    notice.text = if (count == 0) mobileText("还没有备份目录。请先在旧手机添加微信或 QQ 的备份目录。", "No backup folders yet. Add WeChat or QQ backup folders on your old phone first.")
                        else mobileText("共 $count 个目录。恢复时，同名文件的不同版本都会保留。", "Folders: $count. Different versions of files with the same name will be kept.")
                    restoreAll.visibility = if (count > 0) View.VISIBLE else View.GONE
                    for ((app, sources) in groups) {
                        if (sources.isEmpty()) continue
                        ui.section(choices, app.label)
                        val group = ui.panel()
                        for (source in sources.sortedBy { it.name }) {
                            val label = restoreSourceLabel(source.name, app.label)
                            ui.row(group, label.first, R.drawable.backup_folder, app.tone, detail = label.second) {
                                chooseDestination(source.id)
                            }
                        }
                        ui.add(choices, group)
                    }
                }
            }
        }
    }

    private val observer = Observer<List<WorkInfo>> { jobs ->
        val active = jobs.firstOrNull { !it.state.isFinished }
        val info = active ?: jobs.firstOrNull()
        activeId = active?.id
        cancel.visibility = if (active != null) View.VISIBLE else View.GONE
        progress.text = when (info?.state) {
            WorkInfo.State.RUNNING -> mobileText("正在恢复 · ", "Restoring · ") + (info.progress.getString("message") ?: mobileText("核对旧手机文件", "Check files from the old phone"))
            WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED -> mobileText("正在等待网络或系统调度", "Waiting for the network or system scheduler")
            WorkInfo.State.SUCCEEDED -> mobileText("恢复完成 · ", "Restore complete · ") + info.outputData.getString("message").orEmpty()
            WorkInfo.State.FAILED -> info.outputData.getString("message") ?: mobileText("恢复未完成，可重新选择目录继续。", "Restore incomplete. Choose folders again to resume.")
            WorkInfo.State.CANCELLED -> mobileText("已停止，完整写入的文件会保留。", "Stopped. Completed files have been kept.")
            else -> ""
        }
        progress.visibility = if (progress.text.isBlank()) View.GONE else View.VISIBLE
    }

    private fun chooseDestination(source: String?) {
        val current = session ?: return
        if (activeId != null) {
            android.widget.Toast.makeText(this, mobileText("已有恢复任务在进行。", "A restore is already in progress."), android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        if (SyncApi.accountCookie(home) != current.cookie) { refresh(); return }
        selectedOwner = current.key
        selectedSource = source
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), 403)
    }

    @Deprecated("Activity result compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 403) return
        val owner = selectedOwner ?: return
        val source = selectedSource
        selectedOwner = null; selectedSource = null
        val uri: Uri = data?.data?.takeIf { resultCode == RESULT_OK } ?: return
        runCatching {
            val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            check(data.flags and grants == grants) { mobileText("所选目录需要读写授权。", "Grant read and write access to the selected folder.") }
            contentResolver.takePersistableUriPermission(uri, grants)
            val request = OneTimeWorkRequestBuilder<AppRestoreWorker>().setInputData(
                workDataOf("owner" to owner, "source" to source, "tree" to uri.toString()))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
            work.enqueueUniqueWork(workName(owner), ExistingWorkPolicy.KEEP, request)
        }.onFailure { notice.text = it.message ?: mobileText("未能安排恢复。", "Couldn’t schedule the restore.") }
    }

    private fun workName(owner: String) = "cloustra-migration-restore-$owner"
}

/** Keep device and source identifiers readable when two folders have the same basename. */
internal fun restoreSourceLabel(name: String, app: String): Pair<String, String> {
    val parts = name.split(" · ", limit = 3)
    if (parts.size != 3 || parts.any(String::isBlank)) return name to ""
    val (device, group, tail) = parts
    if (group != app) return group to "$device · $tail"
    val identifier = tail.substringAfterLast(" · ", "")
    return if (identifier.matches(Regex("[0-9a-f]{8}"))) {
        tail.substringBeforeLast(" · ") to "$device · $identifier"
    } else tail to device
}
