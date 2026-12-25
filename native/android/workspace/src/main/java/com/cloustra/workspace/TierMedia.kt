package com.cloustra.workspace

import android.annotation.TargetApi
import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns as M
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

/** All operations are blocking. Originals and generated previews never share a MediaStore row. */
@TargetApi(30)
internal class TierMedia(private val context: Context) {
    init { check(Build.VERSION.SDK_INT >= 30) { mobileText("空间优化需要 Android 11 或更新版本", "Spatial optimization requires Android 11 or later versions") } }
    private val resolver get() = context.contentResolver

    data class Photo(
        val uri: Uri, val identity: String, val name: String, val relativePath: String,
        val volume: String, val takenAt: Long, val ageStart: Long, val size: Long,
        val generationAdded: Long, val generationModified: Long, val modifiedSeconds: Long
    )
    data class Original(val file: File, val sha256: String, val size: Long, val mime: String)
    class Ineligible(message: String) : IllegalArgumentException(message)

    private companion object {
        const val MAX_BYTES = 256L * 1024 * 1024
        const val PREVIEW_EDGE = 1024
        const val STORAGE_AUTHORITY = "com.android.externalstorage.documents"
        val digestPattern = Regex("[0-9a-f]{64}")
        val reservedName = Regex("""Cloustra-Restore-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|jpeg|png)""")
        val projection = arrayOf(M._ID, M.VOLUME_NAME, M.DISPLAY_NAME, M.MIME_TYPE, M.RELATIVE_PATH,
            M.SIZE, M.DATE_TAKEN, M.DATE_ADDED, M.DATE_MODIFIED, M.GENERATION_ADDED,
            M.GENERATION_MODIFIED, M.IS_PENDING, M.IS_TRASHED)
        fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
        fun safePart(s: String) = s.isNotBlank() && s != "." && s != ".." &&
            s.none { it == '/' || it == '\\' || it == '\u0000' || it.isISOControl() }
        fun mimeForName(s: String): String? {
            if (!safePart(s) || s.startsWith(".") || reservedName.matches(s)) return null
            return when (s.substringAfterLast('.', "").lowercase()) {
                "jpg", "jpeg" -> "image/jpeg"
                "png" -> "image/png"
                else -> null
            }
        }
        fun pathParts(path: String) = path.removeSuffix("/").split("/")
        fun identity(vararg fields: Any): String {
            val md = MessageDigest.getInstance("SHA-256")
            DataOutputStream(java.security.DigestOutputStream(object : OutputStream() {
                override fun write(b: Int) {}
                override fun write(b: ByteArray, off: Int, len: Int) {}
            }, md)).use { out -> fields.forEach { out.writeUTF(it.toString()) } }
            return hex(md.digest())
        }
    }

    /** Reject remote, pending, ambiguous, unsupported, or undated rows. No file bytes read here. */
    fun inspect(backupUri: String): Photo? {
        val uri = Uri.parse(backupUri)
        val path = uri.pathSegments
        if (uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority != MediaStore.AUTHORITY ||
            uri.query != null || uri.fragment != null || path.size != 4 ||
            path[1] != "images" || path[2] != "media") return null
        val id = path[3].toLongOrNull()?.takeIf { it > 0 } ?: return null
        val volumes = MediaStore.getExternalVolumeNames(context)
        if (path[0] != MediaStore.VOLUME_EXTERNAL && path[0] !in volumes) return null
        val v = resolver.query(uri, arrayOf(M._ID, M.VOLUME_NAME), null, null, null)?.use {
            if (it.count == 1 && it.moveToFirst() && it.getLong(0) == id) it.getString(1) else null
        } ?: return null
        if (v !in volumes || (path[0] != MediaStore.VOLUME_EXTERNAL && path[0] != v)) return null
        val canonical = ContentUris.withAppendedId(MediaStore.Images.Media.getContentUri(v), id)
        val version = MediaStore.getVersion(context, v)?.takeIf(String::isNotBlank) ?: return null
        return resolver.query(canonical, projection, null, null, null)?.use { c ->
            if (c.count != 1 || !c.moveToFirst() || c.getLong(0) != id || c.getString(1) != v ||
                c.getInt(11) != 0 || c.getInt(12) != 0) return@use null
            val name = c.getString(2) ?: return@use null
            val relative = c.getString(4) ?: return@use null
            if (mimeForName(name) == null || !c.getString(3).equals(mimeForName(name), true) || !pathParts(relative).all(::safePart)) return@use null
            val size = c.getLong(5)
            val taken = c.getLong(6)
            val added = c.getLong(7)
            val modified = c.getLong(8)
            val birth = c.getLong(9)
            val edit = c.getLong(10)
            // An old capture newly copied onto the phone (or recently edited) stays on the phone.
            if (size !in 1..MAX_BYTES || added <= 0 || modified <= 0 ||
                maxOf(added, modified) > Long.MAX_VALUE / 1000 || birth <= 0 || edit < birth) return@use null
            val age = maxOf(taken, added * 1000L, modified * 1000L)
            Photo(canonical, identity(canonical, version, name, relative, size, taken, added, modified, birth, edit),
                name, relative, v, taken, age, size, birth, edit, modified)
        }
    }

