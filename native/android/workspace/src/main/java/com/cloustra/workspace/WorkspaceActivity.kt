package com.cloustra.workspace

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import com.cloustra.sync.SyncApi
import com.cloustra.sync.SyncHttpError
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.Future
import javax.net.ssl.HttpsURLConnection

class WorkspaceActivity : Activity() {
    private val accountEntry by lazy { WorkspaceTarget.selectsHost(this) }
    private val home by lazy { Uri.parse(getString(R.string.workspace_url)) }
    private val portal by lazy { home.buildUpon().path("/account/").build() }
    private val session by lazy { home.buildUpon().path("/api/account/session").build() }
    private val homeUri by lazy { URI(home.toString()) }
    private val selection by lazy { getSharedPreferences("workspace-host-selection", MODE_PRIVATE) }
    private val hostReads = Executors.newFixedThreadPool(2)
    private var hostRead: Future<*>? = null
    private var navigation = 0L
    private var directory: WorkspaceHostDirectory? = null
    private var directoryCookie: String? = null
    @Volatile private var activeHost: WorkspaceHost? = null
    private val mobileAssets by lazy { MobileWorkspaceAssets(assets, { activeHost?.name }) { PhoneAppearance.read(applicationContext) } }
    private val workspaceRoot get() = activeHost?.root ?: homeUri
    private val accountHeaders = mapOf("X-Cloustra-Account" to "1")
    private val returnScript by lazy { assets.open("return-to-workspace.js").bufferedReader().use { it.readText() } }
    private lateinit var frame: FrameLayout
    private lateinit var web: WebView
    private lateinit var photos: Button
    private val fileChooser = WorkspaceFileChooser(this) { sameOrigin(it) || signedWorkspace(it) }
    private val mediaPermissions = WorkspaceMediaPermissions(this, ::canCapture)
    private var workspaceNavigation = false
    private var resetHistoryOnEntry = false
    private var retryPanel: View? = null

    private companion object {
        val mobileTab = Regex("chats|projects|town|discover|me")
        var workerOwner: ServiceWorkerClient? = null
    }
    private val assetWorker = object : ServiceWorkerClient() {
        override fun shouldInterceptRequest(request: WebResourceRequest) = mobileAssets.respond(workspaceRoot, request)
    }

    private var appearancePort: WebMessagePort? = null
    private lateinit var appearanceContext: android.view.ContextThemeWrapper
    private val canvasColor get() = appearanceContext.getColor(R.color.workspace_canvas)

    @Suppress("DEPRECATION")
    private fun applyAppearance() {
        appearanceContext = (PhoneAppearance.read(this) ?: PhoneAppearance.default).themedContext(this)
        val light = appearanceContext.resources.getBoolean(R.bool.workspace_light_bars)
        window.statusBarColor = canvasColor
        window.navigationBarColor = canvasColor
        val flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val decor = window.decorView
        decor.systemUiVisibility = if (light) decor.systemUiVisibility or flags else decor.systemUiVisibility and flags.inv()
        if (!::frame.isInitialized) return
        frame.setBackgroundColor(canvasColor)
        web.setBackgroundColor(canvasColor)
        val colors = appearanceContext.obtainStyledAttributes(intArrayOf(android.R.attr.colorAccent))
        val accent = colors.getColor(0, canvasColor)
        colors.recycle()
        photos.setTextColor(accent)
    }

