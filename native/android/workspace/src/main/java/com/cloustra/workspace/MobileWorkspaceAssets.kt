package com.cloustra.workspace

import android.content.res.AssetManager
import android.text.TextUtils
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.FileNotFoundException
import java.net.URI
import org.json.JSONObject

internal object MobileWorkspacePath {
    const val directory = "_cloustra/mobile-ui/"
    fun entry(root: URI): URI = root.resolve(directory)

    /** The account portal, API, event stream and documents outside this directory stay on HTTPS. */
    fun relative(root: URI, url: URI): String? {
        val base = entry(root)
        if (url.resolve("/") != base.resolve("/") || !url.rawPath.startsWith(base.rawPath)) return null
        return url.rawPath.removePrefix(base.rawPath).ifEmpty { "index.html" }
    }

    fun isEntry(root: URI, url: URI) = relative(root, url) == "index.html"
}

internal class MobileWorkspaceAssets(
    private val assets: AssetManager,
    private val deviceName: () -> String?,
    private val appearance: () -> PhoneAppearance?
) {
    private val safePath = Regex("[A-Za-z0-9_@+.-]+(?:/[A-Za-z0-9_@+.-]+)*")
    private val pagePolicies by lazy {
        assets.open("mobile-ui-headers.json").bufferedReader().use { JSONObject(it.readText()) }
    }

    fun respond(root: URI, request: WebResourceRequest): WebResourceResponse? {
        val url = runCatching { URI(request.url.toString()) }.getOrNull() ?: return null
        val path = MobileWorkspacePath.relative(root, url) ?: return null
        if (request.method !in listOf("GET", "HEAD") || !safePath.matches(path) ||
            path.split('/').any { it == "." || it == ".." }) return missing()
        val file = try { assets.open("mobile-ui/$path", AssetManager.ACCESS_STREAMING) }
            catch (_: FileNotFoundException) { return missing() }
        val ext = path.substringAfterLast('.')
        val mime = when (ext) {
            "js", "mjs" -> "text/javascript"
            "css" -> "text/css"
            "html" -> "text/html"
            "wasm" -> "application/wasm"
            "webmanifest" -> "application/manifest+json"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
        val headers = mutableMapOf("X-Content-Type-Options" to "nosniff", "Referrer-Policy" to "no-referrer",
            "Cache-Control" to "no-cache")
        if (ext == "html") {
            headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' blob:; connect-src 'self' wss://${root.rawAuthority}; " +
                "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
            pagePolicies.optJSONObject(path)?.let { policy ->
                for (key in policy.keys()) headers[key] = policy.getString(key)
            }
        }
        // Restore phone colors before the first paint, even on a deep link.
        // Never put settings, host identifiers or drafts in a request URL.
        val meta = if (path == "index.html" && request.isForMainFrame && request.method == "GET") buildString {
            appearance()?.let { append("""<meta name="cloustra-android-appearance" content="${it.value}">""") }
            deviceName()?.let { append("""<meta name="cloustra-android-device" content="${TextUtils.htmlEncode(it)}">""") }
        } else ""
        val content = if (meta.isEmpty()) file else {
            file.bufferedReader().use { it.readText() }.replaceFirst("</head>", meta + "</head>").byteInputStream()
        }
        if (request.method == "HEAD") file.close()
        return WebResourceResponse(mime, if (mime.startsWith("text/") || ext == "json") "UTF-8" else null,
            200, "OK", headers, if (request.method == "HEAD") null else content)
    }

    private fun missing() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
        mapOf("Cache-Control" to "no-store"), null)
}
