package com.cloustra.workspace

/** Each button belongs to a particular QQ screen. The last two states hand control back to QQ. */
internal enum class QqBackupStep(val label: String? = null) {
    PROFILE("账户及设置"), SETTINGS("设置"), GENERAL("通用"), HISTORY("聊天记录管理"),
    COMPUTER("备份/迁移聊天记录到电脑"), BACKUP("备份聊天记录到电脑"), SIGN_IN, HANDOFF
}

internal class QqBackupRoute {
    var sawQq = false
    private var lastClick: QqBackupStep? = null

    fun step(title: (String) -> Boolean, visible: (String) -> Boolean, button: (String) -> Boolean): QqBackupStep? {
        return when {
            title("聊天记录备份/迁移") -> when {
                visible("请在电脑上登录相同账号") -> QqBackupStep.SIGN_IN
                visible("备份聊天记录到电脑") -> QqBackupStep.BACKUP
                else -> QqBackupStep.HANDOFF
            }
            title("备份聊天记录到电脑") || title("选择聊天记录") -> QqBackupStep.HANDOFF
            title("聊天记录管理") -> QqBackupStep.COMPUTER
            title("通用") -> QqBackupStep.HISTORY
            title("设置") -> QqBackupStep.GENERAL
            button("设置") && (visible("打卡") || visible("夜间")) -> QqBackupStep.SETTINGS
            button("账户及设置") && visible("消息") && visible("联系人") -> QqBackupStep.PROFILE
            else -> null
        }
    }

    // Window events are repeated, and underlying controls can still be visible during a transition.
    fun takeClick(step: QqBackupStep): Boolean {
        if (step.label == null || step.ordinal <= (lastClick?.ordinal ?: -1)) return false
        lastClick = step
        return true
    }

    fun timeoutMessage() = if ((lastClick?.ordinal ?: -1) >= QqBackupStep.COMPUTER.ordinal)
        "请按 QQ 当前页面的提示继续电脑备份。"
    else "未找到 QQ 备份入口。请回到 QQ 消息首页，再点云舱的备份按钮。"
}
