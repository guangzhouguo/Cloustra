package com.cloustra.sync

import java.net.URI

internal fun URI.allowsLoginNavigation(url: URI): Boolean {
    fun httpsPort(uri: URI) = if (uri.port == -1) 443 else uri.port
    return url.scheme.equals("https", ignoreCase = true) && url.userInfo == null &&
        host.equals(url.host, ignoreCase = true) && httpsPort(this) == httpsPort(url)
}

internal fun URI.accountPortalOnFailure(failedUrl: URI, mainFrame: Boolean, status: Int): URI? {
    if (!mainFrame || status != 401 || !allowsLoginNavigation(failedUrl)) return null
    if (rawPath != failedUrl.rawPath || failedUrl.rawQuery != null || rawPath.trimEnd('/') == "/account") return null
    return resolve("/account/")
}

internal fun URI.isBackupEntry(url: URI, mainFrame: Boolean, userGesture: Boolean): Boolean =
    mainFrame && userGesture && allowsLoginNavigation(url) && url.rawQuery == null && url.rawFragment == null &&
        url.rawPath == "/_cloustra/android/data-backup"
