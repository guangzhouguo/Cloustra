package com.cloustra.workspace

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import android.view.ContextThemeWrapper

/** One preference for this installation, separate from host selection, accounts and drafts. */
internal data class PhoneAppearance private constructor(val mode: String, val scenery: String) {
    val value get() = "$mode,$scenery"
    private val style get() = when (scenery) {
        "forest" -> R.style.WorkspaceForest
        "square" -> R.style.WorkspaceSquare
        else -> R.style.WorkspaceRiver
    }

    fun save(context: Context) {
        preferences(context).edit().putString(KEY, value).apply()
    }

    private fun nightOverride() = when (mode) {
        "dark" -> Configuration.UI_MODE_NIGHT_YES
        "light" -> Configuration.UI_MODE_NIGHT_NO
        else -> null
    }

    // Only native pages use a configuration override. The WebView must still see
    // the actual system preference when switching from an explicit mode to system.
    fun nativeBase(base: Context): Context {
        val night = nightOverride() ?: return base
        return base.createConfigurationContext(Configuration().apply { uiMode = night })
    }

    fun themedContext(base: Context) = ContextThemeWrapper(base, style).apply {
        nightOverride()?.let { night -> applyOverrideConfiguration(Configuration().apply { uiMode = night }) }
    }

    fun applyTo(activity: Activity) = activity.setTheme(style)

    companion object {
        private const val KEY = "appearance"
        private val format = Regex("(system|light|dark),(river|forest|square)")
        val default = PhoneAppearance("system", "river")
        fun parse(raw: String?) = raw?.let(format::matchEntire)?.let {
            PhoneAppearance(it.groupValues[1], it.groupValues[2])
        }
        private fun preferences(context: Context) =
            context.getSharedPreferences("workspace-appearance", Context.MODE_PRIVATE)
        fun read(context: Context) = parse(preferences(context).getString(KEY, null))
    }
}

abstract class NativeWorkspaceActivity : Activity() {
    override fun attachBaseContext(base: Context) {
        MobileLanguage.restore(base)
        super.attachBaseContext((PhoneAppearance.read(base) ?: PhoneAppearance.default).nativeBase(base))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        (PhoneAppearance.read(this) ?: PhoneAppearance.default).applyTo(this)
        super.onCreate(savedInstanceState)
    }
}
