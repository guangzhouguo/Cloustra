package com.cloustra.workspace

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import com.cloustra.sync.SyncHttpError
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PhoneDeviceService : Service() {
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private lateinit var device: PhoneDevice
    private var connected: PhoneDevice.Session? = null
    private var running = false
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onCreate() {
        super.onCreate()
        device = PhoneDevice(this)
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("phone-device", mobileText("手机设备连接", "Mobile device connection"), NotificationManager.IMPORTANCE_LOW))
        val settings = PendingIntent.getActivity(this, 0, Intent(this, PhoneDeviceActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = android.app.Notification.Builder(this, "phone-device")
            .setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle(mobileText("云舱手机设备", "Cloustra mobile device"))
            .setContentText(mobileText("正在接收账号中的设备对话任务，点此管理", "Receiving the device conversation task for the account. Click here to manage it")).setContentIntent(settings).setOngoing(true).build()
        startForeground(7512, notification)
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!device.enabled()) { stopSelf(); return START_NOT_STICKY }
        if (!running) {
            running = true
            worker.scheduleWithFixedDelay(::checkTasks, 0, 4, TimeUnit.SECONDS)
        }
        return START_STICKY
    }
    private fun checkTasks() {
        try {
            if (!device.enabled()) { stopSelf(); return }
            val session = device.session()
            if (!device.enabledFor(session)) { stopSelf(); return }
            if (session != connected) { device.renew(session); connected = session }
            device.poll(session)
        } catch (e: Exception) {
            connected = null
            device.invalidate()
            if (!device.enabled() || WorkspaceTarget.selected(this)?.let { com.cloustra.sync.SyncApi.accountCookie(it) } == null ||
                e is SyncHttpError && e.status == 401) stopSelf()
        }
    }
    override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }
    override fun onDestroy() {
        worker.shutdownNow()
        PhoneApproval.show(null)
        PhoneApproval.invalidateTap(null)
        super.onDestroy()
    }
    companion object {
        fun start(context: Context) {
            if (PhoneDevice(context).enabled()) context.startForegroundService(Intent(context, PhoneDeviceService::class.java))
        }
    }
}