    private fun originalStream(photo: Photo): InputStream =
        resolver.openInputStream(MediaStore.setRequireOriginal(photo.uri)) ?: error(mobileText("无法取得未经删减的相册原件", "Unable to obtain the original album without any cuts or deletions"))

    private fun copyAndHash(input: InputStream, size: Long, output: OutputStream? = null): String {
        require(size in 1..MAX_BYTES) { mobileText("原图大小不受支持", "Original image size is not supported") }
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(128 * 1024)
        var total = 0L
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            check(n > 0 && total + n <= size) { mobileText("图片读取时大小变化", "Size variation during image reading") }
            md.update(buf, 0, n)
            output?.write(buf, 0, n)
            total += n
        }
        check(total == size) { mobileText("原图字节不完整", "The original image bytes are incomplete") }
        return hex(md.digest())
    }

    /** Caller must unlink the private temporary original in a finally block. Never use a redacted stream. */
    fun snapshot(photo: Photo): Original {
        check(inspect(photo.uri.toString()) == photo) { mobileText("照片已经变化", "The photo has changed") }
        val tmp = File.createTempFile("tier-source-", ".tmp", context.cacheDir)
        try {
            val digest = FileOutputStream(tmp).use { out ->
                originalStream(photo).use { copyAndHash(it, photo.size, out) }
            }
            check(inspect(photo.uri.toString()) == photo) { mobileText("照片在读取时已变化", "The photo has changed by the time it was read") }
            val mime = TierStillImage.mime(tmp)
            if (mime != mimeForName(photo.name)) throw Ineligible(mobileText("图片内容与相册格式不一致", "The image content does not match the album format"))
            return Original(tmp, digest, photo.size, mime)
        } catch (t: Throwable) { tmp.delete(); throw t }
    }

    /** Decoding uses EXIF orientation. The installed preview is private, durable and metadata-free. */
    fun writePreview(original: Original): File {
        val dir = File(context.noBackupFilesDir, "tier-previews")
        check(dir.isDirectory || dir.mkdirs()) { mobileText("无法保存预览", "Unable to save the preview") }
        val tmp = File.createTempFile(".preview-", ".part", dir)
        try {
            val bitmap = try { ImageDecoder.decodeBitmap(ImageDecoder.createSource(original.file)) { decoder, info, _ ->
                val w = info.size.width; val h = info.size.height
                if (info.mimeType != original.mime || info.isAnimated || w <= 0 || h <= 0 ||
                    w.toLong() * h > 200_000_000) throw Ineligible(mobileText("无法安全解码静态图片", "Unable to safely decode static images"))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val longest = maxOf(w, h)
                if (longest > PREVIEW_EDGE) decoder.setTargetSize(
                    maxOf(1, (w.toLong() * PREVIEW_EDGE / longest).toInt()),
                    maxOf(1, (h.toLong() * PREVIEW_EDGE / longest).toInt()))
            } } catch (_: ImageDecoder.DecodeException) { throw Ineligible(mobileText("原图无法完整解码", "The original image cannot be fully decoded")) }
            try {
                FileOutputStream(tmp).use { out ->
                    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 78, out)) { mobileText("预览编码失败", "Preview encoding failed") }
                    out.fd.sync()
                }
            } finally { bitmap.recycle() }
            if (tmp.length() !in 1 until original.size) throw Ineligible(mobileText("保留原图更节省空间", "Retaining the original image saves space"))
            val target = File(dir, "${UUID.randomUUID()}.jpg")
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
            try {
                val fd = android.system.Os.open(dir.path, android.system.OsConstants.O_RDONLY or
                    android.system.OsConstants.O_CLOEXEC, 0)
                try {
                    check(android.system.OsConstants.S_ISDIR(android.system.Os.fstat(fd).st_mode))
                    android.system.Os.fsync(fd)
                } finally { android.system.Os.close(fd) }
            } catch (t: Throwable) { target.delete(); throw t }
            return target
        } finally { tmp.delete() }
    }

    /** Call only after the user approved the foreground write request and the host archive was verified. */
    fun deleteIfUnchanged(photo: Photo, expectedSha256: String, stillAllowed: () -> Boolean = { true }): Boolean {
        require(digestPattern.matches(expectedSha256))
        if (inspect(photo.uri.toString()) != photo || !originalStream(photo).use {
                copyAndHash(it, photo.size) == expectedSha256
            } || inspect(photo.uri.toString()) != photo) return false
        val fields = listOf(M._ID, M.VOLUME_NAME, M.GENERATION_ADDED, M.GENERATION_MODIFIED,
            M.SIZE, M.DISPLAY_NAME, M.RELATIVE_PATH, M.DATE_MODIFIED, M.IS_PENDING, M.IS_TRASHED)
        if (!stillAllowed()) return false
        return resolver.delete(photo.uri, fields.joinToString(" AND ") { "$it=?" },
            arrayOf(ContentUris.parseId(photo.uri).toString(), photo.volume, photo.generationAdded.toString(),
                photo.generationModified.toString(), photo.size.toString(), photo.name, photo.relativePath,
                photo.modifiedSeconds.toString(), "0", "0")) == 1
    }

    /** Creates a new MediaStore row; never opens an existing item for writing. Called with a verified download. */
    fun restore(originalFile: File, expectedSha256: String, name: String, relativePath: String,
                volume: String, takenAt: Long, onReserved: (Uri) -> Unit = {}): Uri {
        require(digestPattern.matches(expectedSha256)) { mobileText("归档信息无效", "The archived information is invalid") }
        val mime = TierStillImage.mime(originalFile)
        require(mime == mimeForName(name)) { mobileText("归档文件名与原图格式不一致", "The archived file name does not match the original file format") }
        val size = originalFile.length()
        val volumes = MediaStore.getExternalVolumeNames(context)
        val targetVolume = if (volume in volumes) volume else MediaStore.VOLUME_EXTERNAL_PRIMARY
        check(targetVolume in volumes) { mobileText("相册存储不可用", "Album storage is unavailable") }
        val parts = pathParts(relativePath)
        val targetPath = if (parts.all(::safePart) && parts.first() in listOf("DCIM", "Pictures")) {
            parts.joinToString("/", postfix = "/")
        } else "Pictures/Cloustra/"
        val values = ContentValues().apply {
            put(M.DISPLAY_NAME, name); put(M.MIME_TYPE, mime); put(M.RELATIVE_PATH, targetPath)
            if (takenAt > 0) put(M.DATE_TAKEN, takenAt)
            put(M.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Images.Media.getContentUri(targetVolume), values)
            ?: error(mobileText("无法在相册中创建新照片", "Unable to create a new photo in the album"))
        try {
            onReserved(uri)
            val fd = resolver.openFileDescriptor(uri, "w") ?: error(mobileText("无法写入相册", "Unable to write to the album"))
            android.os.ParcelFileDescriptor.AutoCloseOutputStream(fd).use { out ->
                val hash = originalFile.inputStream().use { copyAndHash(it, size, out) }
                check(hash == expectedSha256) { mobileText("取回的原图校验失败", "Failed to verify the retrieved original image") }
                out.fd.sync()
            }
            val readback = resolver.openInputStream(MediaStore.setRequireOriginal(uri))?.use { copyAndHash(it, size) }
            check(readback == expectedSha256) { mobileText("相册写入后校验失败", "Verification failed after writing to the album") }
            check(resolver.update(uri, ContentValues().apply { put(M.IS_PENDING, 0) }, null, null) == 1) {
                "无法将原图显示在相册中"
            }
            return uri
        } catch (t: Throwable) {
            // Even a provider error after committing the publish must not remove a now-visible item.
            runCatching { resolver.delete(uri, "${M.IS_PENDING}=?", arrayOf("1")) }
            throw t
        }
    }

    private fun treeId(tree: Uri): String {
        require(tree.scheme == "content" && tree.authority == STORAGE_AUTHORITY && tree.query == null &&
            tree.fragment == null && tree.pathSegments.size == 2 && tree.pathSegments[0] == "tree")
        val id = DocumentsContract.getTreeDocumentId(tree)
        require(id.substringBefore(':').isNotBlank() && ':' in id &&
            id.substringAfter(':').split('/').all(::safePart)) { "请授权具体相册目录" }
        check(resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission && it.isWritePermission }) {
            "相册目录的持续读写授权已失效"
        }
        return id
    }

    private fun boundedDocument(tree: Uri, treeId: String, id: String): Uri {
        require(id.startsWith("$treeId/") && id.substring(treeId.length + 1).split('/').all(::safePart)) {
            "文件不在授权的相册目录中"
        }
        return DocumentsContract.buildDocumentUriUsingTree(tree, id)
    }

    private data class Doc(val id: String, val name: String, val flags: Int)
    // Providers differ on queryDocument(nonexistent): null can also mean a failed lookup.
    // Query the parent for an exact ID instead and require a completed directory listing.
    private fun document(uri: Uri): Doc? {
        val id = DocumentsContract.getDocumentId(uri)
        val parent = id.substringBeforeLast('/')
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, parent)
        return (resolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_FLAGS), null, null, null) ?: error(mobileText("相册目录无法访问", "The album directory is inaccessible"))).use { cursor ->
            check(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING) &&
                cursor.extras.getString(DocumentsContract.EXTRA_ERROR) == null) { "相册目录尚未完整读取" }
            var found: Doc? = null
            while (cursor.moveToNext()) {
                if (cursor.getString(0) == id) {
                    check(found == null) { mobileText("相册目录包含重复标识", "The album directory contains duplicate identifiers") }
                    found = Doc(id, cursor.getString(1), cursor.getInt(2))
                }
            }
            found
        }
    }

    /** Confirm the SAF file is the MediaStore item itself, not a similarly named file on another volume. */
    private fun mapsTo(doc: Uri, photo: Photo): Boolean {
        val mapped = MediaStore.getMediaUri(context, doc) ?: return false
        if (mapped.scheme != "content" || mapped.authority != MediaStore.AUTHORITY) return false
        return resolver.query(mapped, arrayOf(M._ID, M.VOLUME_NAME), null, null, null)?.use {
            it.count == 1 && it.moveToFirst() && it.getLong(0) == ContentUris.parseId(photo.uri) &&
                it.getString(1) == photo.volume
        } == true
    }

    private data class Stamp(val dev: Long, val ino: Long, val size: Long, val mtime: Long)
    private fun stamp(fd: java.io.FileDescriptor): Stamp {
        val s = android.system.Os.fstat(fd)
        check(android.system.OsConstants.S_ISREG(s.st_mode) && s.st_ino != 0L) { mobileText("相册文件不是本地普通文件", "Album files are not ordinary local files") }
        return Stamp(s.st_dev, s.st_ino, s.st_size, s.st_mtime)
    }
    private fun docStamp(uri: Uri) = resolver.openFileDescriptor(uri, "r")?.use { stamp(it.fileDescriptor) }
        ?: error(mobileText("目录原件无法访问", "The original catalog is inaccessible"))

    private fun docMatches(uri: Uri, expected: Stamp, sha: String): Boolean {
        val pfd = resolver.openFileDescriptor(uri, "r") ?: return false
        return android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).use { input ->
            stamp(input.fd) == expected && copyAndHash(input, expected.size) == sha && stamp(input.fd) == expected
        }
    }

    /** The caller journals the intent before rename. System ExternalStorageProvider only; no MediaStore delete. */
    fun deleteInTreeIfUnchanged(photo: Photo, expectedSha256: String, tree: Uri, token: String,
                                stillAllowed: () -> Boolean = { true },
                                beforeRename: (originalDocUri: Uri, temporaryName: String) -> Unit): Boolean {
        require(digestPattern.matches(expectedSha256) && UUID.fromString(token).toString() == token)
        val root = treeId(tree)
        val rootVolume = root.substringBefore(':')
        val volume = if (rootVolume.equals("primary", true)) MediaStore.VOLUME_EXTERNAL_PRIMARY else rootVolume.lowercase()
        if (volume != photo.volume || inspect(photo.uri.toString()) != photo) return false
        val docId = "$rootVolume:${pathParts(photo.relativePath).joinToString("/")}/${photo.name}"
        if (!docId.startsWith("$root/")) return false
        val docUri = boundedDocument(tree, root, docId)
        val doc = document(docUri) ?: return false
        if (doc.id != docId || doc.name != photo.name || doc.flags and Document.FLAG_SUPPORTS_RENAME == 0 ||
            doc.flags and Document.FLAG_SUPPORTS_DELETE == 0 || !mapsTo(docUri, photo)) return false
        val source = docStamp(docUri)
        if (source.size != photo.size || !originalStream(photo).use { copyAndHash(it, photo.size) == expectedSha256 } ||
            inspect(photo.uri.toString()) != photo || docStamp(docUri) != source) return false

        val temporaryName = "Cloustra-Restore-$token.${photo.name.substringAfterLast('.').lowercase()}"
        val parent = docId.substringBeforeLast('/')
        val tempId = "$parent/$temporaryName"
        val tempUri = boundedDocument(tree, root, tempId)
        if (document(tempUri) != null) return false
        beforeRename(docUri, temporaryName)
        if (inspect(photo.uri.toString()) != photo || docStamp(docUri) != source) return false

        // Never delete through the original path: a camera may create another file there immediately.
        var deleted = false
        try {
            val moved = DocumentsContract.renameDocument(resolver, docUri, temporaryName) ?: return false
            check(moved == tempUri && document(tempUri)?.let { it.id == tempId && it.name == temporaryName } == true) {
                "系统未返回预期的暂存文件，已停止整理"
            }
            if (!docMatches(tempUri, source, expectedSha256) || docStamp(tempUri) != source) return false
            if (!stillAllowed()) return false
            deleted = DocumentsContract.deleteDocument(resolver, tempUri)
            return deleted
        } finally {
            if (!deleted) recoverTreeRename(tree, docUri, temporaryName, photo.name)
        }
    }

    /** Crash recovery restores a known reservation only. No deletion, no overwrite, no access outside the granted tree. */
    fun recoverTreeRename(tree: Uri, originalDocUri: Uri, temporaryName: String, name: String) {
        require(reservedName.matches(temporaryName) && mimeForName(name) != null)
        val root = treeId(tree)
        val originalId = DocumentsContract.getDocumentId(originalDocUri)
        require(originalDocUri == boundedDocument(tree, root, originalId) && originalId.substringAfterLast('/') == name)
        val tempId = "${originalId.substringBeforeLast('/')}/$temporaryName"
        val tmp = boundedDocument(tree, root, tempId)
        val row = document(tmp) ?: return
        check(row.id == tempId && row.name == temporaryName) { mobileText("无法确认暂存文件", "Unable to confirm the temporary file") }
        check(document(originalDocUri) == null) { mobileText("原位置已有同名文件，保留暂存原件", "There is already a file with the same name in the original location. The original file will be retained for saving") }
        check(DocumentsContract.renameDocument(resolver, tmp, name) == originalDocUri) { mobileText("未能还原暂存原件的名称", "Failed to restore the name of the original file") }
    }
}

