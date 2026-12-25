package com.cloustra.workspace

import java.io.File
import com.cloustra.sync.WechatChatFiles
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatSpacePolicyTest {
    @Test fun onlyNativeThumbnailsInTheCorrespondingChatTreeCanTriggerRecall() {
        val raw = "MobileQQ/chatpic/chatraw/abc/Cache_123"
        assertTrue(ChatImagePreview.candidate(raw, "MobileQQ/chatpic/chatthumb/def/Cache_456_hd"))
        assertFalse(ChatImagePreview.candidate(raw, "MobileQQ/shortvideo/thumbs/frame.png"))
        assertTrue(ChatImagePreview.candidate("alice/image2/01/23/abc", "alice/image2/01/23/th_abc"))
        assertFalse(ChatImagePreview.candidate("alice/image2/01/23/abc", "bob/image2/01/23/th_abc"))
        assertFalse(ChatImagePreview.candidate("Download/a.jpg", "Download/th_a.jpg"))
    }

    @Test fun nativeThumbnailMatchMustBeDistinctAndHaveImageDetail() {
        val colors = IntArray(16 * 16 * 3) { (it / 3) % 180 }
        val raw = ChatImagePreview.Signature(1080, 1920, colors)
        fun thumb(path: String, delta: Int) = ChatImagePreview.Thumb(path, File(path), "stamp") to
            ChatImagePreview.Signature(395, 702, IntArray(colors.size) { colors[it] + delta })
        val yes = thumb("related", 2)
        assertEquals(yes.first, ChatImagePreview.match(raw, sequenceOf(yes, thumb("unrelated", 22))))
        assertEquals(null, ChatImagePreview.match(raw, sequenceOf(yes, thumb("similar", 3))))
        assertEquals(null, ChatImagePreview.match(raw, sequenceOf(thumb("different", 14))))
        assertEquals(null, ChatImagePreview.match(raw.copy(width = 1920), sequenceOf(yes)))
        val solid = raw.copy(colors = IntArray(colors.size) { 88 })
        assertEquals(null, ChatImagePreview.match(solid, sequenceOf(yes.first to solid)))
    }

    @Test fun privateListThumbnailHasAnAbsoluteAndRelativeByteLimit() {
        assertEquals(8192, ChatImagePreview.budget(596119))
        assertEquals(2048, ChatImagePreview.budget(32768))
        assertEquals(0, ChatImagePreview.budget(8))
        assertEquals(8192, ChatImagePreview.budget(Long.MAX_VALUE))
    }

    @Test fun retainedForFifteenFullDaysByDefault() {
        val day = 86_400_000L
        val now = 100 * day
        assertTrue(ChatSpacePolicy.due(now - 15 * day, now))
        assertFalse(ChatSpacePolicy.due(now - 15 * day + 1, now))
        assertFalse(ChatSpacePolicy.due(0, now))
        assertFalse(ChatSpacePolicy.due(now + day, now))
        assertFalse(ChatSpacePolicy.due(now - 30 * day, now, now))
        assertFalse(ChatSpacePolicy.due(now - day, now - 20 * day, now))
        assertFalse(ChatSpacePolicy.due(now - 30 * day, 0, now))
        assertTrue(ChatSpacePolicy.due(now - 18 * day, now - 15 * day, now))
    }

    @Test fun keepsChatPreviewsWhenTheOriginalIsReleased() {
        assertTrue(ChatSpacePolicy.isPreview("MobileQQ/chatpic/chatthumb/de/Cache_aa_hd"))
        assertTrue(ChatSpacePolicy.isPreview("MobileQQ/shortvideo/thumbs/frame.png"))
        assertTrue(ChatSpacePolicy.isPreview("image2/01/23/th_abcd"))
        assertFalse(ChatSpacePolicy.isPreview("MobileQQ/chatpic/chatraw/ab/Cache_ab"))
        assertFalse(ChatSpacePolicy.isPreview("附件/合同.pdf"))
    }

    @Test fun aReturnedCopyGetsOneFullRetentionPeriodEvenIfItKeepsItsOldModificationDate() {
        val day = 86_400_000L
        val oldDate = 3 * day
        val firstScan = 30 * day
        val since = ChatSpacePolicy.returnedSince("", 0, "first-copy", firstScan)
        assertEquals(firstScan, since)
        assertFalse(ChatSpacePolicy.due(oldDate, since, firstScan + 15 * day - 1))
        val repeated = ChatSpacePolicy.returnedSince("first-copy", since, "first-copy", firstScan + 14 * day)
        assertEquals(since, repeated)
        assertTrue(ChatSpacePolicy.due(oldDate, repeated, firstScan + 15 * day))
        val nextCopy = ChatSpacePolicy.returnedSince("first-copy", since, "replacement-copy", firstScan + 16 * day)
        assertEquals(firstScan + 16 * day, nextCopy)
        assertFalse(ChatSpacePolicy.due(oldDate, nextCopy, firstScan + 16 * day))
    }

    @Test fun missingOriginalsAndRemovedSubfoldersDoNotQueryAMissingDocumentId() {
        val tree = mapOf("root" to setOf("root/QQ"), "root/QQ" to setOf("root/QQ/file.txt"))
        assertTrue(ChatSpacePolicy.listed("root", "QQ/file.txt", tree::getValue))
        assertFalse(ChatSpacePolicy.listed("root", "QQ/removed.txt", tree::getValue))
        assertFalse(ChatSpacePolicy.listed("root", "QQ/removed-folder/file.txt", tree::getValue))
    }

    @Test fun wechatScansOnlyReceivedMediaAndExportFolders() {
        val account = "a".repeat(32)
        for (path in listOf("Download/档案", "WeiXin/照片.jpg", "$account/image2/01/23/image",
                "$account/voice2/01/record.amr", "$account/video/clip.mp4", "$account/attachment/资料.zip")) {
            assertTrue(WechatChatFiles.includes(path, false))
            val parts = path.split('/')
            for (i in 1 until parts.size) assertTrue(WechatChatFiles.includes(parts.take(i).joinToString("/"), true))
        }
        for (path in listOf("wallet", "card/video/ad", "xlog/log", "$account/EnMicroMsg.db",
                "$account/image2/temp/partial", "$account/voice2/.temp")) assertFalse(WechatChatFiles.includes(path, false))
    }
}
