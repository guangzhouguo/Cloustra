package com.cloustra.workspace

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.text.format.Formatter
import android.util.LruCache
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import java.io.File
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.Executors

/** A system write grant names a URI, not the particular archived contents the user reviewed.
 * Carry the private archive's unique preview ID and size across the system dialog as well. */
internal data class ReleasePhoto(val key: String, val uri: String, val preview: String, val size: Long) {
    fun stamp() = "$uri\u0000$preview\u0000$size"
}

internal class PhotoReleaseConsent private constructor(val job: String, val stamps: Map<String, String>) {
    fun allows(currentJob: String, now: ReleasePhoto) = job == currentJob && stamps[now.key] == now.stamp()

    companion object {
        const val LIMIT = 25
        fun capture(job: String, photos: List<ReleasePhoto>): PhotoReleaseConsent {
            require(job.isNotBlank() && photos.size in 1..LIMIT && photos.map { it.key }.distinct().size == photos.size &&
                photos.map { it.uri }.distinct().size == photos.size) { mobileText("待确认的照片列表已变化，请重新检查。", "The photo list changed. Review it again.") }
            return PhotoReleaseConsent(job, photos.associate { it.key to it.stamp() })
        }
        // A lost/partial Android saved state cannot authorize anything.
        fun read(job: String?, keys: List<String>?, values: List<String>?): PhotoReleaseConsent? {
            if (job.isNullOrBlank() || keys == null || values == null || keys.size !in 1..LIMIT ||
                keys.size != values.size || keys.distinct().size != keys.size) return null
            return PhotoReleaseConsent(job, keys.zip(values).toMap())
        }
    }
}
private fun SaverRow.releaseIdentity() = ReleasePhoto(key, uri.toString(), preview.absolutePath, size)

class PhotoSaverActivity : NativeWorkspaceActivity() {
    companion object {
        private const val PERMISSION = 31
        private const val RELEASE = 32
        private const val FOLDER = 33
        private val work = Executors.newSingleThreadExecutor()
        private val periods = listOf(15, 30, 60)
    }

