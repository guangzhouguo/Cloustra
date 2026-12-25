package com.cloustra.workspace

import android.content.Context
import java.util.Locale

// The signed workspace sends only the selected language over its appearance port.
// Standalone activities may start before the workspace has ever opened.
internal object MobileLanguage {
    @Volatile private var preference: String? = null
    private fun prefs(context: Context) =
        context.getSharedPreferences("workspace-appearance", Context.MODE_PRIVATE)

    fun restore(context: Context) {
        preference = prefs(context).getString("language", null)
    }

    fun receive(context: Context, message: String?): Boolean {
        val next = when (message) {
            "language:en" -> "en"
            "language:zh-CN" -> "zh-CN"
            else -> return false
        }
        if (preference != next) {
            preference = next
            prefs(context).edit().putString("language", next).apply()
        }
        return true
    }

    val english: Boolean get() = (preference ?: Locale.getDefault().language) == "en"
}

internal fun mobileText(zh: String, en: String) = if (MobileLanguage.english) en else zh

// Workers store status in the original language. Never translate paths, names or source IDs.
internal fun backupStatus(value: String): String {
    if (!MobileLanguage.english) return value
    return when (value) {
        "不支持的数据来源" -> "Unsupported data sources"
        "不能写入同步文件" -> "Unable to write the synchronization file"
        "不能创建同步目录" -> "Unable to create synchronization directory"
        "主机原图归档已删除或不可见，请先在主机文件中心恢复" -> "The original archive of the Host has been deleted or is not visible. Please restore it in the Host File Center"
        "主机授权失效，请重新登录" -> "Host authorization has expired. Please log in again"
        "主机需要正常 HTTPS 入口" -> "The host requires a proper HTTPS entry point"
        "任务设置已变化，已停止旧传输" -> "Task settings have changed. The old transfer has been stopped"
        "冲突副本目录发生变化，请在文件中心处理" -> "The conflict copy directory has changed. Please handle it in the File Center"
        "原图为空或超过 4 GiB，不能归档" -> "The original image is empty or exceeds 4 GiB, so it cannot be archived"
        "原图完整性校验未通过" -> "The integrity verification of the original image failed"
        "同步已暂停" -> "Synchronization Paused"
        "同步未完成" -> "Sync incomplete"
        "响应超出同步协议上限" -> "Responding beyond the synchronization protocol limit"
        "备份不会删除手机数据" -> "Backups do not delete mobile device data"
        "备份不会删除系统照片" -> "Backups will not delete system images"
        "备份中" -> "Backing up"
        "备份相册中已授权的视频。" -> "Back up the authorized videos in the photo album."
        "备份系统媒体库中的音频。应用内的录音可先导出到备份目录。" -> "Back up the audio in the system media library. Recordings within the application can be exported to the backup directory."
        "导出快照已失效" -> "Export snapshot failed"
        "导出数据超过 64 MiB，未上传不完整备份" -> "Export data exceeds 64 MiB. An incomplete backup was not uploaded"
        "尚未完成" -> "Not completed yet"
        "工作台登录已变化，请重新开启备份" -> "Workbench login has changed. Please restart the backup process"
        "已关闭" -> "Off"
        "已取消" -> "Canceled"
        "已同步" -> "Synced"
        "已完成一批，等待继续" -> "Batch complete. Waiting to resume."
        "已开启" -> "On"
        "已暂停" -> "Paused"
        "帐号已退出，请重新授权" -> "Signed out. Authorize again to continue."
        "待连接" -> "Not connected"
        "恢复暂存文件已存在" -> "The restore file already exists"
        "手机数据备份不能切换为双向同步，请在主机恢复单向备份" -> "Mobile data backup cannot be switched to bidirectional synchronization. Please restore the one-way backup on the host"
        "手机数据来源仅支持单向备份" -> "Mobile device data sources only support one-way backup"
        "手机暂存空间不足" -> "Insufficient storage space on the mobile phone"
        "文件不可用" -> "The file is unavailable"
        "文件不可读" -> "The file is unreadable"
        "文件夹授权不可用" -> "Folder authorization is not available"
        "文件夹授权已失效，请重新授权；主机备份保留" -> "Folder authorization has expired. Please reauthorize it. Host backup retained"
        "文件夹超过 10000 项上限" -> "The number of folders exceeds the upper limit of 10,000"
        "文件已不可用" -> "The file is no longer available"
        "文件提供方不可写" -> "The file provider is not writable"
        "文件提供方不支持可恢复删除，已保留原件" -> "The file provider does not support recoverable deletion; the original file has been preserved"
        "文件提供方不支持可恢复替换" -> "The file provider does not support recoverable replacement"
        "文件提供方不支持安全改名，原文件已保留" -> "The file provider does not support safe renaming. The original file will be retained"
        "文件超过 4 GiB 上限" -> "The file exceeds the maximum size of 4 GiB"
        "无法保留本地冲突副本" -> "Unable to retain local conflicting copies"
        "无法读取文件名" -> "Unable to read the file name"
        "日历" -> "Calendar"
        "日历事件会导出为 ICS 文件，可在新手机导入。" -> "Calendar events will be exported as ICS files, which can be imported into new phones."
        "日历导出超过容量限制，未上传不完整备份" -> "Calendar export exceeded the capacity limit. An incomplete backup was not uploaded"
        "日历数据超过 50000 项，未上传不完整备份" -> "Calendar data exceeds 50,000 items. An incomplete backup has not been uploaded"
        "日历读取未完成，主机备份保留" -> "Calendar reading is incomplete. Host backup retained"
        "未开启" -> "Off"
        "未确认文件保存" -> "Unconfirmed file save"
        "未确认本地冲突副本" -> "Unconfirmed Local Conflict Copies"
        "本地原图已变更，已停止归档" -> "The original local image has been changed. Archiving has been stopped"
        "来源文件不可读，未传播删除" -> "Source file is unreadable, not disseminated and deleted"
        "来源目录离线，未传播删除" -> "Source directory is offline. Not disseminated and deleted"
        "检测到大量删除，请先在主机文件中心确认，已暂停传播" -> "Multiple deletions have been detected. Please confirm in the Host File Center first. Propagation has been paused"
        "正在同步" -> "Syncing"
        "源文件在读取时变化，未上传混合内容" -> "The source file has changed upon reading. No mixed content has been uploaded"
        "照片授权或内容已不可用" -> "Photo licensing or content is no longer available"
        "目录正在变化，未传播删除" -> "Table of contents is changing, not yet disseminated and deleted"
        "目录读取未完成，未传播删除" -> "Directory reading is incomplete. Deletion has not been propagated"
        "目标出现本地修改，已停止覆盖" -> "Target is being modified locally. Overwriting has been stopped"
        "相册使用单向备份" -> "The album uses one-way backup"
        "相册列表读取未完成，主机备份保留" -> "Album list reading is incomplete. Host backup retained"
        "相册授权已失效，请重新授权；主机备份保留" -> "Album authorization has expired. Please reauthorize it. Host backup retained"
        "等待 Wi-Fi" -> "Waiting for Wi-Fi"
        "等待创建换机目录" -> "Waiting for the transfer folder"
        "等待同步" -> "Waiting to sync"
        "等待系统调度" -> "Scheduled"
        "等待重新核对" -> "Waiting to recheck"
        "联系人会导出为 VCF 文件，可在新手机导入。" -> "The contact information will be exported as a VCF file, which can be imported into a new phone."
        "联系人导出未完成" -> "Contact export not completed"
        "视频" -> "Videos"
        "通讯录" -> "Contacts"
        "通讯录导出超过 64 MiB，未上传不完整备份" -> "Exporting contacts exceeded 64 MiB; an incomplete backup was not uploaded"
        "通讯录读取未完成" -> "Contact list reading is incomplete"
        "通讯录读取未完成，主机备份保留" -> "Contact list reading is incomplete. Host backup retained"
        "通讯录超过 20000 项，未上传不完整备份" -> "The address book contains more than 20,000 entries, and an incomplete backup has not been uploaded"
        "需处理" -> "Needs attention"
        "需授权" -> "Permission needed"
        "需要处理" -> "Needs attention"
        "音频与录音" -> "Audio and recordings"
        "音频列表读取未完成，主机备份保留" -> "Audio list reading is incomplete. Host backup retained"
        "音频已不可读" -> "The audio is unreadable"
        else -> value
    }
}

internal val MigrationApp.displayName get() = if (this == MigrationApp.WECHAT) mobileText(label, "WeChat") else label
