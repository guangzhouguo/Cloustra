package com.cloustra.workspace

import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/** Only display and control fields belong in the view state. Background sync also updates credentials. */
internal data class BackupSourceState(
    val source: String, val uri: String, val name: String, val app: MigrationApp?,
    val paused: Boolean, val needsAuth: Boolean, val state: String, val error: String,
    val files: Long, val lastCheck: Long, val wifiOnly: Boolean, val chargingOnly: Boolean
) {
    val shortState get() = when {
        needsAuth -> mobileText("需授权", "Permission needed")
        paused -> mobileText("已暂停", "Paused")
        error.isNotBlank() -> mobileText("需处理", "Needs attention")
        state == "正在同步" -> mobileText("备份中", "Backing up")
        else -> mobileText("已开启", "On")
    }
}

internal class BackupOverview(private val ui: BackupUi) {
    private val pale = ui.muted
    private val sourceCount = number()
    private val fileCount = number()
    private val connection = ui.label("", 12, ui.ink, true)
    private val last = ui.label("", 12, pale)
    private val dot = View(connection.context)
    private val marker = ui.horizontal()
    val view = ui.column()

    init {
        view.background = ui.shape(ui.surface, 17, ui.line)
        ui.pad(view, 18, 14, 16, 13)
        val head = ui.horizontal()
        ui.flex(head, ui.label(mobileText("备份概览", "Backup overview"), 16, ui.ink, true))
        marker.background = ui.shape(ui.paper, 18)
        ui.pad(marker, 9, 4, 9, 4)
        marker.addView(dot, ui.dp(6), ui.dp(6))
        ui.pad(connection, 5, 0, 0, 0)
        marker.addView(connection)
        head.addView(marker)
        ui.add(view, head)
        val metrics = ui.horizontal()
        ui.flex(metrics, metric(sourceCount, mobileText("已开启来源", "Source enabled")))
        ui.flex(metrics, metric(fileCount, mobileText("已备份文件", "Backed-up files")), 4)
        val config = view.resources.configuration
        if (config.screenWidthDp >= 320 && config.fontScale <= 1.35f) {
            val width = if (config.screenWidthDp < 380) 76 else 90
            metrics.addView(ui.icon(R.drawable.backup_cloud_art), ui.dp(width), ui.dp(67))
        }
        ui.add(view, metrics, 8)
        val divider = View(view.context).apply { setBackgroundColor(ui.line) }
        view.addView(divider, LinearLayout.LayoutParams(MATCH_PARENT, ui.dp(1)).apply {
            topMargin = ui.dp(10)
        })
        val foot = ui.horizontal()
        foot.addView(ui.icon(R.drawable.backup_clock, pale), ui.dp(14), ui.dp(14))
        ui.flex(foot, last, 6)
        ui.add(view, foot, 9)
    }

    private fun number() = ui.label("—", 30, ui.ink).apply {
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        minHeight = android.util.TypedValue.applyDimension(android.util.TypedValue.COMPLEX_UNIT_SP, 38f, resources.displayMetrics).toInt()
        gravity = Gravity.CENTER_VERTICAL
        setSingleLine()
        setAutoSizeTextTypeUniformWithConfiguration(14, 30, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
    }

    private fun metric(value: TextView, title: String) = ui.column().apply {
        addView(value, LinearLayout.LayoutParams(-1, -2))
        ui.add(this, ui.label(title, 12, pale), 2)
    }

    fun update(connected: Boolean, checking: Boolean, jobs: List<BackupSourceState>, time: String) {
        val signal = when {
            connected -> ui.positive
            checking -> pale
            else -> ui.warning
        }
        dot.background = ui.shape(signal, 5)
        connection.text = when { connected -> mobileText("已连接", "Connected"); checking -> mobileText("连接中", "Connecting"); else -> mobileText("未连接", "Not connected") }
        sourceCount.text = if (connected) jobs.count { !it.paused }.toString() else "—"
        fileCount.text = if (connected) java.text.NumberFormat.getIntegerInstance().format(jobs.sumOf { it.files }) else "—"
        last.text = when {
            !connected && checking -> mobileText("正在读取备份状态", "Reading backup status…")
            !connected -> mobileText("可在备份设置中重新连接", "Can be reconnected in backup settings")
            time.isEmpty() -> mobileText("尚无成功检查记录", "No successful check records yet")
            else -> mobileText("最近成功检查  $time", "Last successful check: $time")
        }
    }
}

internal fun BackupUi.appTile(app: MigrationApp, summary: String, action: () -> Unit): LinearLayout {
    val card = column()
    card.background = shape(surface, 16, line)
    pad(card, 14, 12, 12, 13)
    val top = horizontal()
    val iconArea = FrameLayout(card.context)
    iconArea.addView(tileIcon(app.icon, app.tone, 37), FrameLayout.LayoutParams(dp(37), dp(37), Gravity.START))
    flex(top, iconArea)
    top.addView(icon(R.drawable.backup_next, muted), dp(15), dp(16))
    add(card, top)
    add(card, label(app.label, 18, bold = true), 9)
    add(card, label(summary, 13, muted), 3)
    press(card, "${app.label}，$summary", action)
    return card
}
