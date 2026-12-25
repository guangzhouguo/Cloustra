package com.cloustra.workspace

import android.content.Intent
import android.os.Bundle
import android.widget.TextView
import java.util.concurrent.Executors

class PhoneDeviceActivity : NativeWorkspaceActivity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var device: PhoneDevice
    private lateinit var status: TextView
    private lateinit var action: TextView
    private var joined = false
    private var owner: String? = null
    private lateinit var sharing: android.widget.LinearLayout
    private lateinit var approval: android.widget.LinearLayout
    private lateinit var ui: BackupUi
    private val listener = { showApproval() }
    override fun onResume() {
        super.onResume()
        PhoneApproval.listener = listener
        showApproval()
    }
    override fun onPause() {
        if (PhoneApproval.listener === listener) PhoneApproval.listener = null
        super.onPause()
    }
    private fun showApproval() {
        approval.removeAllViews()
        val req = PhoneApproval.pending ?: return
        if (!joined || req.owner != owner || !device.applications.shared(req.owner)) return
        val card = ui.panel()
        ui.pad(card, 16, 16, 16, 16)
        ui.add(card, ui.label(mobileText("电脑请求打开「${req.name}」", "Your computer wants to open “${req.name}”"), 17, bold = true))
        ui.add(card, ui.label(req.app, 13, ui.muted))
        req.train?.let {
            val whenText = java.time.Instant.ofEpochMilli(it.departure).atZone(java.time.ZoneId.of("Asia/Shanghai"))
                .format(java.time.format.DateTimeFormatter.ofPattern("MM-dd HH:mm"))
            val route = "${it.train} ${it.origin} → ${it.destination}"
            ui.add(card, ui.label(mobileText(
                "$route，北京时间 $whenText 出发。将创建提前 ${req.lead} 分钟开始的日程草稿，请在日历确认保存。",
                "$route departs at $whenText Beijing time. A draft event will start ${req.lead} minutes earlier. Confirm and save it in Calendar."
            ), 15), 8)
        }
        if (req.label != null) ui.add(card, ui.label(mobileText("查找「", "Find “") + req.label + mobileText("」，需要你再次确认才会点一次。", "”. Confirm again to tap it once."), 15), 8)
        fun decide(accepted: Boolean) {
            if (req != PhoneApproval.pending) return
            approval.removeAllViews()
            ui.add(approval, ui.label(mobileText("正在核对本次请求…", "Verifying the request…"), 14))
            worker.execute {
                try {
                    device.respond(device.session(), req, accepted, this)
                } catch (_: Exception) {
                    runOnUiThread {
                        if (!isDestroyed) {
                            showApproval()
                            status.text = mobileText("未能核对请求。请检查网络、任务是否过期或已撤销。", "Failed to verify the request. Please check the network and whether the task has expired or been revoked.")
                        }
                    }
                }
            }
        }
        ui.add(card, ui.button(mobileText("确认打开", "Confirm and open"), true) { decide(true) }, 10)
        ui.add(card, ui.button(mobileText("拒绝本次请求", "Decline")) { decide(false) }, 6)
        ui.add(approval, card, 12)
    }
    private fun showSharing(key: String) {
        sharing.removeAllViews()
        if (!joined) return
        val apps = device.applications
        ui.section(sharing, mobileText("电脑端手机工作台", "Phone access from your computer"))
        val share = ui.toggle(mobileText("共享可启动的应用列表", "Shared List of Launchable Applications"), apps.shared(key))
        val stats = ui.toggle(mobileText("允许按应用统计通知", "Allow statistical notifications per application"), apps.summaries(key))
        ui.add(sharing, share)
        ui.add(sharing, ui.label(mobileText("向本账号的登记电脑提供应用名称、包名、版本和安装标记。打开应用和点屏均需在手机确认。关闭后下次连接时清除电脑上的清单和授权。", "Provide the application name, package name, version, and installation flag for the registered computer of this account. Both turning on the application and pressing the screen should be confirmed on the mobile device. After turning off, the list and authorization on the computer will be cleared when connecting again."), 14, ui.muted), 4)
        ui.add(sharing, stats, 8)
        ui.add(sharing, ui.label(mobileText("还需开启手机助手的通知读取权限。仅返回已授权应用的可见通知数量和物流分类，不传正文。", "It is also necessary to enable the notification reading permission in the mobile assistant. Only the number of visible notifications and logistics categories for authorized applications are returned; the actual text of the notifications is not transmitted."), 14, ui.muted), 4)
        val trains = ui.toggle(mobileText("允许从铁路 12306 通知提取车次", "Allow notifications for train pick-up from Railway 12306"), apps.rail(key))
        ui.add(sharing, trains, 8)
        ui.add(sharing, ui.label(mobileText("仅在查询时向电脑提供车次、出发站、到达站和发车时间，可预填日历，保存前由你核对。", "Provide the train number, departure station, arrival station, and departure time to the computer only during the query process. The calendar can be pre-filled, and you should verify it before saving."), 14, ui.muted), 4)
        trains.isEnabled = stats.isChecked
        stats.isEnabled = share.isChecked
        share.setOnCheckedChangeListener { _, enabled ->
            stats.isEnabled = enabled
            if (!enabled) stats.isChecked = false
            apps.configure(key, enabled, stats.isChecked, trains.isChecked)
        }
        stats.setOnCheckedChangeListener { _, enabled ->
            trains.isEnabled = enabled
            if (!enabled) trains.isChecked = false
            apps.configure(key, share.isChecked, enabled, trains.isChecked)
        }
        trains.setOnCheckedChangeListener { _, enabled -> apps.configure(key, share.isChecked, stats.isChecked, enabled) }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = mobileText("本机设备", "This device")
        device = PhoneDevice(this)
        ui = BackupUi(this)
        val body = ui.page(mobileText("本机设备", "This device"), mobileText("返回工作台", "Back to workspace"))
        val card = ui.panel()
        ui.pad(card, 16, 16, 16, 16)
        ui.add(card, ui.label(android.os.Build.MODEL, 22, bold = true))
        status = ui.label("", 15, ui.muted)
        ui.add(card, status, 10)
        ui.add(body, card)
        approval = ui.column()
        ui.add(body, approval)
        action = ui.button("", true) { refresh(true) }
        ui.add(body, action, 16)
        ui.add(body, ui.button(mobileText("手机助手", "Mobile Assistant")) {
            startActivity(Intent(this, PhoneAssistantActivity::class.java))
        }, 8)
        sharing = ui.column()
        ui.add(body, sharing)
        refresh(false)
    }
    private fun refresh(change: Boolean) {
        action.isEnabled = false;status.text = mobileText("正在核对账号…", "Checking the account information…")
        worker.execute {
            try {
                if(change && joined) {
                    device.pauseLocal()
                    stopService(Intent(this,PhoneDeviceService::class.java))
                    runCatching { device.pauseOnHost(device.session()) }
                } else if(change) {
                    device.enroll(device.session())
                }
                val session = device.session()
                val enabled = device.enabledFor(session)
                runOnUiThread {
                    if(isDestroyed || isFinishing)return@runOnUiThread
                    joined=enabled
                    owner=session.key
                    showApproval()
                    showSharing(session.key)
                    if(enabled) PhoneDeviceService.start(this)
                    status.text = if(enabled) mobileText("这部手机已加入账号。可在下方设置应用共享，或在电脑的「设备」中点开本机，查询状态、振动或启动备份。", "This phone has been connected to an account. You can set up application sharing below, or open the device on your computer to check the status, set vibration, or start backup.") else mobileText("加入后，可在电脑的账号设备列表中点开这部手机，用对话查询状态、让手机振动或启动已授权备份。", "After joining, you can open this mobile device in the account device list on your computer. Use the dialog to check the status, make the phone vibrate, or initiate authorized backups.")
                    action.text = if(enabled) mobileText("暂停接收手机任务", "Pause receiving mobile phone tasks") else mobileText("将本机加入账号", "Add This Device to an Account");action.isEnabled=true
                }
            } catch (e: Exception) {
                runOnUiThread { if(!isDestroyed){status.text=e.localizedMessage?:mobileText("暂时无法连接账号", "Unable to connect to the account for the time being");action.text=mobileText("重试", "Retry");joined=false;action.isEnabled=true} }
            }
        }
    }
    override fun onDestroy(){worker.shutdown();super.onDestroy()}
}
