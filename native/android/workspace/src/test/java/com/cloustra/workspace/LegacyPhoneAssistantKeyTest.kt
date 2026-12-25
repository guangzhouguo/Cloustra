package com.cloustra.workspace

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LegacyPhoneAssistantKeyTest {
    private val operations = mutableListOf<String>()
    private var hasRecord = true
    private var canCommit = true
    private val editor = Proxy.newProxyInstance(
        javaClass.classLoader, arrayOf(SharedPreferences.Editor::class.java)
    ) { proxy, method, args ->
        operations.add(method.name + args.orEmpty().joinToString(prefix = "(", postfix = ")"))
        when (method.name) {
            "remove" -> proxy
            "commit" -> canCommit.also { if (it) hasRecord = false }
            else -> error("Unexpected preference mutation")
        }
    } as SharedPreferences.Editor
    private val preferences = Proxy.newProxyInstance(
        javaClass.classLoader, arrayOf(SharedPreferences::class.java)
    ) { _, method, args ->
        operations.add(method.name + args.orEmpty().joinToString(prefix = "(", postfix = ")"))
        when (method.name) {
            "contains" -> hasRecord
            "edit" -> editor
            else -> error("Must never read the legacy ciphertext")
        }
    } as SharedPreferences

    @Test fun opensWithoutReadingDecryptingOrRemovingTheOldValue() {
        val key = LegacyPhoneAssistantKey(preferences) { operations.add(it) }
        assertTrue(key.present)
        hasRecord = false
        assertFalse(key.present)
        assertEquals(listOf("contains(value)", "contains(value)"), operations)
    }

    @Test fun explicitCleanupOnlyErasesDedicatedWrappingKeyAndLegacyValue() {
        val key = LegacyPhoneAssistantKey(preferences) { operations.add(it) }
        assertTrue(key.erase())
        assertFalse(key.present)
        assertEquals(listOf("cloustra-phone-assistant-v1", "edit()", "remove(value)", "commit()", "contains(value)"), operations)
    }

    @Test fun cleanupFailuresAreReportedAndCanBeRetried() {
        val unavailable = LegacyPhoneAssistantKey(preferences) { error("Unavailable keystore") }
        assertFalse(unavailable.erase())
        assertTrue(unavailable.present)
        val key = LegacyPhoneAssistantKey(preferences) { }
        canCommit = false
        assertFalse(key.erase())
        canCommit = true
        assertTrue(key.erase())
    }
}
