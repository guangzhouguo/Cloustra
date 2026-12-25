package com.cloustra.workspace

import android.app.AlertDialog
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.text.format.Formatter
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.cloustra.sync.SyncApi

internal class ChatSpaceActivity : NativeWorkspaceActivity() {
    private lateinit var app: MigrationApp
    private lateinit var tree: Uri
    private lateinit var ui: BackupUi
    private lateinit var content: LinearLayout
    private lateinit var status: TextView
    private var session: PhoneDevice.Session? = null
    private var manager: ChatFileSpace? = null
    private var list = ChatSpaceList()
    private var recent = false
    private var limit = 24
    private var busy = false
    private var confirming = false
    private var afterGrant: (() -> Unit)? = null

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        app = MigrationApp.entries.find { it.name == intent.getStringExtra("app") } ?: run { finish(); return }
        tree = intent.getStringExtra("tree")?.let(Uri::parse) ?: run { finish(); return }
        recent = saved?.getBoolean("recent") ?: false
        ui = BackupUi(this)
        val body = ui.page(mobileText("${app.displayName} 文件空间", "${app.displayName} File Space"), mobileText("返回备份目录", "Back to backup folders"), R.drawable.backup_refresh, mobileText("重新检查", "Check again"), ::load)
        val overview = ui.panel()
        ui.pad(overview, 16, 14, 16, 14)
        status = ui.label("", 15, ui.ink, true).apply { accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE }
        ui.add(overview, status)
        ui.add(overview, ui.label(mobileText("原件默认保留 15 天。释放后保留聊天自带的缩略图。聊天读取已匹配的缩略图时，云舱会尝试把完整原图放回原目录。也可在这里点「取回」。", "The original image is retained for 15 days by default. After release, the thumbnail associated with the chat remains. When the chat reads the matched thumbnail, Cloustra attempts to restore the original image to its original directory. You can also click \"Retrieve\" here."), 14, ui.muted), 6)
        val toggle = ui.toggle(mobileText("包含最近 15 天", "Includes the last 15 days"), recent)
        toggle.setOnCheckedChangeListener { _, checked -> recent = checked; limit = 24; if (!busy) render() }
        ui.add(overview, toggle, 8)
        ui.add(body, overview)
        content = ui.column()
        ui.add(body, content)
    }

    override fun onResume() {
        super.onResume()
        ChatRecall.refresh(this)
        if (!busy && !confirming && afterGrant == null) load()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putBoolean("recent", recent)
    }

    private fun live() = !isFinishing && !isDestroyed
    private fun sameAccount() = session?.let { WorkspaceTarget.selected(this) == it.home && SyncApi.accountCookie(it.home) == it.cookie } == true
    private fun size(n: Long) = Formatter.formatShortFileSize(this, n)

    private fun load() {
        if (busy) return
        busy = true
        status.text = mobileText("正在核对备份目录…", "Checking the backup directory…")
        content.removeAllViews()
        ChatFileSpace.operations.execute {
            val result = runCatching {
                val current = PhoneDevice(applicationContext).session()
                val space = ChatFileSpace(applicationContext, current, app, tree)
                Triple(current, space, space.list())
            }
            runOnUiThread {
                if (!live()) return@runOnUiThread
                busy = false
                result.onFailure {
                    session = null; manager = null; list = ChatSpaceList()
                    status.text = it.message ?: mobileText("无法读取备份，请点右上角重试。", "Unable to read the backup. Please try again by clicking the upper right corner.")
                }.onSuccess { (current, space, rows) ->
                    session = current
                    if (!sameAccount()) { status.text = mobileText("账号已切换，请重新检查。", "Account has been switched. Please check again."); return@onSuccess }
                    manager = space; list = rows; render()
                }
            }
        }
    }

    private fun render() {
        content.removeAllViews()
        if (!sameAccount()) { status.text = mobileText("请重新检查当前账号。", "Please review your current account again."); return }
        val space = manager ?: return
        val now = System.currentTimeMillis()
        val (returned, ordinary) = list.local.partition { it.key in list.returned }
        val files = ordinary.filter { recent || space.due(it, now) }
        status.text = mobileText("手机上的备份原件", "Originals on phone") + "  ${size(list.local.sumOf { it.size })}  ·  ${list.local.size}" + mobileText(" 个文件", " files")
        val auto = ui.panel()
        val enabled = ChatSpaceWorker.enabled(this, space.jobId)
        ui.row(auto, mobileText("满 15 天自动释放", "Automatically released after 15 days"), R.drawable.backup_clock, app.tone,
            detail = if (enabled) ChatSpaceWorker.status(this, space.jobId).ifBlank { mobileText("等待系统检查到期文件", "Waiting for the system to check expired files") }
                     else mobileText("核验归档后腾出手机空间，保留聊天缩略图", "Verified archiving has freed up space on my phone. Chat thumbnails are retained"),
            state = if (enabled) mobileText("已开启", "On") else mobileText("未开启", "Off")) {
            if (busy || !sameAccount()) return@row
            if (enabled) configureAuto(space, false)
            else AlertDialog.Builder(this).setTitle(mobileText("开启满 15 天自动释放？", "Enable automatic release after 15 days?"))
                .setMessage(mobileText("云舱核验归档后释放满 15 天的原件，保留聊天自带的缩略图。", "Cloustra verifies archived documents and releases the original files that have been stored for 15 days, while retaining the thumbnail images associated with the chat messages."))
                .setNegativeButton(mobileText("取消", "Cancel"), null).setPositiveButton(mobileText("开启自动释放", "Enable automatic release")) { _, _ ->
                    withWriteAccess { configureAuto(space, true) }
                }.show()
        }
        ui.add(content, auto, 10)
        if (enabled) ui.add(content, ui.button(mobileText("立即检查到期文件", "Check expired files now")) {
            if (sameAccount() && !busy) {
                ChatFileSpace.operations.execute { ChatSpaceWorker.checkNow(applicationContext, space.jobId) }
                Toast.makeText(this, mobileText("已安排到期检查。", "Scheduled for expiration checks."), Toast.LENGTH_SHORT).show()
            }
        }, 6)
        if (returned.isNotEmpty()) {
            ui.section(content, mobileText("已回到手机 · ${returned.size} 个", "Restored to phone · ${returned.size}"))
            ui.add(content, ui.label(mobileText("这些原件已重新出现在聊天目录，占用 ${size(returned.sumOf { it.size })}。从再次发现起保留 15 天，也可以现在点「释放」。", "These originals are back in the chat folder and take up ${size(returned.sumOf { it.size })}. They will be kept for 15 days. Choose Free up space to remove them now."), 14, ui.muted))
            rows(returned, false)
        }
        if (ordinary.isNotEmpty() || (returned.isEmpty() && list.released.isEmpty())) {
            ui.section(content, if (recent) mobileText("手机上的备份文件", "Backup files on the mobile phone") else mobileText("已满 15 天", "15 days have passed"))
            if (files.isEmpty()) ui.add(content, ui.label(
                if (ordinary.isEmpty()) mobileText("这个目录暂时没有可释放的备份原件。", "This directory currently has no available backup copies available for release.") else mobileText("还没有满 15 天的文件。打开「包含最近 15 天」可查看较新的备份。", "Files that are less than 15 days old are not included. Turn on \"Including the Last 15 Days\" to view the most recent backups."),
                14, ui.muted))
            else rows(files, false)
        }
        if (list.released.isNotEmpty()) {
            ui.section(content, mobileText("从云舱取回", "Retrieve from Cloustra"))
            rows(list.released, true)
        }
        if (maxOf(files.size, returned.size, list.released.size) > limit) ui.add(content, ui.button(mobileText("显示更多文件", "Show more files")) {
            limit += 24; render()
        }, 12)
    }

    private fun rows(files: List<ChatSpaceFile>, restore: Boolean) {
        val group = ui.panel()
        for (file in files.take(limit)) {
            val path = file.path
            val title = path.substringAfterLast('/')
            val folder = path.substringBeforeLast('/', "")
            ui.row(group, title, if (restore) R.drawable.backup_restore else R.drawable.backup_folder, app.tone,
                detail = listOf(list.previews[file.key].orEmpty(), size(file.size), folder).filter(String::isNotBlank).joinToString(" · "),
                state = if (restore) mobileText("取回", "Restore") else mobileText("释放", "Free up space")) { choose(file, restore) }
        }
        ui.add(content, group)
    }

    private fun choose(file: ChatSpaceFile, restore: Boolean) {
        if (busy || !sameAccount()) { if (!busy) load(); return }
        withWriteAccess { confirm(file, restore) }
    }

    private fun configureAuto(space: ChatFileSpace, enable: Boolean) {
        if (busy || !sameAccount()) return
        busy = true
        ChatFileSpace.operations.execute {
            val result = runCatching { if (enable) space.enableAuto() else ChatSpaceWorker.disable(applicationContext, space.jobId) }
            runOnUiThread {
                if (!live()) return@runOnUiThread
                busy = false
                result.onFailure { Toast.makeText(this, it.message ?: mobileText("设置未保存。", "Settings not saved."), Toast.LENGTH_LONG).show() }
                load()
            }
        }
    }

    private fun withWriteAccess(next: () -> Unit) {
        val space = manager ?: return
        if (space.writable()) next()
        else AlertDialog.Builder(this).setTitle(mobileText("授权这个备份目录", "Authorize this backup directory"))
            .setMessage(mobileText("在系统选择器中选择原备份目录，以便云舱释放或取回你选中的文件。", "Select the original backup directory in the system selector so that Cloustra can release or retrieve the selected files."))
            .setNegativeButton(mobileText("取消", "Cancel"), null).setPositiveButton(mobileText("选择原目录", "Select the original directory")) { _, _ ->
                afterGrant = next
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(
                    tree.authority!!, DocumentsContract.getTreeDocumentId(tree)))
                startActivityForResult(intent, 71)
            }.show()
    }

    @Deprecated("Activity result compatibility")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code != 71) return
        val next = afterGrant
        afterGrant = null
        if (result != RESULT_OK) return
        runCatching {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            check(data?.data == tree && (data.flags and flags) == flags) { mobileText("请选择同一个备份目录并授予读写权限。", "Please select the same backup directory and grant read-write permissions.") }
            contentResolver.takePersistableUriPermission(tree, flags)
            if (sameAccount()) next?.invoke()
        }.onFailure { Toast.makeText(this, it.message ?: mobileText("目录授权未完成。", "Catalogue authorization is not completed."), Toast.LENGTH_LONG).show() }
    }

    private fun confirm(file: ChatSpaceFile, restore: Boolean) {
        val text = if (restore) mobileText("取回到原目录。遇到同名的不同文件时，两份都会保留。", "Return to the original directory. When there are files with the same name, both versions will be retained.")
            else mobileText("云舱核验归档后移除手机原件，保留聊天自带的缩略图。需要时可在这里取回完整原件。", "Cloustra removes the original mobile device after verification, retaining the thumbnail image that comes with the chat. The full original device can be retrieved here when needed.")
        val dialog = AlertDialog.Builder(this).setTitle(if (restore) mobileText("从云舱取回", "Retrieve from Cloustra") else mobileText("手动释放手机空间", "Manually release mobile phone space"))
            .setMessage("${file.path}\n${size(file.size)}\n\n$text").setNegativeButton(mobileText("取消", "Cancel"), null)
            .setPositiveButton(if (restore) mobileText("取回到手机", "Retrieve from the phone") else mobileText("确认释放", "Confirm release")) { _, _ -> operate(file, restore) }
        if (restore) manager?.preview(file)?.takeIf { it.isFile }?.let { p ->
            BitmapFactory.decodeFile(p.path)?.let { bmp ->
                dialog.setView(ImageView(this).apply { adjustViewBounds = true; maxHeight = ui.dp(180); setImageBitmap(bmp) })
            }
        }
        confirming = true
        dialog.setOnDismissListener { confirming = false }.show()
    }

    private fun operate(file: ChatSpaceFile, restore: Boolean) {
        if (busy || !sameAccount()) return
        val space = manager ?: return
        busy = true
        status.text = if (restore) mobileText("正在下载并校验原件…", "Downloading and verifying the original document…") else mobileText("正在校验手机文件和主机归档…", "Verifying mobile device files and Host archives…")
        content.removeAllViews()
        ChatFileSpace.operations.execute {
            val result = runCatching {
                if (restore) space.restore(file).description() else {
                    space.release(file)
                    mobileText("已释放手机原件，可在「从云舱取回」找到它。", "The original phone has been released and can be found under \"Retrieve from Cloustra\".")
                }
            }
            runOnUiThread {
                if (!live()) return@runOnUiThread
                busy = false
                val message = result.getOrElse { it.message ?: mobileText("操作未完成，请重新检查。", "Operation not completed, please check again.") }
                if (sameAccount()) Toast.makeText(this, message, Toast.LENGTH_LONG).show()
                load()
            }
        }
    }
}
