package com.cloustra.workspace

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebView
import android.widget.Toast

internal class WorkspaceFileChooser(
    private val activity: Activity,
    private val isWorkspaceOrigin: (Uri) -> Boolean
) {
    companion object { const val REQUEST_CODE = 141 }

    private class Selection(var callback: ValueCallback<Array<Uri>>?, val multiple: Boolean)
    private var pending: Selection? = null

    fun show(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
        if (pending != null || !isWorkspaceOrigin(Uri.parse(view.url.orEmpty())) ||
            (!multiple && params.mode != FileChooserParams.MODE_OPEN)) {
            callback.onReceiveValue(null)
            return true
        }
        val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }.mapNotNull {
            when {
                it.startsWith('.') -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1))
                '/' in it -> it
                else -> null
            }
        }.distinct()
        val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = types.singleOrNull() ?: "*/*"
            if (types.size > 1 && "*/*" !in types) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        pending = Selection(callback, multiple)
        try {
            activity.startActivityForResult(picker, REQUEST_CODE)
        } catch (_: ActivityNotFoundException) {
            failedToOpen()
        } catch (_: SecurityException) {
            failedToOpen()
        }
        return true
    }

    private fun failedToOpen() {
        onResult(Activity.RESULT_CANCELED, null)
        Toast.makeText(activity, mobileText("无法打开系统文件选择器。", "Unable to open the system file selector."), Toast.LENGTH_SHORT).show()
    }

    fun cancelCallback() {
        // Keep the request reserved until Android returns, even if its page has gone away.
        val selection = pending ?: return
        val callback = selection.callback
        selection.callback = null
        callback?.onReceiveValue(null)
    }

    fun onResult(resultCode: Int, data: Intent?) {
        val selection = pending ?: return
        pending = null
        val callback = selection.callback ?: return
        val uris = linkedSetOf<Uri>()
        if (resultCode == Activity.RESULT_OK && data != null) {
            data.data?.let { uris.add(it) }
            data.clipData?.let { clip ->
                for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let { uris.add(it) }
            }
        }
        val granted = uris.filter(::hasPickerGrant)
        val accepted = if (selection.multiple) granted else granted.take(1)
        callback.onReceiveValue(accepted.takeIf { it.isNotEmpty() }?.toTypedArray())
    }

    private fun hasPickerGrant(uri: Uri): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        val authority = uri.authority ?: return false
        if (activity.packageManager.resolveContentProvider(authority, 0)?.applicationInfo?.uid == Process.myUid()) return false
        return activity.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
            PackageManager.PERMISSION_GRANTED
    }
}
