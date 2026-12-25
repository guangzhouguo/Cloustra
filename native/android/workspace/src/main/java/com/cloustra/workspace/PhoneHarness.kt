package com.cloustra.workspace

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

/** Only offline diagnostics may enter the bundled runtime. Model requests belong to the account brain. */
internal class PhoneHarness(private val context: Context) {
    private val directory = File(context.applicationInfo.nativeLibraryDir)
    val available get() = File(directory, "libcloustra_node.so").canExecute()
    private var process: Process? = null
    private var cancelled = false

    fun probe(): JSONObject {
        check(available) { mobileText("这款手机的处理器暂不支持本地引擎。", "The processor of this mobile phone does not support the local engine currently.") }
        val script = File.createTempFile("phone-harness-", ".mjs", context.cacheDir)
        try {
            context.assets.open("phone-assistant/engine.mjs").use { source ->
                script.outputStream().use { destination -> source.copyTo(destination) }
            }
            val child = synchronized(this) {
                check(!cancelled) { mobileText("请求已取消。", "Request canceled.") }
                ProcessBuilder(File(directory, "libcloustra_node.so").path, script.path)
                    .directory(context.cacheDir)
                    .redirectError(File("/dev/null"))
                    .apply {
                        environment().remove("NODE_OPTIONS")
                        environment().remove("DEEPSEEK_BASE_URL")
                        environment().remove("DEEPSEEK_API_KEY")
                        environment()["LD_LIBRARY_PATH"] = directory.path
                        environment()["HOME"] = context.cacheDir.path
                    }.start().also { process = it }
            }
            child.outputStream.bufferedWriter(Charsets.UTF_8).use { it.write(JSONObject().put("probe", true).toString()) }
            // Drain stdout while the child runs, including output larger than an Android pipe.
            var response: String? = null
            val reader = Thread {
                response = runCatching { child.inputStream.bufferedReader(Charsets.UTF_8).use { it.readLine() } }.getOrNull()
            }.apply { start() }
            if (!child.waitFor(100, TimeUnit.SECONDS)) {
                child.destroyForcibly()
                error(mobileText("请求超时，请检查网络后重试。", "Request timed out. Please check your network and try again."))
            }
            reader.join(2000)
            val result = response?.let { runCatching { JSONObject(it) }.getOrNull() }
                ?: error(mobileText("手机引擎未返回结果。", "The mobile app engine did not return any results."))
            if (result.has("error")) error(result.getString("error"))
            check(child.exitValue() == 0) { mobileText("手机引擎意外退出。", "The mobile app engine exited unexpectedly.") }
            return result
        } finally {
            synchronized(this) { process?.destroyForcibly(); process = null }
            script.delete()
        }
    }

    @Synchronized fun cancel() {
        cancelled = true
        process?.destroyForcibly()
    }
}
