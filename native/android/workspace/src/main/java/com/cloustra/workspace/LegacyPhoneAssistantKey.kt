package com.cloustra.workspace

import android.content.SharedPreferences
import java.security.KeyStore

/** This old, device-only record has no verified account binding. It can only be discarded. */
internal class LegacyPhoneAssistantKey(
    private val preferences: SharedPreferences,
    private val deleteAlias: (String) -> Unit = { alias ->
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(alias)) store.deleteEntry(alias)
    }
) {
    val present get() = preferences.contains("value")

    fun erase(): Boolean = runCatching {
        deleteAlias("cloustra-phone-assistant-v1")
        preferences.edit().remove("value").commit()
    }.getOrDefault(false)
}
