package com.cloustra.sync

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.UUID

/** An independent original in the device's backup root, not a revision of the ordinary backup. */
class TierArchive(
    private val api: SyncApi,
    private val binding: String,
    private val checkActive: () -> Unit = {}
) {
    private fun path(suffix: String) = api.path(binding, suffix)
    private fun uuid(value: String) = UUID.fromString(value).toString().also { require(it == value) }
    private fun hash(digest: MessageDigest) = digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun length(size: Long, index: Int) = minOf(BLOCK.toLong(), size - index.toLong() * BLOCK).toInt()
    private fun count(size: Long) = ((size + BLOCK - 1) / BLOCK).toInt()
    private fun validSize(size: Long) = size in 1..FILE_LIMIT

    /** exactOriginal is an app-private staged copy of the unredacted original; the caller owns it. */
    fun ensureVerified(exactOriginal: File): JSONObject {
        checkActive()
        val ref = RandomAccessFile(exactOriginal, "r").use { file ->
            val size = file.length()
            require(validSize(size)) { "原图为空或超过 4 GiB，不能归档" }
            val digest = MessageDigest.getInstance("SHA-256")
            val blocks = JSONArray()
            for (i in 0 until count(size)) {
                checkActive()
                val bytes = ByteArray(length(size, i))
                file.readFully(bytes)
                digest.update(bytes)
                blocks.put(bytes.sha256())
            }
            val sha = hash(digest)
            val archivePath = "云舱原图归档/$sha"
            val state = api.json(path("state"))
            require(state.getInt("protocol") == 1 && state.getString("mode") == "backup") {
                "此来源不是单向备份，已保留手机原图"
            }
            // A retry after process death must resume the same staged blocks instead of reserving
            // a second potentially multi-GiB upload. Rebinding creates a new generation.
            val generation = state.getInt("generation")
            val uploadId = UUID.nameUUIDFromBytes("tier-original-v1:$binding:$generation:$sha".toByteArray(Charsets.UTF_8)).toString()
            // No fileId/baseRevision: this request must never replace the regular photo backup
            // (or a different original). The host reuses an existing identical path + digest.
            val intent = JSONObject().put("requestId", uploadId).put("path", archivePath)
                .put("size", size).put("sha256", sha).put("blocks", blocks)
            val prepared = api.json(path("uploads"), "POST", intent)
            require(prepared.getString("uploadId") == uploadId && prepared.getInt("blockBytes") == BLOCK)
            val missing = prepared.getJSONArray("missing")
            require(missing.length() <= blocks.length())
            for (i in 0 until missing.length()) {
                checkActive()
                val index = missing.getInt(i)
                require(index in 0 until blocks.length())
                file.seek(index.toLong() * BLOCK)
                val bytes = ByteArray(length(size, index))
                file.readFully(bytes)
                require(bytes.sha256() == blocks.getString(index)) { "本地原图已变更，已停止归档" }
                api.call(path("uploads/$uploadId/blocks/$index"), "PUT", bytes = bytes)
            }
            checkActive()
            val result = api.json(path("uploads/$uploadId/commit"), "POST",
                JSONObject().put("requestId", UUID.randomUUID().toString()))
            val saved = result.getJSONObject("file")
            require(!result.getBoolean("conflict") && saved.getString("path") == archivePath) {
                "归档路径已被其他文件占用，请先在主机检查，未释放手机原图"
            }
            require(saved.getString("kind") == "file" && saved.getLong("size") == size &&
                saved.getString("sha256") == sha && saved.getInt("revision") > 0) { "主机未确认完整原图" }
            uuid(saved.getString("id"))
            saved.put("binding", binding).put("home", api.home.toString())
        }
        verify(ref)
        return ref
    }

    /** Always fetch every block from the host. A manifest or a local staging cache is not evidence. */
    fun verify(ref: JSONObject) = readVerified(ref, null)

    /** destination must be a new private staging file. No partial file is left after a failed read. */
    fun restore(ref: JSONObject, destination: File) {
        require(destination.createNewFile()) { "恢复暂存文件已存在" }
        var complete = false
        try {
            FileOutputStream(destination).use { output ->
                readVerified(ref, output)
                output.fd.sync()
            }
            complete = true
        } finally {
            if (!complete) destination.delete()
        }
    }

    private fun readVerified(ref: JSONObject, output: FileOutputStream?) {
        checkActive()
        require(ref.getString("binding") == binding && ref.getString("home") == api.home.toString()) {
            "原图属于另一个主机或备份来源，请切换回原主机"
        }
        val id = uuid(ref.getString("id"))
        val sha = ref.getString("sha256")
        val size = ref.getLong("size")
        require(sha.matches(Regex("[0-9a-f]{64}")) && validSize(size))
        // Renaming an item advances its revision. Resolve by stable ID, then read its actual
        // data only through binding-scoped routes; never restore some other file with that name.
        val current = try { api.json("files/$id") } catch (e: SyncHttpError) {
            if (e.status == 404 || e.status == 410) error("主机原图归档已删除或不可见，请先在主机文件中心恢复")
            throw e
        }
        require(current.getString("id") == id && current.getString("kind") == "file" &&
            current.getLong("size") == size) { "主机原图归档内容已变更，无法取回原件" }
        val revision = current.getInt("revision")
        require(revision > 0)
        val route = "files/$id"
        val manifest = api.json(path("$route/manifest?revision=$revision"))
        require(manifest.getLong("size") == size && manifest.getInt("blockBytes") == BLOCK &&
            manifest.getString("sha256") == sha) { "主机原图与归档指纹不一致" }
        val blocks = manifest.getJSONArray("blocks")
        require(blocks.length() == count(size))
        val digest = MessageDigest.getInstance("SHA-256")
        for (index in 0 until blocks.length()) {
            checkActive()
            val bytes = api.call(path("$route/blocks/$index?revision=$revision"))
            require(bytes.size == length(size, index) && bytes.sha256() == blocks.getString(index)) {
                "原图下载不完整，请重试"
            }
            digest.update(bytes)
            output?.write(bytes)
        }
        require(hash(digest) == sha) { "原图完整性校验未通过" }
        checkActive()
    }
}
