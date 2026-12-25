package com.cloustra.workspace

import android.app.Activity
import android.app.Instrumentation
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.View
import android.webkit.CookieManager
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncStore
import com.cloustra.sync.sha256
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import kotlin.random.Random

/** Opt-in instrumentation on a disposable AVD, using a test-only HTTPS host backed by SyncHostLibrary. */
class SaverDeviceChecks : Instrumentation() {
    private lateinit var args: Bundle
    override fun onCreate(arguments: Bundle) { super.onCreate(arguments); args = arguments; start() }
    override fun onStart() {
        val phoneCheck = args.getString("phase")
        if (phoneCheck == "backup-layout") {
            checkBackupOverviewLayout()
            return
        }
        if (phoneCheck == "harness" || phoneCheck == "phone-tools") {
            PhoneAssistantChecks(this).run(phoneCheck, args.getString("synthetic") == "yes")
            return
        }
        val output = Bundle()
        try {
            val ctx = targetContext
            val home = ctx.getString(R.string.workspace_url)
            check(args.getString("synthetic") == "yes" && Build.MODEL.contains("sdk",true) &&
                home == "https://10.0.2.2:28443/") { "This check is only for a disposable synthetic AVD and host" }
            val test = ctx.getSharedPreferences("synthetic-device-test",0)
            val stage = args.getString("phase","roundtrip")
            val cookie = "__Host-cloustra-account=" + "A".repeat(43)
            runOnMainSync { CookieManager.getInstance().setCookie(home,"$cookie; Path=/; Secure; HttpOnly"); CookieManager.getInstance().flush() }
            val api = SyncApi(home,cookie,"qa-csrf")
            val server = api.json("account/session")
            val id = if (stage in setOf("tree","external")) test.getString("job",null)!! else UUID.randomUUID().toString()
            val saver = PhotoSaver(ctx,id,now={ System.currentTimeMillis() + 16 * SaverPolicy.DAY })
            if (stage == "external") {
                // The host pushes a generated JPEG via adb and asks MediaScanner to index it.
                // Unlike insert() by this instrumentation, it is not owned by the workspace.
                val name = "Tier-SAF-QA.jpg"
                val expected = args.getString("sha256") ?: error("Missing synthetic source hash")
                val resolver = ctx.contentResolver
                check(saver.autoFolder() == "primary:Pictures/Cloustra-QA")
                val images = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                val uri = resolver.query(images,arrayOf("_id","owner_package_name"),
                    "_display_name=? AND relative_path=?",arrayOf(name,"Pictures/Cloustra-QA/"),null)!!.use { c ->
                    check(c.count == 1 && c.moveToFirst() && c.getString(1) != ctx.packageName) { "Expected one independently created synthetic photo" }
                    android.content.ContentUris.withAppendedId(images,c.getLong(0))
                }
                val bytes = resolver.openInputStream(MediaStore.setRequireOriginal(uri))!!.use { it.readBytes() }
                check(bytes.sha256() == expected)
                SyncStore(ctx).use { store ->
                    val binding = store.job(id)!!.getString("binding")
                    store.saveEntry(id,uri.toString(),entry(ctx,uri,backup(api,binding,name,bytes)))
                }
                check(saver.scan() > 0)
                val row = saver.pending().first { it.name == name }
                check(saver.automatic() > 0 && saver.rows().any { it.key == row.key && it.state == "released" && it.preview.isFile })
                check(resolver.query(uri,arrayOf("_id"),null,null,null)!!.use { !it.moveToFirst() })
                saver.restore(row)
                val saved = SaverCatalog(ctx).use { it.all(id).single { item -> item.getString("key") == row.key } }
                val restored = android.net.Uri.parse(saved.getString("reserved"))
                check(resolver.openInputStream(MediaStore.setRequireOriginal(restored))!!.use { it.readBytes().sha256() } == expected)
                output.putString("external","non-app-owned MediaStore original, real persisted folder grant, offline preview, exact restored SHA: OK")
            } else if (stage == "tree") {
                check(saver.autoFolder()?.contains("Cloustra-QA") == true) { "First grant Pictures/Cloustra-QA in the app's real Android picker" }
                check(saver.scan() >= 0)
                check(saver.automatic() > 0) { "no synthetic file released through the persisted tree" }
                val row = saver.rows().first { it.state == "released" }
                saver.restore(row)
                output.putString("tree","SAF release and verified restore: " + row.name)
            } else {
                val device = UUID.randomUUID().toString()
                val create = JSONObject().put("requestId",id).put("deviceId",device).put("name","Synthetic photos")
                    .put("platform","android").put("source","photos").put("mode","backup")
                val binding = api.json("files/sync/bindings","POST",create).getString("id")
                val job = JSONObject().put("id",id).put("photosOnly",true).put("source","photos").put("home",home)
                    .put("accountId",server.getJSONObject("account").getString("id")).put("hostId",server.getString("hostId"))
                    .put("mode","backup").put("binding",binding).put("cookie",cookie).put("csrf","qa-csrf")
                    .put("paused",false).put("name","Synthetic photos").put("state","已同步")
                    .put("sessionId",server.getJSONObject("session").getString("id"))
                SyncStore(ctx).use { it.saveJob(job) }
                val resolver = ctx.contentResolver
                val random = Random(419)
                val pixels = IntArray(1300*860) { random.nextInt() or 0xff000000.toInt() }
                val bitmap = Bitmap.createBitmap(pixels,1300,860,Bitmap.Config.ARGB_8888)
                val sha = mutableMapOf<String,String>()
                for (ext in listOf("jpg","png")) {
                    val mime = if (ext == "jpg") "image/jpeg" else "image/png"
                    val name = "sample-${id.take(8)}.$ext"
                    val values = ContentValues().apply { put("_display_name",name);put("mime_type",mime);put("relative_path","Pictures/Cloustra-QA/");put("is_pending",1) }
                    val uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),values)!!
                    resolver.openOutputStream(uri)!!.use { check(bitmap.compress(if (ext == "jpg") Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG,96,it)) }
                    if (ext == "jpg") resolver.openFileDescriptor(uri,"rw")!!.use { fd ->
                        android.media.ExifInterface(fd.fileDescriptor).apply {
                            setAttribute(android.media.ExifInterface.TAG_ORIENTATION,"6"); saveAttributes()
                        }
                    }
                    check(resolver.update(uri, ContentValues().apply { put("is_pending",0) },null,null) == 1)
                    val bytes = resolver.openInputStream(MediaStore.setRequireOriginal(uri))!!.use { it.readBytes() }
                    val hash = bytes.sha256()
                    sha[name] = hash
                    val remote = backup(api,binding,name,bytes)
                    SyncStore(ctx).use { it.saveEntry(id,uri.toString(),entry(ctx,uri,remote)) }
                }
                bitmap.recycle()
                check(saver.settings() == (false to 15))
                saver.configure(true,15)
                check(PhotoSaver(ctx,id).scan() == 0) { "A newly added photo was eligible in real time" }
                check(saver.scan() == 2)
                val rows = saver.pending()
                check(rows.size == 2 && rows.all { it.preview.length() < it.size && BitmapFactory.decodeFile(it.preview.path)?.let { b ->
                    val ok = maxOf(b.width,b.height) == 1024 && (b.height > b.width) == it.name.endsWith(".jpg"); b.recycle();ok } == true })
                val jpg = rows.first { it.name.endsWith(".jpg") }
                check(saver.release(listOf(jpg)) == 1)
                check(resolver.query(jpg.uri,arrayOf("_id"),null,null,null)!!.use { !it.moveToFirst() })
                check(saver.rows().any { it.key == jpg.key && it.state == "released" && it.preview.isFile })
                saver.restore(jpg)
                val restored = SaverCatalog(ctx).use { it.all(id).first { r -> r.getString("key") == jpg.key } }
                val uri = android.net.Uri.parse(restored.getString("reserved"))
                check(resolver.openInputStream(MediaStore.setRequireOriginal(uri))!!.use { it.readBytes().sha256() } == sha[jpg.name])
                val png = rows.first { it.name.endsWith(".png") }
                check(saver.release(listOf(png.copy(preview=jpg.preview))) == 0) { "Stale consent was accepted" }
                test.edit().putString("job",id).commit()
                output.putString("roundtrip","age threshold, JPEG/PNG previews, album release, offline preview, exact restore, stale consent: OK")
                output.putString("job",id)
            }
            output.putString("stream","PASS " + output.toString())
            finish(Activity.RESULT_OK,output)
        } catch (e: Throwable) { output.putString("stream",e.stackTraceToString()); finish(Activity.RESULT_CANCELED,output) }
    }

    private fun checkBackupOverviewLayout() {
        val output = Bundle()
        try {
            val ctx = targetContext
            check(args.getString("synthetic") == "yes" && ctx.getString(R.string.workspace_url) ==
                "https://layout-test.invalid/") { "Use the offline backup layout test build" }
            val activity = startActivitySync(Intent(ctx, MobileBackupActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            lateinit var height: Pair<Int, Int>
            try {
                runOnMainSync {
                    val ui = BackupUi(activity)
                    val card = BackupOverview(ui).view
                    card.measure(View.MeasureSpec.makeMeasureSpec(ui.dp(360), View.MeasureSpec.EXACTLY),
                        View.MeasureSpec.makeMeasureSpec(ui.dp(640), View.MeasureSpec.AT_MOST))
                    val divider = (0 until card.childCount).map(card::getChildAt).single { it.javaClass == View::class.java }
                    height = divider.measuredHeight to ui.dp(1)
                }
                check(height.first == height.second) {
                    "Backup overview divider measured ${height.first}px, expected ${height.second}px"
                }
            } finally { runOnMainSync { activity.finish() } }
            output.putString("stream", "PASS backup overview divider fits a bounded viewport")
            finish(Activity.RESULT_OK, output)
        } catch (e: Throwable) { output.putString("stream", e.stackTraceToString()); finish(Activity.RESULT_CANCELED, output) }
    }

    private fun entry(ctx: android.content.Context, uri: android.net.Uri, remote: JSONObject): JSONObject {
        val photo = TierMedia(ctx).inspect(uri.toString())!!
        return JSONObject().put("key",uri.toString()).put("path",remote.getString("path"))
            .put("hash",remote.getString("sha256")).put("remote",remote)
            .put("stamp","${photo.size}:${photo.modifiedSeconds}:${photo.generationModified}")
    }

    private fun backup(api: SyncApi, binding: String, name: String, bytes: ByteArray): JSONObject {
        val upload = UUID.randomUUID().toString()
        val blocks = (bytes.indices step (1024*1024)).map { bytes.copyOfRange(it,minOf(bytes.size,it+1024*1024)) }
        val prefix = "files/sync/bindings/$binding/uploads"
        api.json(prefix,"POST",JSONObject().put("requestId",upload).put("path","照片/$name").put("size",bytes.size)
            .put("sha256",bytes.sha256()).put("blocks",JSONArray(blocks.map { it.sha256() })))
        blocks.forEachIndexed { i, block -> api.call("$prefix/$upload/blocks/$i","PUT",bytes=block) }
        return api.json("$prefix/$upload/commit","POST",JSONObject().put("requestId",UUID.randomUUID().toString())).getJSONObject("file")
    }
}