    private val ui by lazy { BackupUi(this) }
    private val jobId by lazy { intent.getStringExtra("tierJobId").orEmpty() }
    private var enabled = false
    private var days = 15
    private var autoFolder: String? = null
    private var pickingFolder = false
    private var loaded = false
    private var busy = false
    private var started = false
    private var enabling = false
    private var consenting = false
    private var requested: PhotoReleaseConsent? = null
    private var entries = emptyList<SaverRow>()
    private val thumbnails = ThreadPoolExecutor(1, 1, 0L, TimeUnit.SECONDS, ArrayBlockingQueue(24), ThreadPoolExecutor.DiscardOldestPolicy())
    private lateinit var status: TextView
    private lateinit var notice: TextView
    private lateinit var toggle: Button
    private lateinit var period: Button
    private lateinit var folder: Button
    private lateinit var scan: Button
    private lateinit var release: Button
    private lateinit var adapter: Previews

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = mobileText("照片空间管理", "Photo storage")
        val list = ListView(this).apply {
            fitsSystemWindows = true
            dividerHeight = 0
            setBackgroundColor(ui.paper)
        }
        val header = ui.column().apply { ui.pad(this, 16, 16, 16, 8) }
        fun label(title: String, size: Int = 15) = ui.label(title, size, if (size >= 20) ui.ink else ui.muted, size >= 20)
            .also { ui.add(header, it, 8) }
        fun control(title: String, action: () -> Unit) = Button(this).apply {
            text = title
            setOnClickListener { action() }
            ui.add(header, this, 8)
        }
        list.addHeaderView(header, null, false)
        setContentView(list)
        label(mobileText("照片空间管理", "Photo storage"), 24)
        if (Build.VERSION.SDK_INT < 30 || jobId.isBlank()) {
            label(if (Build.VERSION.SDK_INT < 30) mobileText("此功能需要 Android 11 或更高版本，原有照片备份仍可使用。", "Storage management requires Android 11 or later. Photo backup is still available.") else mobileText("请从照片自动备份页面打开。", "Open this from Automatic photo backup."))
            control(mobileText("返回", "Back")) { finish() }
            list.adapter = android.widget.ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, emptyList())
            return
        }
        if (savedInstanceState?.getString("job") == jobId) {
            enabling = savedInstanceState.getBoolean("enabling")
            pickingFolder = savedInstanceState.getBoolean("pickingFolder")
            days = savedInstanceState.getInt("days", 15)
            requested = PhotoReleaseConsent.read(savedInstanceState.getString("consentJob"),
                savedInstanceState.getStringArrayList("keys"), savedInstanceState.getStringArrayList("stamps"))
            consenting = requested != null
        }
        label(mobileText("超过保留期限且支持整理的静态照片会先归档到当前主机。你可以授权一个相册文件夹自动释放原图，或每次手动确认。释放后，系统相册里不再保留原图；在云舱仍可离线看预览，也可联网取回原图。", "Eligible still photos past the retention period are archived on the current host first. Authorize a folder for automatic cleanup or confirm each batch manually. Removing originals deletes them from your phone’s gallery. You can still view previews offline in Cloustra or download originals online."))
        status = label(mobileText("正在读取…", "Loading…")).apply { setPadding(0, dp(10), 0, dp(4)) }
        toggle = control(mobileText("开启空间管理", "Enable storage management")) {
            if (enabled) configure(false, days) else if (hasLocationAccess()) configure(true, days) else explainPermission()
        }
        period = control(mobileText("手机保留原图：15 天", "Keep originals for 15 days")) {
            AlertDialog.Builder(this).setTitle(mobileText("手机保留原图的时间", "How long to keep originals"))
                .setSingleChoiceItems(periods.map { mobileText("$it 天", "$it days") }.toTypedArray(), periods.indexOf(days)) { dialog, which ->
                    dialog.dismiss(); configure(enabled, periods[which])
                }.setNegativeButton(mobileText("取消", "Cancel"), null).show()
        }
        folder = control(mobileText("选择自动整理的相册文件夹", "Choose an album folder for automatic cleanup")) { folderOptions() }
        scan = control(mobileText("立即检查到期照片", "Check expired photos now")) {
            perform(mobileText("正在检查照片并校验主机原图…", "Checking photos and verifying originals on the host…"), { scan() }) { count ->
                refresh(if (count == 0) mobileText("本次没有新准备好的照片。", "No new photos are ready.") else mobileText("本次已准备好 $count 张照片。", "Photos ready: $count"))
            }
        }
        release = control(mobileText("释放手机空间", "Free up phone storage")) { chooseRelease() }
        notice = label("").apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        control(mobileText("返回照片备份", "Back to photo backup")) { finish() }
        label(mobileText("云舱内的照片预览", "Photo previews in Cloustra"), 20).apply { setPadding(0, dp(14), 0, dp(4)) }
        adapter = Previews()
        list.adapter = adapter
        list.setOnItemClickListener { _, _, position, _ -> entries.getOrNull(position - list.headerViewsCount)?.let(::showPreview) }
        controls()
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density + .5f).toInt()
    private fun hasLocationAccess() = checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED
    private fun explainPermission() {
        AlertDialog.Builder(this).setTitle(mobileText("允许读取照片中的原始信息", "Allow access to original photo metadata"))
            .setMessage(mobileText("Android 通常会隐藏照片内的拍摄位置信息。云舱需要读取包含这些信息的原始文件，才能确认主机保存的照片与手机原图完全一致。未授权时会保留原图。", "Android normally hides photo locations. Cloustra needs access to the original files, including that data, to verify that the copies on the host match the originals. If you decline, originals stay on your phone."))
            .setNegativeButton(mobileText("取消", "Cancel"), null).setPositiveButton(mobileText("继续授权", "Continue")) { _, _ ->
                enabling = true; controls(); requestPermissions(arrayOf(Manifest.permission.ACCESS_MEDIA_LOCATION), PERMISSION)
            }.show()
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != PERMISSION || !::status.isInitialized) return
        val wasEnabling = enabling
        enabling = false; controls()
        if (wasEnabling && hasLocationAccess()) configure(true, days)
        else refresh(mobileText("未开启空间管理，手机原图会保留。", "Storage management is off. Originals stay on your phone."))
    }

    private fun configure(active: Boolean, age: Int) {
        if (active && !hasLocationAccess()) { explainPermission(); return }
        perform(mobileText("正在保存…", "Saving…"), { configure(active, age) }) {
            refresh(if (active) mobileText("已保存。可立即检查到期照片。", "Saved. You can check expired photos now.") else mobileText("已关闭，已生成的预览仍可查看和取回。", "Disabled. Existing previews and originals remain available."))
        }
    }

    // settings() validates this job and its account against the local session; it also
    // accepts the verified login of a paused backup, without requiring network access.
    private fun checkedSaver() = PhotoSaver(applicationContext, jobId).apply { settings() }

    private fun <T> perform(progress: String, action: PhotoSaver.() -> T, refreshing: Boolean = false, done: (T) -> Unit) {
        if (busy || isFinishing || isDestroyed) return
        busy = true; controls(); notice.text = progress
        work.execute {
            val result = runCatching { checkedSaver().action() }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                busy = false; controls()
                result.onSuccess(done).onFailure {
                    if (refreshing) {
                        loaded = false; entries = emptyList(); adapter.notifyDataSetChanged(); controls(); status.text = mobileText("无法读取当前帐号的照片状态。", "Couldn’t check photo status for this account.")
                    }
                    val failure = it.localizedMessage ?: mobileText("操作未完成，请返回照片备份页面后重试。", "Return to photo backup and try again.")
                    if (refreshing) notice.text = failure else refresh(failure)
                }
            }
        }
    }

    private fun refresh(message: String = "") {
        perform(message, { Triple(settings(), rows(), autoFolder()) }, refreshing = true) { (setting, rows, currentFolder) ->
            autoFolder = currentFolder
            folder.text = currentFolder?.let { mobileText("自动整理文件夹：$it", "Automatic cleanup folder: $it") } ?: mobileText("选择自动整理的相册文件夹（可选）", "Choose an automatic cleanup folder (optional)")
            enabled = setting.first; days = setting.second; entries = rows; loaded = true
            val ready = rows.count { it.state == "ready" }; val localPreviewOnly = rows.count { it.state == "released" }
            status.text = mobileText("空间管理：", "Storage management: ") + (if (enabled) mobileText("已开启", "On") else mobileText("已关闭", "Off")) +
                mobileText("　｜　保留 $days 天\n待释放 $ready 张　仅保留预览 $localPreviewOnly 张", " · Keep for $days days\nReady to remove: $ready · Preview only: $localPreviewOnly")
            notice.text = message
            period.text = mobileText("手机保留原图：$days 天", "Keep originals for $days days")
            toggle.text = if (enabled) mobileText("关闭空间管理", "Disable storage management") else mobileText("开启空间管理", "Enable storage management")
            adapter.notifyDataSetChanged(); controls()
        }
    }

    private fun controls() {
        if (!::adapter.isInitialized) return
        val active = loaded && !busy && !enabling && !consenting && !pickingFolder
        toggle.isEnabled = active; period.isEnabled = active; folder.isEnabled = active && (enabled || autoFolder != null)
        scan.isEnabled = active && enabled
        release.isEnabled = scan.isEnabled && entries.any { it.state == "ready" }
    }

    private fun folderOptions() {
        val current = autoFolder
        val builder = AlertDialog.Builder(this).setTitle(mobileText("自动整理相册文件夹", "Automatic album cleanup"))
            .setMessage((current?.let { mobileText("已选择：$it\n\n", "Selected: $it\n\n") } ?: "") +
                mobileText("请选择手机上存放照片的相册文件夹，例如 DCIM/Camera。开启后，云舱会在后台移除这个文件夹内已到期、已归档并核验过的手机原图，不再逐张询问。其他位置的原图仍需手动确认。", "Choose the photo folder on your phone, such as DCIM/Camera. Cloustra will automatically remove expired originals from this folder after archiving and verification, without asking again for each photo. Other folders still require manual confirmation."))
            .setNegativeButton(mobileText("取消", "Cancel"), null)
        if (enabled) builder.setPositiveButton(if (current == null) mobileText("选择文件夹", "Choose folder") else mobileText("更换文件夹", "Change folder")) { _, _ ->
            val picker = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
            try {
                pickingFolder = true; controls(); startActivityForResult(picker, FOLDER)
            } catch (e: Exception) {
                pickingFolder = false; controls(); notice.text = mobileText("系统无法打开文件夹选择器。", "Can’t open the folder picker.")
            }
        }
        if (current != null) builder.setNeutralButton(mobileText("停止自动整理此文件夹", "Stop automatic cleanup for this folder")) { _, _ ->
            perform(mobileText("正在取消文件夹授权…", "Revoking folder access…"), { setAutoFolder(null) }) { refresh(mobileText("此文件夹不再自动释放原图。", "Originals in this folder will no longer be removed automatically.")) }
        }
        builder.show()
    }

    private fun chooseRelease() {
        perform(mobileText("正在核对待释放列表…", "Checking originals to remove…"), { pending().filter { it.state == "ready" }.take(PhotoReleaseConsent.LIMIT) }) { batch ->
            if (!started || batch.isEmpty()) { refresh(mobileText("没有可释放的原图。", "No originals are ready to remove.")); return@perform }
            val size = Formatter.formatShortFileSize(this, batch.sumOf { it.size })
            AlertDialog.Builder(this).setTitle(mobileText("释放 ${batch.size} 张照片的手机原图？", "Remove ${batch.size} originals from this phone?"))
                .setMessage(mobileText("原图共 $size。释放后，这些原图将从系统相册移除，可以在云舱里查看预览或取回原图。\n\n", "Originals total $size. They will be removed from the system gallery. You can still view previews and retrieve originals in Cloustra.\n\n") +
                    batch.take(4).joinToString("\n") { it.name } + if (batch.size > 4) mobileText("\n等 ${batch.size} 张照片", "\n${batch.size} photos in total") else "")
                .setNegativeButton(mobileText("保留原图", "Keep originals"), null).setPositiveButton(mobileText("继续系统确认", "Continue to system confirmation")) { _, _ ->
                    if (Build.VERSION.SDK_INT < 30) return@setPositiveButton
                    try {
                        val token = MediaStore.createWriteRequest(contentResolver, batch.map { it.uri })
                        requested = PhotoReleaseConsent.capture(jobId, batch.map { it.releaseIdentity() }); consenting = true; controls()
                        startIntentSenderForResult(token.intentSender, RELEASE, null, 0, 0, 0)
                    } catch (e: Exception) {
                        requested = null; consenting = false; controls()
                        notice.text = e.localizedMessage ?: mobileText("无法请求系统授权，本次未移除原图。", "Couldn’t request permission. No originals were removed.")
                    }
                }.show()
        }
    }

    @Deprecated("Activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (!::adapter.isInitialized) return
        if (requestCode == FOLDER) {
            val wasPicking = pickingFolder
            pickingFolder = false; controls()
            val uri = data?.data
            val required = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            when {
                !wasPicking || resultCode != RESULT_OK || uri == null -> refresh(mobileText("未更改自动整理文件夹。", "Automatic cleanup folder unchanged."))
                data.flags and required != required -> refresh(mobileText("未取得此文件夹的读写权限，未更改设置。", "Read and write access was not granted. Settings are unchanged."))
                else -> perform(mobileText("正在保存文件夹授权…", "Saving folder access…"), { setAutoFolder(uri) }) { refresh(mobileText("已保存。符合条件的照片将在后台整理。", "Saved. Eligible photos will be processed in the background.")) }
            }
            return
        }
        if (requestCode != RELEASE) return
        val approved = requested
        requested = null; consenting = false; controls()
        if (resultCode != RESULT_OK || approved == null) {
            refresh(mobileText("未释放照片，手机原图仍然保留。", "No photos removed. Originals are still on your phone.")); return
        }
        perform(mobileText("正在逐张重新校验后释放原图…", "Verifying each original again before removing it…"), {
            val exact = pending().filter { it.state == "ready" && approved.allows(jobId, it.releaseIdentity()) }
            release(exact)
        }) { count -> refresh(mobileText("本次已释放 $count 张原图，其余照片未更改。", "Originals removed: $count. Other photos are unchanged.")) }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out); out.putString("job", jobId); out.putInt("days", days); out.putBoolean("enabling", enabling)
        out.putBoolean("pickingFolder", pickingFolder)
        requested?.let {
            out.putString("consentJob", it.job); out.putStringArrayList("keys", ArrayList(it.stamps.keys))
            out.putStringArrayList("stamps", ArrayList(it.stamps.values))
        }
    }

    override fun onResume() {
        super.onResume(); started = true
        if (::adapter.isInitialized && !busy && !enabling && !consenting && !pickingFolder) refresh()
    }
    override fun onPause() { started = false; super.onPause() }
    override fun onDestroy() { thumbnails.shutdownNow(); super.onDestroy() }

    private fun state(row: SaverRow) = when (row.state) {
        "ready" -> mobileText("原图仍在手机 · 待释放", "Original on phone · Ready to remove")
        "waiting" -> mobileText("保留期限内 · 原图仍在手机", "Within retention period · Original on phone")
        "released" -> mobileText("仅保留预览 · 原图在主机", "Preview only · Original on host")
        "restored" -> mobileText("已取回原图", "Original restored")
        "releasing" -> mobileText("等待原相册可用", "Waiting for the original album")
        "restoring" -> mobileText("正在取回原图", "Retrieving original")
        else -> mobileText("状态待确认", "Status unconfirmed")
    }
    private fun showPreview(row: SaverRow) {
        if (busy || !loaded || enabling || consenting || pickingFolder) return
        perform(mobileText("正在打开本地预览…", "Opening local preview…"), { decode(row.preview, 1280) }) { bitmap ->
            if (!started) return@perform
            notice.text = ""
            val image = ImageView(this).apply {
                adjustViewBounds = true; maxHeight = (resources.displayMetrics.heightPixels * .56).toInt()
                scaleType = ImageView.ScaleType.FIT_CENTER; setImageBitmap(bitmap); contentDescription = row.name
            }
            val dialog = AlertDialog.Builder(this).setTitle(row.name).setView(image).setMessage(state(row) + if (bitmap == null) mobileText(" · 本地预览无法显示", " · Preview unavailable") else "").setNegativeButton(mobileText("关闭", "Close"), null)
            if (row.state in setOf("ready", "released", "restored")) dialog.setPositiveButton(mobileText("取回原图到相册", "Restore original to gallery")) { _, _ ->
                perform(mobileText("正在下载并校验原图…", "Downloading and verifying original…"), { restore(row) }) { refresh(mobileText("原图已取回，可以在系统相册中查看。", "Original restored to the system gallery.")) }
            }
            dialog.show()
        }
    }

    private fun decode(file: File, maxSide: Int): Bitmap? {
        val opt = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, opt)
        if (opt.outWidth <= 0 || opt.outHeight <= 0) return null
        var sample = 1
        while (maxOf(opt.outWidth, opt.outHeight) / sample > maxSide * 2) sample *= 2
        return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    private inner class Previews : BaseAdapter() {
        // ListView binds visible rows only; only a few small bitmaps survive scrolling.
        private val cache = object : LruCache<String, Bitmap>(2 * 1024 * 1024) {
            override fun sizeOf(key: String, value: Bitmap) = value.byteCount
        }
        override fun getCount() = entries.size
        override fun getItem(position: Int) = entries[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val view = convertView as? LinearLayout ?: LinearLayout(this@PhotoSaverActivity).apply {
                setBackgroundColor(ui.surface)
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), dp(4), dp(16), dp(4))
                layoutParams = AbsListView.LayoutParams(-1, dp(76))
                addView(ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_CROP }, dp(64), dp(64))
                addView(TextView(context).apply { setPadding(dp(12), 0, 0, 0); maxLines = 3; textSize = 15f })
            }
            val row = getItem(position)
            val key = row.preview.path
            val image = view.getChildAt(0) as ImageView
            val cached = cache.get(key)
            image.tag = key
            image.setImageBitmap(cached)
            if (cached == null && !thumbnails.isShutdown) thumbnails.execute {
                val thumb = cache.get(key) ?: decode(row.preview, 96)?.also { cache.put(key, it) }
                if (thumb != null) runOnUiThread {
                    if (!isDestroyed && image.tag == key) image.setImageBitmap(thumb)
                }
            }
            (view.getChildAt(1) as TextView).text = row.name + "\n" + state(row) + " · " + Formatter.formatShortFileSize(this@PhotoSaverActivity, row.size)
            return view
        }
    }
}
