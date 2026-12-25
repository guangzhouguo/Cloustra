package com.cloustra.workspace

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneAppearanceTest {
    @Test fun acceptsOnlyPhonePalettes() {
        for (mode in listOf("light", "dark", "system")) {
            for (scene in listOf("river", "forest", "square")) {
                val raw = "$mode,$scene"
                assertEquals(raw, PhoneAppearance.parse(raw)?.value)
            }
        }
        assertEquals("system,river", PhoneAppearance.default.value)
    }

    @Test fun rejectsOldLayoutNamesAndOtherData() {
        listOf(null, "", "light,classic", "dark,navigator", "light,river,extra", "other,forest",
            "light,square\n", "dark,forest\"").forEach { assertNull(PhoneAppearance.parse(it)) }
    }
}
