package com.cloustra.workspace

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import com.cloustra.sync.ChatPreviewFiles
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import kotlin.math.abs
import kotlin.math.roundToInt

/** Match a chat app's own thumbnail without ever placing a decoded image at the original path. */
internal object ChatImagePreview {
    const val VERSION = 3
    private const val GRID = 16
    private val signatures by lazy { LruCache<String, Signature>(512) }

    data class Signature(val width: Int, val height: Int, val colors: IntArray)
    data class Thumb(val path: String, val file: File, val stamp: String)

    fun candidate(original: String, path: String): Boolean {
        if (original.startsWith("MobileQQ/chatpic/chatraw/")) return path.startsWith("MobileQQ/chatpic/chatthumb/")
        val dir = original.substringBeforeLast('/', "")
        return dir.isNotEmpty() && "/image2/" in "/$original" && path.substringBeforeLast('/', "") == dir &&
            path.substringAfterLast('/').startsWith("th_", ignoreCase = true)
    }

    fun budget(originalSize: Long) = minOf(8192L, originalSize / 16).toInt()

    /** Downsample before allocation, even for panoramas or unusual image formats. */
    fun decode(open: () -> InputStream): Pair<Bitmap, Signature>? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { BitmapFactory.decodeStream(it, null, bounds) }
        val w = bounds.outWidth
        val h = bounds.outHeight
        if (minOf(w, h) <= 0) return null
        var sample = 1
        while (maxOf(w, h) / sample > 320) sample *= 2
        val bitmap = open().use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
        // Area averages are stable across QQ's JPEG recompression and thumbnail resampling.
        val grid = IntArray(GRID * GRID * 3)
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        for (y in 0 until GRID) for (x in 0 until GRID) {
            val left = x * bitmap.width / GRID
            val top = y * bitmap.height / GRID
            val right = maxOf(left + 1, (x + 1) * bitmap.width / GRID)
            val bottom = maxOf(top + 1, (y + 1) * bitmap.height / GRID)
            val offset = 3 * (y * GRID + x)
            for (row in top until bottom) for (col in left until right) {
                val rgb = pixels[row * bitmap.width + col]
                grid[offset] += rgb shr 16 and 255
                grid[offset + 1] += rgb shr 8 and 255
                grid[offset + 2] += rgb and 255
            }
            for (i in offset..offset + 2) grid[i] /= (right - left) * (bottom - top)
        }
        return bitmap to Signature(w, h, grid)
    }

    fun match(source: Signature, candidates: Sequence<Pair<Thumb, Signature>>): Thumb? {
        if (source.colors.toList().chunked(3).map { it.sum() / 3 }.let { it.max() - it.min() } < 36) return null
        var winner: Thumb? = null
        var best = Double.POSITIVE_INFINITY
        var second = Double.POSITIVE_INFINITY
        for ((thumb, signature) in candidates) {
            val aspect = source.width.toDouble() * signature.height / (source.height.toDouble() * signature.width)
            if (abs(aspect - 1) > .015) continue
            val mse = source.colors.indices.sumOf { idx ->
                val d = source.colors[idx] - signature.colors[idx]
                d * d
            }.toDouble() / source.colors.size
            if (mse < best) { second = best; best = mse; winner = thumb }
            else if (mse < second) second = mse
        }
        return winner?.takeIf { best <= 36 && second > maxOf(64.0, 3 * best) }
    }

    fun signature(thumb: Thumb): Signature? {
        val key = thumb.file.path + "\n" + thumb.stamp
        signatures.get(key)?.let { return it }
        val decoded = decode { ChatPreviewFiles.localRead(thumb.file) { thumb.file.inputStream() } } ?: return null
        decoded.first.recycle()
        if (ChatPreviewFiles.stamp(thumb.file) != thumb.stamp) return null
        signatures.put(key, decoded.second)
        return decoded.second
    }

    fun saveListThumbnail(bitmap: Bitmap, target: File, originalSize: Long) {
        val limit = budget(originalSize)
        target.delete()
        if (limit < 512) return
        for (edge in listOf(144, 96, 64)) {
            val scale = minOf(1.0, edge.toDouble() / maxOf(bitmap.width, bitmap.height))
            val thumb = Bitmap.createScaledBitmap(bitmap, maxOf(1, (bitmap.width * scale).roundToInt()),
                maxOf(1, (bitmap.height * scale).roundToInt()), true)
            val bytes = ByteArrayOutputStream()
            try { if (!thumb.compress(Bitmap.CompressFormat.JPEG, 60, bytes)) return }
            finally { if (thumb !== bitmap) thumb.recycle() }
            if (bytes.size() <= limit) {
                check(target.parentFile?.let { it.isDirectory || it.mkdirs() } == true)
                target.writeBytes(bytes.toByteArray())
                return
            }
        }
    }
}
