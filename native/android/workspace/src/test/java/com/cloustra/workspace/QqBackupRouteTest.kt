package com.cloustra.workspace

import org.junit.Assert.*
import org.junit.Test

class QqBackupRouteTest {
    private val route = QqBackupRoute()
    private fun page(title: String = "", labels: Set<String> = emptySet(), buttons: Set<String> = emptySet()) =
        route.step({ it == title }, labels::contains, buttons::contains)

    @Test fun startsOnHomeOrAnAlreadyOpenMenuAndClicksEachStepOnce() {
        assertEquals(QqBackupStep.PROFILE, page(labels = setOf("消息", "联系人"), buttons = setOf("账户及设置")))
        // The home screen is still in the accessibility tree behind the drawer.
        assertEquals(QqBackupStep.SETTINGS, page(labels = setOf("消息", "联系人", "夜间"), buttons = setOf("设置", "账户及设置")))
        assertEquals(QqBackupStep.GENERAL, page(title = "设置"))
        assertEquals(QqBackupStep.HISTORY, page(title = "通用"))
        assertEquals(QqBackupStep.COMPUTER, page(title = "聊天记录管理"))
        assertTrue(route.takeClick(QqBackupStep.HISTORY))
        assertFalse(route.takeClick(QqBackupStep.HISTORY))
        assertFalse(route.takeClick(QqBackupStep.PROFILE))
        assertTrue(route.takeClick(QqBackupStep.COMPUTER))
    }

    @Test fun leavesPcAuthorizationAndChatSelectionInQq() {
        val backup = "聊天记录备份/迁移"
        assertEquals(QqBackupStep.SIGN_IN, page(backup, setOf("请在电脑上登录相同账号", "打开电脑授权")))
        assertEquals(QqBackupStep.BACKUP, page(backup, setOf("备份聊天记录到电脑", "迁移到电脑")))
        assertEquals(QqBackupStep.HANDOFF, page(backup, setOf("打开电脑授权")))
        assertEquals(QqBackupStep.HANDOFF, page("选择聊天记录", setOf("全选", "确定")))
        assertFalse(route.takeClick(QqBackupStep.SIGN_IN))
        assertFalse(route.takeClick(QqBackupStep.HANDOFF))
    }

    @Test fun ignoresWordsInChatsAndUnrelatedSettings() {
        assertNull(page("工作群", setOf("设置", "聊天记录管理", "消息", "联系人", "备份聊天记录到电脑")))
        assertNull(page("聊天记录漫游", setOf("删除所有聊天记录")))
        assertNull(page(buttons = setOf("设置")))
    }
}
