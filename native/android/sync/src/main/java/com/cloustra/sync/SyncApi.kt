package com.cloustra.sync

import org.json.JSONObject
import java.net.URI
import java.net.HttpURLConnection
import java.io.ByteArrayOutputStream
import java.util.UUID

const val BLOCK = 1024 * 1024
const val FILE_LIMIT = 4L * 1024 * 1024 * 1024
class SyncHttpError(val status: Int, message: String) : Exception(message)
class SyncApi(home: String, private val cookie: String, private val csrf: String, private val check: () -> Unit = {}) {
    val home: URI = URI(if (home.endsWith("/")) home else "$home/").also { require(it.scheme == "https" && it.host != null && it.userInfo == null && it.query == null && it.fragment == null) { "主机需要正常 HTTPS 入口" } }
    fun call(path: String, method: String = "GET", json: JSONObject? = null, bytes: ByteArray? = null): ByteArray {
        check(); require(!path.startsWith("/") && !path.contains(".."))
        val url = home.resolve("api/$path").toURL()
        val connection = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method; instanceFollowRedirects = false; connectTimeout = 20000; readTimeout = 60000
            setRequestProperty("Origin", "${home.scheme}://${home.rawAuthority}"); setRequestProperty("Cookie", cookie)
            if (cookie.contains("__Host-cloustra-account=")) setRequestProperty("X-Cloustra-Account", "1")
            if (method != "GET") { setRequestProperty("X-Butler-Token", csrf); setRequestProperty("Content-Type", if (bytes != null) "application/octet-stream" else "application/json"); doOutput = true }
        }
        try {
            if (method != "GET") connection.outputStream.use { it.write(bytes ?: (json ?: JSONObject()).toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            if (status !in 200..299) throw SyncHttpError(status, if (status in listOf(401,403)) "主机授权失效，请重新登录" else "主机尚未确认同步（$status）")
            val limit = if (path.contains("/blocks/") && method == "GET") BLOCK else 16 * 1024 * 1024
            val output = ByteArrayOutputStream()
            connection.inputStream.use { input -> val buffer = ByteArray(65536); while (true) { check(); val n=input.read(buffer); if(n<0)break; require(output.size()+n<=limit){"响应超出同步协议上限"};output.write(buffer,0,n) } }
            check();return output.toByteArray()
        } finally { connection.disconnect() }
    }
    fun json(path: String, method: String = "GET", body: JSONObject? = null) = JSONObject(String(call(path,method,body),Charsets.UTF_8))
    fun path(binding: String, suffix: String): String { UUID.fromString(binding); return "files/sync/bindings/$binding/$suffix" }
    companion object {
        fun sessionCookie(home: String): String =
            android.webkit.CookieManager.getInstance().getCookie(home).orEmpty()
                .split(';').map(String::trim)
                .filter { Regex("^__Host-(butler-(public|session)|cloustra-account)=[A-Za-z0-9_-]{43}$").matches(it) }
                .sorted().joinToString("; ")

        fun accountCookie(home: String): String? =
            android.webkit.CookieManager.getInstance().getCookie(home).orEmpty()
                .split(';').map(String::trim).filter { it.startsWith("__Host-cloustra-account=") }
                .singleOrNull()?.takeIf { Regex("^__Host-cloustra-account=[A-Za-z0-9_-]{43}$").matches(it) }

        fun credentials(home: String, cookie: String): String = SyncApi(home,cookie,"").json("files/sync/session").also { require(it.getInt("protocol")==1) }.getString("csrfToken")
        fun safePath(path: String): String {
            require(path.length in 1..2048 && path.split('/').size<=32 && path.split('/').all { it.isNotEmpty() && !it.startsWith('.') && !it.endsWith('.') && !it.endsWith(' ') && !Regex("[\\\\/:<>\"|?*\\x00-\\x1f]").containsMatchIn(it) && !Regex("(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)").containsMatchIn(it) }) { "文件名不能跨平台同步" }
            return path
        }
    }
}
