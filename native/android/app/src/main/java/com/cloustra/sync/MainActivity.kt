package com.cloustra.sync

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.widget.*
import org.json.JSONObject
import java.net.URI
import java.util.UUID
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private lateinit var home: EditText
    private lateinit var name: EditText
    private lateinit var mode: Spinner
    private lateinit var folders: Spinner
    private lateinit var wifi: CheckBox
    private lateinit var message: TextView
    private lateinit var jobs: LinearLayout
    private lateinit var web: WebView
    private var openedHome: URI? = null
    private val executor=Executors.newSingleThreadExecutor()
    private val handler=Handler(Looper.getMainLooper())
    private val roots=mutableListOf<Pair<String,String>>("" to "新建独立目标文件夹")
    private var connected:Triple<String,String,String>?=null
    private val backupSources = linkedMapOf("photos" to "照片", "videos" to "视频", "audio" to "音频",
        "contacts" to "通讯录", "calendar" to "日历")
    private data class PendingAccess(val host: Triple<String, String, String>, val source: String, val previous: JSONObject? = null)
    private var pendingAccess: PendingAccess? = null
    private val refresh=object:Runnable{override fun run(){showJobs();handler.postDelayed(this,5000)}}
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            setBackgroundColor(getColor(R.color.workspace_canvas))
            setPadding(dp(16), dp(12), dp(16), dp(16))
        }
        layout.addView(TextView(this).apply {
            text = "备份与同步"
            textSize = 22f
            setTextColor(getColor(R.color.workspace_ink))
            setPadding(0, 0, 0, dp(8))
        })
        home=EditText(this).apply{hint="目标主机的 HTTPS 电脑入口";inputType=android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI;textSize=14f;setSingleLine(true);setText(getPreferences(0).getString("home",""))};layout.addView(home)
        val login=Button(this).apply{text="打开主机并登录";setOnClickListener{openLogin()}};layout.addView(login)
        web=WebView(this).apply{
            settings.javaScriptEnabled=true;settings.domStorageEnabled=true;settings.allowFileAccess=false;settings.allowContentAccess=false
            settings.userAgentString += " CloustraFileSyncAndroid/1 CloustraMobileBackupAndroid/1"
            CookieManager.getInstance().setAcceptThirdPartyCookies(this,false)
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val actual = runCatching { URI(request.url.toString()) }.getOrNull() ?: return true
                    val target = openedHome ?: return true
                    if (target.isBackupEntry(actual, request.isForMainFrame, request.hasGesture())) {
                        if (currentConnection()?.first == target.toString()) chooseBackup()
                        else message.text = "请先确认当前主机连接，再选择备份来源。"
                        return true
                    }
                    return !target.allowsLoginNavigation(actual)
                }

                override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                    val target = openedHome ?: return
                    val failed = runCatching { URI(request.url.toString()) }.getOrNull() ?: return
                    val portal = target.accountPortalOnFailure(failed, request.isForMainFrame, response.statusCode) ?: return
                    message.text = "请在上方登录云舱帐号，然后点击「确认连接并读取文件夹」。"
                    view.loadUrl(portal.toString())
                }

                override fun onPageFinished(view: WebView, url: String) { lockChangedSessions() }
            }
        }
        val viewport = resources.configuration.screenHeightDp
        layout.addView(web, LinearLayout.LayoutParams(-1, dp((viewport / 2).coerceIn(224, 440))))
        layout.addView(Button(this).apply{text="确认连接并读取文件夹";setOnClickListener{connect()}})
        name=EditText(this).apply{hint="来源名称";setText("${Build.MODEL} 的文件")};layout.addView(name)
        mode=Spinner(this).apply{adapter=ArrayAdapter(this@MainActivity,android.R.layout.simple_spinner_dropdown_item,listOf("单向备份","双向同步"))};layout.addView(mode)
        folders=Spinner(this);updateFolders();layout.addView(folders)
        wifi=CheckBox(this).apply{text="仅在 Wi-Fi 等非计费网络备份，电量不足时等待";isChecked=true};layout.addView(wifi)
        layout.addView(LinearLayout(this).apply {
            addView(Button(this@MainActivity).apply { text = "选择文件夹"; setOnClickListener { requestSource("folder") } })
            addView(Button(this@MainActivity).apply { text = "手机数据备份"; setOnClickListener { chooseBackup() } })
        })
        message=TextView(this).apply{text="来源删除不清理主机备份；双向删除会同步。手机后台任务由系统调度。"};layout.addView(message)
        jobs=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL};layout.addView(jobs)
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; isFillViewport = true; addView(layout) })
    }
    private fun normalizedHome():String{val value=URI(home.text.toString().trim());require(value.scheme=="https"&&value.host!=null&&value.userInfo==null&&value.query==null&&value.fragment==null){"请输入正常 HTTPS 电脑入口"};return if(value.toString().endsWith('/'))value.toString()else "$value/"}
    private fun openLogin() {
        runCatching {
            val url = normalizedHome()
            openedHome = URI(url)
            connected = null
            pendingAccess = null
            getPreferences(0).edit().putString("home", url).apply()
            web.loadUrl(url, mapOf("X-Cloustra-Account" to "1"))
        }.onFailure { message.text = it.message }
    }
    private fun cookie(url: String) = SyncApi.sessionCookie(url)
    private fun currentConnection(): Triple<String, String, String>? {
        val connection = connected ?: return null
        if (runCatching { normalizedHome() }.getOrNull() != connection.first || cookie(connection.first) != connection.second) {
            connected = null
            return null
        }
        return connection
    }
    private fun lockChangedSessions(){
        val target=runCatching{URI(normalizedHome())}.getOrNull()?:return;val current=cookie(target.toString())
        executor.execute{runCatching{SyncStore(this).use{store->for(job in store.jobs()){
            val own=URI(job.getString("home"));if(own.host==target.host&&own.port==target.port&&job.optString("cookie").isNotEmpty()&&job.optString("cookie")!=current){
                job.put("paused",true).put("authRequired",true).put("cookie","").put("csrf","").put("state","登录已变化，请重新授权");store.saveJob(job);SyncWorker.pause(this,job.getString("id"))
            }
        }}}}
    }
    private fun connect(){
        val url=runCatching{normalizedHome()}.getOrElse{message.text=it.message;return}
        if (URI(url).rawPath.trimEnd('/') == "/account") {
            message.text = "登录后请把顶部地址改为目标主机入口，再点「确认连接并读取文件夹」。"
            return
        }
        if (openedHome?.toString() != url) { message.text = "请先打开并登录上方主机地址"; return }
        val credentials=cookie(url);if(credentials.isEmpty()){message.text="请先在上方主机页面登录或配对";return}
        message.text="正在核对主机…"
        executor.execute{runCatching{val csrf=SyncApi.credentials(url,credentials);val list=SyncApi(url,credentials,csrf).json("files?view=files");Triple(csrf,list,credentials)}.onSuccess{(csrf,list,cookies)->runOnUiThread{if(openedHome?.toString()!=url || cookie(url)!=cookies || runCatching { normalizedHome() }.getOrNull()!=url)return@runOnUiThread;connected=Triple(url,cookies,csrf);roots.clear();roots.add("" to "新建独立目标文件夹");val items=list.getJSONArray("items");for(i in 0 until items.length()){val item=items.getJSONObject(i);if(item.getString("kind")=="folder")roots.add(item.getString("id") to item.getString("name"))};updateFolders();message.text="已连接。两端双向同步请选择同一目标文件夹。"}}.onFailure{runOnUiThread{message.text=it.message}}}
    }
    private fun updateFolders(){folders.adapter=ArrayAdapter(this,android.R.layout.simple_spinner_dropdown_item,roots.map{it.second})}
    private fun chooseBackup() {
        val connection = currentConnection() ?: run { message.text = "请先确认主机连接"; return }
        val sources = backupSources.keys.toList()
        AlertDialog.Builder(this).setTitle("单向备份到 " + connection.first)
            .setItems(backupSources.values.toTypedArray()) { _, index ->
                if (connection == currentConnection()) requestSource(sources[index])
                else message.text = "登录或主机已变化，请重新确认连接"
            }.setNegativeButton("取消", null).show()
    }

    private fun requestSource(source: String, previous: JSONObject? = null) {
        val connection = currentConnection() ?: run { message.text = "请先确认主机连接"; return }
        if (previous != null && previous.getString("home") != connection.first) {
            message.text = "请重新连接任务原主机"
            return
        }
        pendingAccess = PendingAccess(connection, source, previous)
        if (source == "folder") {
            val writable = previous?.getString("mode")?.let { it == "two-way" } ?: (mode.selectedItemPosition == 1)
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                (if (writable) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags), 42)
            return
        }
        val permissions = MobileBackupAccess.permissions(source, Build.VERSION.SDK_INT)
        if (permissions.isEmpty()) { pendingAccess = null; return }
        requestPermissions(permissions.toTypedArray(), 43)
    }

    private fun finishAccess(request: PendingAccess, uri: String? = null) {
        if (request.host != currentConnection()) { message.text = "主机或登录已变化，未启用备份"; return }
        val previous = request.previous
        if (previous == null) createJob(request.source, uri) else resumeAuthorized(previous)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 43) return
        val request = pendingAccess ?: return
        pendingAccess = null
        val grants = permissions.filter { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }.toSet()
        if (grantResults.isEmpty() || !MobileBackupAccess.permits(request.source, Build.VERSION.SDK_INT, grants)) {
            message.text = "未授权该来源，未启用备份"
            return
        }
        finishAccess(request)
    }

    @Deprecated("Activity result compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 42) return
        val request = pendingAccess ?: return
        pendingAccess = null
        if (resultCode != RESULT_OK || request.host != currentConnection() || request.source != "folder") return
        val uri = data?.data ?: return
        runCatching {
            require(request.previous == null || request.previous.getString("uri") == uri.toString()) { "请重新选择原任务文件夹" }
            val writable = request.previous?.getString("mode")?.let { it == "two-way" } ?: (mode.selectedItemPosition == 1)
            val needed = Intent.FLAG_GRANT_READ_URI_PERMISSION or (if (writable) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
            require((data.flags and needed) == needed) { "此目录未授予任务所需权限" }
            contentResolver.takePersistableUriPermission(uri, needed)
            finishAccess(request, uri.toString())
        }.onFailure { message.text = it.message }
    }
    private fun createJob(source: String, uri: String?) {
        val connection = currentConnection() ?: return
        val backup = MobileDataSources.requiresBackup(source) || mode.selectedItemPosition == 0
        val target = if (backup) "" else roots[folders.selectedItemPosition].first
        val id = UUID.randomUUID().toString()
        val prefs = getPreferences(0)
        val deviceId = prefs.getString("deviceId", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("deviceId", it).apply()
        }
        val sourceName = backupSources[source]?.let { Build.MODEL + " " + it } ?: name.text.toString().trim().take(180)
        if (sourceName.isEmpty()) { message.text = "请输入来源名称"; return }
        val secret = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
        val job = JSONObject().put("id", id).put("deviceId", deviceId)
            .put("deviceSecret", android.util.Base64.encodeToString(secret,
                android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING))
            .put("home", connection.first).put("cookie", connection.second).put("csrf", connection.third)
            .put("name", sourceName).put("photosOnly", source == "photos").put("source", source).put("uri", uri ?: "")
            .put("mode", if (backup) "backup" else "two-way").put("rootId", target).put("wifiOnly", wifi.isChecked)
            .put("paused", false).put("state", "等待系统调度")
        SyncStore(this).use { store ->
            if (store.jobs().any {
                if (source == "folder") it.optString("uri") == uri
                else it.getString("source") == source && it.getString("home") == connection.first
            }) {
                message.text = "此来源已有任务，请恢复原任务"
                return
            }
            store.saveJob(job)
        }
        SyncWorker.schedule(this, id, wifi.isChecked)
        message.text = if (backup) "已启用单向备份。来源删除和权限缩小不会删除主机备份。"
            else "已启用双向同步。可恢复副本保存在授权目录内的隐藏文件中。"
        showJobs()
    }
    private fun resumeAuthorized(job: JSONObject){
        val connection=currentConnection();if(connection==null||connection.first!=job.getString("home")){message.text="请先在上方登录并确认原主机连接";return}
        executor.execute{runCatching{
            val api=SyncApi(connection.first,connection.second,connection.third) {
                check(cookie(connection.first) == connection.second) { "登录已变化，请重新授权" }
            };val proof=JSONObject().put("requestId",UUID.randomUUID().toString()).put("deviceId",job.getString("deviceId")).put("deviceSecret",job.getString("deviceSecret"))
            if(job.optString("binding").isNotEmpty())api.json(api.path(job.getString("binding"),"rebind"),"POST",proof)
            else try{val recovered=api.json("files/sync/recover","POST",proof);job.put("binding",recovered.getString("id"))}catch(error:SyncHttpError){if(error.status!=404)throw error}
            check(cookie(connection.first) == connection.second) { "登录已变化，请重新授权" }
            job.put("cookie",connection.second).put("csrf",connection.third).put("paused",false).put("authRequired",false).put("state","等待重新核对");SyncStore(this).use{store->
                check(store.replaceControl(job)) { "任务设置已变化，请重试" }
            };SyncWorker.schedule(this,job.getString("id"),job.optBoolean("wifiOnly",true))
        }.onSuccess{runOnUiThread{showJobs();message.text="已重新授权，保留已有文件并核对基线"}}.onFailure{runOnUiThread{message.text=it.message}}}
    }
    private fun showJobs() {
        jobs.removeAllViews()
        runCatching {
            SyncStore(this).use { store ->
                for (job in store.jobs()) {
                    val id = job.getString("id")
                    val paused = job.optBoolean("paused")
                    val row = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 8, 0, 8) }
                    row.addView(TextView(this).apply {
                        text = job.getString("name") + " · " + job.optString("state") + "\n" +
                            job.getString("home") + "\n" + job.optString("error", "")
                    })
                    row.addView(Button(this).apply {
                        text = if (job.optBoolean("authRequired")) "重新授权并恢复" else if (paused) "恢复" else "暂停"
                        setOnClickListener {
                            if (job.optBoolean("authRequired")) {
                                requestSource(job.getString("source"), job)
                                return@setOnClickListener
                            }
                            val updated = SyncStore(this@MainActivity).use { active ->
                                active.updateJob(id) {
                                    if (!it.optBoolean("authRequired")) it.put("paused", !paused).put("state", if (paused) "等待系统调度" else "已暂停")
                                }
                            } ?: return@setOnClickListener
                            if (updated.optBoolean("paused")) SyncWorker.pause(this@MainActivity, id)
                            else SyncWorker.schedule(this@MainActivity, id, updated.optBoolean("wifiOnly", true))
                            showJobs()
                        }
                    })
                    if (!paused) row.addView(Button(this).apply {
                        text = "立即核对"
                        setOnClickListener { SyncWorker.enqueueNow(this@MainActivity, id); message.text = "已提交，等待设备满足网络和电量条件。" }
                    })
                    jobs.addView(row)
                }
            }
        }.onFailure { message.text = "无法读取设备私有同步状态" }
    }
    override fun onResume(){super.onResume();handler.post(refresh)}
    override fun onPause(){handler.removeCallbacks(refresh);super.onPause()}
    override fun onDestroy(){executor.shutdownNow();web.destroy();super.onDestroy()}
}
