package com.cloustra.workspace

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.webkit.PermissionRequest
import java.net.URI

internal object MeetingMediaPage {
    private val pages = Regex("/social(?:/conferences(?:/[0-9]{9})?|/meet/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})?/?")

    fun matches(page: URI) = pages.matches(page.rawPath.orEmpty())

    fun sameOrigin(left: URI, right: URI): Boolean =
        left.scheme == "https" && right.scheme == "https" && left.rawUserInfo == null && right.rawUserInfo == null &&
            left.host != null && left.host.equals(right.host, ignoreCase = true) &&
            left.port.let { if (it == -1) 443 else it } == right.port.let { if (it == -1) 443 else it }
}

/** Serialize Android's permission dialogs while keeping each WebView request scoped to its page. */
internal class WorkspaceMediaPermissions(private val activity: Activity, private val allowed: (PermissionRequest) -> Boolean) {
    companion object {
        const val REQUEST_CODE = 142
        private val androidPermissions = mapOf(
            PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
            PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA
        )
    }

    private val waiting = ArrayDeque<PermissionRequest>()
    private var pending: PermissionRequest? = null
    private var dialogOpen = false

    fun request(request: PermissionRequest) {
        if (request.resources.isEmpty() || request.resources.any { it !in androidPermissions } || !allowed(request)) {
            request.deny()
            return
        }
        waiting.addLast(request)
        advance()
    }

    private fun granted(resource: String) =
        activity.checkSelfPermission(androidPermissions.getValue(resource)) == PackageManager.PERMISSION_GRANTED

    private fun advance() {
        while (!dialogOpen && waiting.isNotEmpty()) {
            val request = waiting.removeFirst()
            if (!allowed(request)) { request.deny(); continue }
            val missing = request.resources.filterNot(::granted).map(androidPermissions::getValue).distinct()
            if (missing.isEmpty()) request.grant(request.resources)
            else {
                pending = request
                dialogOpen = true
                activity.requestPermissions(missing.toTypedArray(), REQUEST_CODE)
            }
        }
    }

    fun onResult() {
        val request = pending
        pending = null
        dialogOpen = false
        if (request != null) {
            val resources = request.resources.filter(::granted)
            if (resources.isNotEmpty() && allowed(request)) request.grant(resources.toTypedArray()) else request.deny()
        }
        advance()
    }

    fun cancel(request: PermissionRequest) {
        if (pending === request) pending = null
        waiting.remove(request)
    }

    fun clear() {
        val stale = waiting.toList() + listOfNotNull(pending)
        waiting.clear()
        pending = null
        stale.forEach { it.deny() }
        // A visible system dialog still owns its callback, even after navigation.
    }
}
