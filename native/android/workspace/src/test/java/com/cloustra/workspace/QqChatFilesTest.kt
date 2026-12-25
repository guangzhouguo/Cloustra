package com.cloustra.workspace

import com.cloustra.sync.QqChatFiles
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QqChatFilesTest {
    @Test fun chatFilesAndTheirParentFoldersAreReachable() {
        val files = listOf(
            "MobileQQ/chatpic/chatraw/abc/Cache_-abc",
            "MobileQQ/chatpic/chatthumb/def/Cache_def_hd",
            "MobileQQ/12345/ptt/202611/24/clip.amr",
            "MobileQQ/67890/ptt/voice.slk",
            "MobileQQ/shortvideo/ab/recording.mp4",
            "MobileQQ/shortvideo/thumbs/frame.png",
            "QQfile_recv/工作文件.txt",
            "QQfile_recv/项目/无扩展名",
            "QQfile_recv/nt_qq_example/File/资料.zip",
            "QQfile_recv/nt_data/nt_qq_example/guildFileTransfer/download/报告.pdf"
        )
        for (file in files) {
            assertTrue(file, QqChatFiles.includes(file, directory = false))
            val parts = file.split('/')
            for (depth in 1 until parts.size) {
                val parent = parts.take(depth).joinToString("/")
                assertTrue(parent, QqChatFiles.includes(parent, directory = true))
            }
        }
    }

    @Test fun skipsUnrelatedAndPartialContentBeforeScanningIt() {
        for (path in listOf(
            "wxminiapp", "MobileQQ/diskcache", "MobileQQ/12345/private",
            "MobileQQ/chatpic/Temp", "MobileQQ/shortvideo/Temp/partial.mp4",
            "MobileQQ/12345/ptt/Temp", "QQfile_recv/.thumbnails",
            "QQfile_recv/nt_qq_example/File/OriTemp",
            "QQfile_recv/nt_data/global", "QQfile_recv/nt_data/nt_qq_example/mmkv",
            "QQfile_recv/nt_data/nt_qq_example/avatar", "QQfile_recv/nt_data/nt_qq_example/remoting",
            "QQfile_recv/nt_data/nt_qq_example/guildFileTransfer/upload"
        )) {
            assertFalse(path, QqChatFiles.includes(path, directory = true))
            assertFalse(path, QqChatFiles.includes(path, directory = false))
        }
        assertFalse(QqChatFiles.includes("MobileQQ/12345", directory = false))
        assertFalse(QqChatFiles.includes("QQfile_recv/nt_data/nt_qq_example", directory = false))
    }
}