/** Byte format validation independent of the provider's MIME claim. Android also decodes the image before release. */
internal object TierStillImage {
    private val pngHeader = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    private fun expect(ok: Boolean) { if (!ok) throw TierMedia.Ineligible(mobileText("仅优化无附加内容的静态 JPEG 或 PNG", "Only optimizing static JPEG or PNG images without additional content")) }

    fun mime(file: File): String = try {
        expect(file.length() in 8..256L * 1024 * 1024)
        DataInputStream(file.inputStream().buffered()).use { input ->
            when (input.readUnsignedShort()) {
                0xffd8 -> { jpeg(input); "image/jpeg" }
                0x8950 -> {
                    expect(ByteArray(6).also(input::readFully).contentEquals(pngHeader.copyOfRange(2, 8)))
                    png(input, file.length()); "image/png"
                }
                else -> throw TierMedia.Ineligible(mobileText("不支持的图片格式", "Unsupported image formats"))
            }
        }
    } catch (_: EOFException) { throw TierMedia.Ineligible(mobileText("图片文件不完整", "The image file is incomplete")) }

    private fun jpeg(input: DataInputStream) {
        var scan = false
        var sawScan = false
        while (true) {
            if (scan) { while (input.readUnsignedByte() != 0xff) { /* entropy bytes */ } }
            else expect(input.readUnsignedByte() == 0xff)
            var marker = input.readUnsignedByte()
            while (marker == 0xff) marker = input.readUnsignedByte()
            if (scan && (marker == 0 || marker in 0xd0..0xd7)) continue
            if (marker == 0xd9) { expect(sawScan && input.read() == -1); return }
            expect(marker !in 0xd0..0xd8 && marker != 0 && marker != 1)
            val n = input.readUnsignedShort() - 2
            expect(n >= 0)
            if (marker == 0xe1 || marker == 0xe2) {
                val block = ByteArray(n).also(input::readFully).toString(Charsets.ISO_8859_1)
                expect(!block.startsWith("MPF\u0000") && !block.contains("MicroVideo", true) &&
                    !block.contains("MotionPhoto", true))
            } else {
                var left = n
                while (left > 0) {
                    val skipped = input.skipBytes(left)
                    if (skipped == 0) throw EOFException()
                    left -= skipped
                }
            }
            scan = marker == 0xda
            sawScan = sawScan || scan
        }
    }

    private fun png(input: DataInputStream, length: Long) {
        var remaining = length - 8
        var first = true
        var hasData = false
        val buf = ByteArray(32 * 1024)
        while (true) {
            expect(remaining >= 12)
            val n = input.readInt()
            val type = ByteArray(4).also(input::readFully)
            val kind = type.toString(Charsets.US_ASCII)
            expect(n >= 0 && n + 12L <= remaining && type.all { it.toInt() in 65..90 || it.toInt() in 97..122 })
            expect((kind == "IHDR") == first && (!first || n == 13))
            expect(kind != "acTL" && kind != "fcTL" && kind != "fdAT")
            val crc = java.util.zip.CRC32()
            crc.update(type)
            var left = n
            while (left > 0) {
                val bytes = minOf(buf.size, left)
                input.readFully(buf, 0, bytes); crc.update(buf, 0, bytes); left -= bytes
            }
            expect(input.readInt() == crc.value.toInt())
            first = false
            remaining -= n + 12L
            if (kind == "IDAT" && n > 0) hasData = true
            if (kind == "IEND") { expect(n == 0 && hasData && remaining == 0L && input.read() == -1); return }
        }
    }
}