    // No generic JS interface. Only the signed top-level document gets a port,
    // and its sole input is a validated pair of appearance enums.
    private fun connectAppearance(root: URI, attempt: Int = 0) {
        if (workspaceRoot != root || !signedWorkspace(Uri.parse(web.url.orEmpty()))) return
        // Reloading the same URL can finish the old document after the new
        // navigation has started. Always give the finished document a fresh port.
        disconnectAppearance()
        val ports = web.createWebMessageChannel()
        appearancePort = ports[0]
        var received = false
        ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (appearancePort !== ports[0] || workspaceRoot != root || !signedWorkspace(Uri.parse(web.url.orEmpty()))) return
                if (MobileLanguage.receive(this@WorkspaceActivity, message.data)) return
                val next = PhoneAppearance.parse(message.data) ?: return
                received = true
                if (next == PhoneAppearance.read(this@WorkspaceActivity)) return
                next.save(this@WorkspaceActivity)
                applyAppearance()
            }
        })
        web.postWebMessage(WebMessage("cloustra:appearance", arrayOf(ports[1])), Uri.parse(root.resolve("/").toASCIIString()))
        // Some WebViews report completion before the module's message listener
        // is active. Its initial palette acknowledges delivery, even if unchanged.
        if (attempt < 3) web.postDelayed({
            if (!received && appearancePort === ports[0] && !isDestroyed && !isFinishing)
                connectAppearance(root, attempt + 1)
        }, 300L shl attempt)
    }

    private fun disconnectAppearance() {
        appearancePort?.close()
        appearancePort = null
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyAppearance()
    }

    override fun onStart() {
        super.onStart()
        ChatRecall.refresh(this, upgrade = true)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MobileLanguage.restore(this)
        applyAppearance()
        frame = FrameLayout(this).apply { setBackgroundColor(canvasColor) }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            frame.setOnApplyWindowInsetsListener { view, insets ->
                val area = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(area.left, area.top, area.right, area.bottom)
                insets
            }
        }
        web = WebView(this).apply {
            setBackgroundColor(canvasColor)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.userAgentString = settings.userAgentString + " CloustraWorkspaceAndroid/1 CloustraMobileBackupAndroid/1 CloustraPhoneDeviceAndroid/1"
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = WorkspaceClient()
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
                    fileChooser.show(view, callback, params)
                override fun onPermissionRequest(request: PermissionRequest) = mediaPermissions.request(request)
                override fun onPermissionRequestCanceled(request: PermissionRequest) = mediaPermissions.cancel(request)
            }
        }
        photos = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
            text = mobileText("手机数据备份", "Phone backup")
            visibility = View.GONE
            setOnClickListener { startActivity(Intent(this@WorkspaceActivity, MobileBackupActivity::class.java)) }
        }
        frame.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(photos, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.END })
            addView(web, LinearLayout.LayoutParams(-1, 0, 1f))
        })
        applyAppearance()
        setContentView(frame)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::handleBack
            )
        }
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(web, false)
        workerOwner = assetWorker
        ServiceWorkerController.getInstance().setServiceWorkerClient(assetWorker)
        val saved = selection.getString("entry", null)?.let { runCatching { URI(it) }.getOrNull() }
        val owner = selection.getString("account", null)
        if (saved != null && owner != null && WorkspaceHostDirectory.candidate(homeUri, saved) &&
            SyncApi.accountCookie(home.toString()) != null) selectHost(saved, owner)
        else openWorkspace()
    }

    private fun sameOrigin(url: Uri) =
        url.scheme == "https" && url.userInfo == null && url.host.equals(home.host, ignoreCase = true) &&
            url.port.let { if (it == -1) 443 else it } == home.port.let { if (it == -1) 443 else it }

    private fun isMeeting(page: URI): Boolean {
        if (!MeetingMediaPage.matches(page)) return false
        val accountOrigin = directory?.takeIf { directoryCookie != null &&
            directoryCookie == SyncApi.accountCookie(home.toString()) }?.accountOrigin
        return listOfNotNull(homeUri, workspaceRoot, accountOrigin).any { MeetingMediaPage.sameOrigin(it, page) }
    }

    private fun canCapture(request: PermissionRequest): Boolean {
        if (retryPanel != null || isFinishing || isDestroyed) return false
        val page = runCatching { URI(web.url.orEmpty()) }.getOrNull() ?: return false
        val origin = runCatching { URI(request.origin.toString()) }.getOrNull() ?: return false
        if (!MeetingMediaPage.sameOrigin(page, origin)) return false
        return isMeeting(page) || (workspaceNavigation && MobileWorkspacePath.isEntry(workspaceRoot, page) &&
            request.resources.all { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE })
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == WorkspaceMediaPermissions.REQUEST_CODE) mediaPermissions.onResult()
    }

    private fun clearRetry() {
        retryPanel?.let(frame::removeView)
        retryPanel = null
    }

    private fun signedWorkspace(page: Uri): Boolean =
        runCatching { MobileWorkspacePath.isEntry(workspaceRoot, URI(page.toString())) }.getOrDefault(false)

    private fun openPhone(host: WorkspaceHost?, route: Uri? = null) {
        val previous = web.url
        val version = ++navigation
        val root = host?.root ?: homeUri
        val changingHost = root != workspaceRoot
        fun load(view: String?) {
            if (navigation != version || isFinishing || isDestroyed) return
            if (changingHost) resetHistoryOnEntry = true
            activeHost = host
            clearRetry()
            val entry = Uri.parse(MobileWorkspacePath.entry(root).toASCIIString()).buildUpon()
                .encodedQuery(route?.encodedQuery).encodedFragment(route?.encodedFragment)
            if (view != null && mobileTab.matches(view)) entry.encodedFragment("mobile-tab=$view")
            web.loadUrl(entry.build().toString())
        }
        if (route == null && previous != null && signedWorkspace(Uri.parse(previous)) && changingHost) {
            // Only phone presentation transfers. Projects, accounts, conversation IDs and drafts stay scoped.
            web.evaluateJavascript("""(() => {
                const selected = document.querySelector('.android-tabs [aria-current="page"]');
                return selected ? selected.getAttribute('data-tab') : 'chats';
            })()""") { encoded -> if (signedWorkspace(Uri.parse(web.url.orEmpty()))) load(encoded.trim('"')) }
        } else load(null)
    }

    private fun openWorkspace() {
        if (accountEntry) {
            openAccount()
            return
        }
        val cookie = SyncApi.accountCookie(home.toString())
        if (cookie == null) {
            val legacy = CookieManager.getInstance().getCookie(home.toString()).orEmpty().split(';')
                .any { it.trim().startsWith("__Host-butler-preview") }
            if (legacy) openPhone(null) else openAccount(login = true)
            return
        }
        val current = directory?.hostAt(homeUri)
        if (current != null && directoryCookie == cookie) openPhone(current)
        else readDirectory(::openWorkspace) { openPhone(it.hostAt(homeUri)) }
    }

    private fun remotePage(url: Uri): Boolean = activeHost?.let { host ->
        runCatching { host.contains(URI(url.toString())) }.getOrDefault(false)
    } == true

    private fun openAccount(login: Boolean = false) {
        clearRetry()
        web.loadUrl((if (login && !accountEntry) portal.buildUpon().fragment("workspace-login").build() else portal).toString(), accountHeaders)
    }

    private fun readDirectory(retry: () -> Unit, ready: (WorkspaceHostDirectory) -> Unit) {
        clearRetry()
        val version = ++navigation
        hostRead?.cancel(true)
        val cookie = SyncApi.accountCookie(home.toString())
        if (cookie == null) { openAccount(login = true); return }
        hostRead = hostReads.submit {
            val result = runCatching {
                val state = SyncApi(home.toString(), cookie, "").json("account/session")
                WorkspaceHostDirectory.read(homeUri, state, accountEntry)
            }
            runOnUiThread {
                if (version != navigation || isDestroyed || isFinishing) return@runOnUiThread
                if (SyncApi.accountCookie(home.toString()) != cookie) { openAccount(); return@runOnUiThread }
                val verified = result.getOrNull()
                if (verified != null) {
                    directory = verified
                    directoryCookie = cookie
                    ready(verified)
                } else {
                    val problem = result.exceptionOrNull()
                    val reason = if (problem is SyncHttpError && problem.status in listOf(401, 403))
                        mobileText("登录或设备授权已更新，请返回账号入口。", "Sign-in or device access changed. Return to your account.") else mobileText("暂时无法读取账号设备列表，请重试。", "Couldn’t load devices. Try again.")
                    showRetryPanel(reason, mobileText("重试读取设备列表", "Reload devices"), retry, mobileText("返回账号入口", "Back to account") to { openAccount() })
                }
            }
        }
    }

    private fun selectHost(url: URI, savedOwner: String? = null) {
        if (savedOwner == null) Toast.makeText(this, mobileText("正在切换设备…", "Switching devices…"), Toast.LENGTH_SHORT).show()
        readDirectory({ selectHost(url, savedOwner) }) { verified ->
            val target = verified.entry(url)
            if (savedOwner != null && (savedOwner != verified.accountId || target == null)) {
                selection.edit().clear().apply()
                openWorkspace()
            } else if (target != null) {
                val original = verified.hostAt(homeUri)
                if (url.rawPath == target.root.rawPath)
                    openPhone(if (original?.id == target.id && activeHost?.id != target.id) original else target)
                else { activeHost = target; web.loadUrl(url.toASCIIString()) }
            } else {
                showRetryPanel(mobileText("当前账号的设备列表没有这个工作台。", "This workspace is not on this account’s device list."), mobileText("返回设备列表", "Back to devices"), ::deviceList)
            }
        }
    }

    private fun deviceList() {
        readDirectory(::deviceList) { verified ->
            val hosts = verified.computers(homeUri)
            val current = activeHost ?: verified.hostAt(homeUri)
            val choices = hosts.map { host ->
                val title = if (host.root == homeUri) mobileText("${host.name}（原工作台）", "${host.name} (original workspace)") else host.name
                title + if (host.online) mobileText(" · 在线", " · Online") else mobileText(" · 离线", " · Offline")
            }.toTypedArray()
            AlertDialog.Builder(appearanceContext).setTitle(mobileText("切换设备", "Switch device"))
                .setSingleChoiceItems(choices, hosts.indexOfFirst { it.id == current?.id }) { dialog, index ->
                    dialog.dismiss()
                    val target = hosts[index]
                    if (directory !== verified || directoryCookie != SyncApi.accountCookie(home.toString())) deviceList()
                    else openPhone(target)
                }
                .setNegativeButton(mobileText("取消", "Cancel"), null).show()
        }
    }

    private inner class WorkspaceClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val page = request.url
            val target = runCatching { URI(page.toString()) }.getOrNull() ?: return true
            val source = Uri.parse(view.url.orEmpty())
            if (page.encodedPath in listOf("/_cloustra/android/photo-backup", "/_cloustra/android/data-backup", "/_cloustra/android/phone-device", "/_cloustra/android/switch-device")) {
                if (request.isForMainFrame && request.hasGesture() && request.method == "GET" &&
                    target.rawQuery == null && target.rawFragment == null && target.resolve("/") == workspaceRoot.resolve("/") &&
                    workspaceNavigation && signedWorkspace(source) && SyncApi.accountCookie(home.toString()) != null &&
                    (!accountEntry || activeHost != null && directoryCookie == SyncApi.accountCookie(home.toString()) &&
                        WorkspaceTarget.selected(this@WorkspaceActivity) == workspaceRoot.toASCIIString())) {
                    if (page.encodedPath == "/_cloustra/android/switch-device") {
                        if (activeHost != null) deviceList()
                        return true
                    }
                    val activity = if (page.encodedPath == "/_cloustra/android/phone-device") PhoneDeviceActivity::class.java else MobileBackupActivity::class.java
                    if (sameOrigin(source)) startActivity(Intent(this@WorkspaceActivity, activity))
                    else AlertDialog.Builder(appearanceContext).setTitle(mobileText("手机管理", "Manage phone"))
                        .setMessage(mobileText("此手机的备份与设备登记绑定在原工作台。", "Backups and device registration for this phone are linked to the original workspace."))
                        .setPositiveButton(mobileText("打开手机管理", "Manage this phone")) { _, _ -> startActivity(Intent(this@WorkspaceActivity, activity)) }
                        .setNegativeButton(mobileText("取消", "Cancel"), null).show()
                }
                return true
            }
            val allowed = sameOrigin(page) || remotePage(page) || request.isForMainFrame && isMeeting(target)
            if (!request.isForMainFrame || request.method != "GET") return !allowed
            if (sameOrigin(source) || remotePage(source)) {
                val root = workspaceRoot
                if (accountEntry && target.rawPath.orEmpty().startsWith("/computers/") &&
                    !remotePage(page)) {
                    if (request.hasGesture() && sameOrigin(page) && WorkspaceHostDirectory.candidate(homeUri, target))
                        selectHost(target)
                    return true
                }
                if (target.resolve("/") == root.resolve("/") && target.rawPath == root.rawPath) {
                    if (activeHost == null && sameOrigin(page)) openWorkspace()
                    else openPhone(activeHost, page.takeUnless { it.encodedQuery in listOf(null, "app=codex") && it.fragment == null })
                    return true
                }
                if (request.hasGesture() && WorkspaceHostDirectory.candidate(homeUri, target) &&
                    (sameOrigin(page) || !allowed)) {
                    selectHost(target)
                    return true
                }
                if (!allowed && remotePage(source) && target.resolve("/") == root.resolve("/") && target.rawPath == "/account/") {
                    openAccount()
                    return true
                }
            }
            return !allowed
        }

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            disconnectAppearance()
            navigation++
            hostRead?.cancel(true)
            activeHost = if (directoryCookie == null || directoryCookie != SyncApi.accountCookie(home.toString())) null
                else runCatching { directory?.hostAt(URI(url)) }.getOrNull()
            clearRetry()
            mediaPermissions.clear()
            fileChooser.cancelCallback()
            workspaceNavigation = false
            photos.visibility = View.GONE
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            mobileAssets.respond(workspaceRoot, request)?.let { return it }
            val url = request.url
            if (request.isForMainFrame || request.method != "GET" || !sameOrigin(url) ||
                url.encodedPath != session.encodedPath || url.encodedQuery != null) return null
            if (request.requestHeaders.any { (name, value) -> name.equals("X-Cloustra-Account", true) && value == "1" }) return null
            val cookies = CookieManager.getInstance().getCookie(session.toString()).orEmpty()
            if (cookies.split(';').any {
                val cookie = it.trim()
                cookie.startsWith("__Host-cloustra-account=") || cookie == "__Host-cloustra-account-mode=1"
            }) return null
            // Older portals omit the account header on their initial session check. Without
            // it the gateway returns the legacy anonymous response instead of the login challenge.
            return signedOutSession()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (!request.isForMainFrame || !(sameOrigin(request.url) || remotePage(request.url))) return
            if (sameOrigin(request.url) && request.url.path == "/" && response.statusCode in listOf(401, 403)) {
                openAccount(login = true)
            } else {
                showRetry(request, mobileText("工作台返回 HTTP ${response.statusCode}。", "Workspace returned HTTP ${response.statusCode}."))
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame && (sameOrigin(request.url) || remotePage(request.url))) {
                val connected = getSystemService(ConnectivityManager::class.java).activeNetwork != null
                showRetry(request, if (connected) mobileText("连接工作台失败。请检查网络后重试。", "Couldn’t connect to the workspace. Check your network and try again.") else mobileText("手机当前离线。连接到可访问云舱主机的网络后，请重试。", "This phone is offline. Connect to a network that can reach your Cloustra host and try again."))
            }
        }

        override fun onPageFinished(view: WebView, url: String) {
            val page = Uri.parse(url)
            val local = sameOrigin(page)
            val root = workspaceRoot
            val phone = signedWorkspace(page)
            val meeting = runCatching { isMeeting(URI(url)) }.getOrDefault(false)
            // The signed entry consumes its presentation fragment before the WebView finishes loading.
            fun stillShowing() = view.url == url || phone && workspaceRoot == root && signedWorkspace(Uri.parse(view.url.orEmpty()))
            if ((!local && !remotePage(page)) || !stillShowing() || retryPanel != null) return
            if (phone) connectAppearance(root)
            if (phone && resetHistoryOnEntry) {
                view.clearHistory()
                resetHistoryOnEntry = false
            }
            val cookie = SyncApi.accountCookie(home.toString())
            val target = activeHost
            if (phone && target != null && cookie != null && cookie == directoryCookie) {
                if (local && !accountEntry) selection.edit().clear().apply()
                else selection.edit().putString("entry", target.root.toASCIIString()).putString("account", directory?.accountId).apply()
            }
            if (!page.path.orEmpty().startsWith("/account") && cookie != null &&
                (!accountEntry || phone && target != null && cookie == directoryCookie)) {
                view.evaluateJavascript("!!document.querySelector('meta[name=\"cloustra-android-navigation\"][content=\"1\"]')") { supported ->
                    if (stillShowing()) {
                        workspaceNavigation = supported == "true"
                        if (local && workspaceNavigation && hasWindowFocus()) PhoneDeviceService.start(this@WorkspaceActivity)
                        photos.visibility = if (local && !workspaceNavigation && !meeting) View.VISIBLE else View.GONE
                    }
                }
            }
            if (!accountEntry && local && page.path == portal.path && view.url == url) {
                view.evaluateJavascript(returnScript, null)
            }
        }
    }

    private fun signedOutSession(): WebResourceResponse? {
        val connection = URL(session.toString()).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 10000
            connection.readTimeout = 10000
            for ((name, value) in accountHeaders) connection.setRequestProperty(name, value)
            // Leave all other responses, including authenticated sessions and cookie renewal,
            // to WebView. Only relay a signed-out response confirmed by the HTTPS gateway.
            if (connection.responseCode != HttpURLConnection.HTTP_UNAUTHORIZED) return null
            return WebResourceResponse("application/json", "UTF-8", 401, "Unauthorized",
                mapOf("Cache-Control" to "no-store"), """{"error":mobileText("请先登录云舱帐号。", "Sign in to Cloustra first.")}""".byteInputStream())
        } catch (_: IOException) {
            return null
        } finally {
            connection.disconnect()
        }
    }

    private fun showRetry(request: WebResourceRequest, reason: String) {
        val remote = remotePage(request.url)
        showRetryPanel(reason, if (remote) mobileText("重新连接所选设备", "Reconnect to selected device") else if (accountEntry) mobileText("重新连接账号入口", "Reconnect to account") else mobileText("重新连接开发入口", "Reconnect to development edition"), {
            val url = request.url
            val landing = url.encodedPath in listOf("/", "/index.html", "/account/", "/_developer-preview/") ||
                Regex("/_developer-preview/r/[A-Za-z0-9][A-Za-z0-9._-]{0,95}/(index\\.html)?").matches(url.encodedPath.orEmpty())
            if (request.method == "GET" && (sameOrigin(url) && landing || remote && remotePage(url))) {
                clearRetry()
                val current = web.url?.let(Uri::parse)
                if (current?.buildUpon()?.fragment(null)?.build() == url.buildUpon().fragment(null).build()) web.reload()
                else if (remote) web.loadUrl(url.toString()) else web.loadUrl(url.toString(), accountHeaders)
            } else if (remote) deviceList() else openWorkspace()
        }, if (remote) mobileText("返回设备列表", "Back to devices") to ::deviceList else null)
    }

    private fun showRetryPanel(reason: String, retryLabel: String, retry: () -> Unit, alternative: Pair<String, () -> Unit>? = null) {
        clearRetry()
        val ui = BackupUi(this, appearanceContext)
        val card = ui.column().apply {
            background = ui.shape(ui.surface, 22, ui.line)
            ui.pad(this, 22, 24, 22, 20)
            ui.add(this, ui.label(mobileText("连接工作主机", "Connect to workspace host"), 26, ui.ink, true))
            ui.add(this, ui.label(reason, 16, ui.muted), 10)
        }
        fun action(title: String, primary: Boolean = false, open: () -> Unit) {
            val view = ui.label(title, 16, if (primary) Color.WHITE else ui.accent, true).apply {
                gravity = Gravity.CENTER
                minimumHeight = ui.dp(50)
                background = ui.shape(if (primary) ui.solid else ui.selection, 13)
                ui.press(this, title, open)
            }
            ui.add(card, view, if (primary) 22 else 8)
        }
        action(retryLabel, true, retry)
        alternative?.let { (label, open) -> action(label, open = open) }
        action(mobileText("打开手机助手", "Open phone assistant")) { startActivity(Intent(this, PhoneAssistantActivity::class.java)) }
        if (Build.VERSION.SDK_INT >= 30 && WorkspaceTarget.selected(this)?.let { SyncApi.accountCookie(it) } != null)
            action(mobileText("查看离线照片预览", "View offline photo previews")) { startActivity(Intent(this, PhotoBackupActivity::class.java)) }
        val panel = android.widget.ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(canvasColor)
            val body = FrameLayout(context)
            val width = minOf(resources.displayMetrics.widthPixels - ui.dp(32), ui.dp(480))
            body.addView(card, FrameLayout.LayoutParams(width, -2, Gravity.CENTER))
            addView(body)
        }
        retryPanel = panel
        frame.addView(panel)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == WorkspaceFileChooser.REQUEST_CODE) fileChooser.onResult(resultCode, data)
    }

    @Deprecated("Activity back navigation compatibility")
    override fun onBackPressed() = handleBack()

    private fun handleBack() {
        val url = web.url
        if (workspaceNavigation && frame.childCount == 1 && url != null && (sameOrigin(Uri.parse(url)) || remotePage(Uri.parse(url)))) {
            web.evaluateJavascript("!window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true}))") { handled ->
                if (handled != "true" && !isFinishing && web.url == url) defaultBack()
            }
        } else defaultBack()
    }

    private fun defaultBack() {
        if (frame.childCount == 1 && web.canGoBack() && Uri.parse(web.url ?: "").path !in listOf("/", "/account/")) {
            web.goBack()
        } else finish()
    }

    override fun onDestroy() {
        navigation++
        hostRead?.cancel(true)
        hostReads.shutdownNow()
        mediaPermissions.clear()
        fileChooser.cancelCallback()
        if (workerOwner === assetWorker) {
            ServiceWorkerController.getInstance().setServiceWorkerClient(null)
            workerOwner = null
        }
        frame.removeAllViews()
        disconnectAppearance()
        web.destroy()
        super.onDestroy()
    }
}
