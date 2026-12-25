package com.cloustra.workspace

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class BackupPresentationTest {
    @Test fun sameNamedFoldersRemainDistinguishableWhenRestoring() {
        val first = restoreSourceLabel("手机 · 微信 · 导出 · 0123abcd", "微信")
        val other = restoreSourceLabel("手机 · 微信 · 导出 · 4567cdef", "微信")
        assertEquals("导出" to "手机 · 0123abcd", first)
        assertNotEquals(first, other)
        assertEquals("下载附件" to "手机 · Download › QQ", restoreSourceLabel("手机 · 下载附件 · Download › QQ", "QQ"))
        assertEquals("家人照片" to "", restoreSourceLabel("家人照片", "QQ"))
    }
}
