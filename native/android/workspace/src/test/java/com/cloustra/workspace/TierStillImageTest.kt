package com.cloustra.workspace

import java.util.Base64
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.util.zip.CRC32
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class TierStillImageTest {
    // Real 3 × 7 pixel JPEG and PNG. No desktop image toolkit on Android's unit test classpath.
    private fun pixels(format: String) = Base64.getDecoder().decode(if (format == "jpeg")
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAHAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC0ASln/9k=" else
        "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAHCAIAAABC22D+AAAAGElEQVR42mOM3L6GgYGBgYGBiQEGSGcBAHfNAcpE2Ou8AAAAAElFTkSuQmCC")
    private fun inspect(bytes: ByteArray): String {
        val file = File.createTempFile("tier-static-format-", ".bin")
        return try { file.writeBytes(bytes); TierStillImage.mime(file) } finally { file.delete() }
    }
    private fun rejects(bytes: ByteArray) { assertThrows(TierMedia.Ineligible::class.java) { inspect(bytes) } }

    @Test fun acceptsRealStaticImages() {
        assertEquals("image/jpeg", inspect(pixels("jpeg")))
        assertEquals("image/png", inspect(pixels("png")))
    }

    @Test fun rejectsMotionPhotosAndAppendedFiles() {
        val jpeg = pixels("jpeg")
        val marker = "MotionPhoto".toByteArray()
        val xmp = byteArrayOf(-1, -31, 0, (marker.size + 2).toByte()) + marker
        rejects(jpeg.copyOfRange(0, 2) + xmp + jpeg.copyOfRange(2, jpeg.size))
        rejects(jpeg + jpeg)
        rejects(jpeg + byteArrayOf(1))
        rejects(jpeg.copyOf(jpeg.size - 1))
    }

    @Test fun rejectsApngWithValidCrcAndCorruptOrAppendedPng() {
        val png = pixels("png")
        val kind = "acTL".toByteArray()
        val payload = byteArrayOf(0, 0, 0, 2, 0, 0, 0, 0)
        val crc = CRC32().apply { update(kind); update(payload) }
        val animation = ByteArrayOutputStream().also {
            DataOutputStream(it).use { out ->
                out.writeInt(payload.size); out.write(kind); out.write(payload); out.writeInt(crc.value.toInt())
            }
        }.toByteArray()
        rejects(png.copyOfRange(0, 33) + animation + png.copyOfRange(33, png.size))
        rejects(png.copyOf().also { it[32] = (it[32].toInt() xor 1).toByte() })
        rejects(png.copyOf().also { it[33] = 0x7f })
        rejects(png.copyOf(png.size - 8))
        rejects(png + byteArrayOf(1))
    }
}
