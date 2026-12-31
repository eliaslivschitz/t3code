package com.t3tools.t3code.plus.control

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.t3voicetranscription.ReactTimerPulse

class ThreadSyncService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null
    private var taskId: Int? = null
    private var taskContext: ReactContext? = null
    private var reactListener: ReactInstanceEventListener? = null

    private var reportedHolding = false

    private fun reportHold(context: ReactContext?) {
        val holding = isHolding()
        if (holding == reportedHolding || context?.hasActiveReactInstance() != true) return
        reportedHolding = holding
        context.emitDeviceEvent("t3ThreadSyncHoldChanged", holding)
    }

    private val pulse = object : Runnable {
        override fun run() {
            if (batterySaverOn()) {
                running = false
                stopSelf()
                return
            }
            val context = currentReactContext()
            val id = taskId
            // A reload swaps the React context and a finished task is gone for good. Either
            // leaves a stale id that would stop the task from ever starting again.
            if (id != null && context != null &&
                (taskContext !== context || !HeadlessJsTaskContext.getInstance(context).isTaskRunning(id))
            ) {
                finishHeadless()
            }
            if (context != null && ReactTimerPulse.pulse(context)) {
                ThreadSyncService.lastPulseAtMs = System.currentTimeMillis()
            } else if (taskId == null && context != null) {
                startHeadless(context)
            }
            reportHold(context)
            handler.postDelayed(this, ThreadSyncHold.PULSE_MS)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Even a start overtaken by Battery Saver must satisfy startForegroundService before stopping.
        running = promoteToForeground()
        if (!running || !ThreadSyncStore.shouldRun(this)) {
            running = false
            stopSelf()
            return START_NOT_STICKY
        }
        acquireWakeLock()
        ensureTask()
        handler.removeCallbacks(pulse)
        handler.post(pulse)
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!ThreadSyncStore.shouldRun(this)) return
        try {
            ContextCompat.startForegroundService(applicationContext, Intent(applicationContext, ThreadSyncService::class.java))
        } catch (_: RuntimeException) {
            // The process is already a foreground service. A swipe that rejects a restart
            // still leaves START_STICKY to bring it back.
        }
    }

    override fun onDestroy() {
        running = false
        lastPulseAtMs = 0L
        reportHold(currentReactContext())
        handler.removeCallbacks(pulse)
        val host = (application as? ReactApplication)?.reactHost
        reactListener?.let { listener -> host?.removeReactInstanceEventListener(listener) }
        reactListener = null
        finishHeadless()
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteToForeground(): Boolean {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.thread_sync_channel),
                NotificationManager.IMPORTANCE_LOW,
            )
            channel.setShowBadge(false)
            channel.description = getString(R.string.thread_sync_channel_description)
            manager.createNotificationChannel(channel)
        }
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIFICATION_ID, notification())
            }
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun notification(): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = launch?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val icon = resources.getIdentifier("notification_icon", "drawable", packageName)
            .takeIf { it != 0 }
            ?: applicationInfo.icon.takeIf { it != 0 }
            ?: android.R.drawable.stat_sys_download_done
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(icon)
            .setContentTitle(getString(R.string.thread_sync_title))
            .setContentText(getString(R.string.thread_sync_body))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (pending != null) builder.setContentIntent(pending)
        return builder.build()
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val power = getSystemService(PowerManager::class.java)
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "t3plus:thread-sync").also {
            it.setReferenceCounted(false)
            it.acquire()
        }
    }

    private fun currentReactContext(): ReactContext? {
        val app = application as? ReactApplication ?: return null
        return app.reactHost?.currentReactContext
    }

    private fun ensureTask() {
        val context = currentReactContext()
        if (context != null) {
            startHeadless(context)
            return
        }
        val host = (application as? ReactApplication)?.reactHost ?: return
        if (reactListener != null) return
        val listener = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
                host.removeReactInstanceEventListener(this)
                if (reactListener === this) reactListener = null
                startHeadless(context)
            }
        }
        reactListener = listener
        host.addReactInstanceEventListener(listener)
        host.start()
    }

    private fun startHeadless(context: ReactContext) {
        if (taskId != null) return
        val config = HeadlessJsTaskConfig(TASK_KEY, Arguments.createMap(), 0L, true)
        UiThreadUtil.runOnUiThread {
            if (!running || taskId != null) return@runOnUiThread
            try {
                taskId = HeadlessJsTaskContext.getInstance(context).startTask(config)
                taskContext = context
            } catch (_: RuntimeException) {
                taskId = null
                taskContext = null
            }
        }
    }

    private fun finishHeadless() {
        val id = taskId
        val context = taskContext
        taskId = null
        taskContext = null
        if (id == null || context == null) return
        UiThreadUtil.runOnUiThread {
            try {
                HeadlessJsTaskContext.getInstance(context).finishTask(id)
            } catch (_: RuntimeException) {
                // The instance may already be gone with the activity.
            }
        }
    }

    companion object {
        const val TASK_KEY = "T3ThreadSync"
        private const val NOTIFICATION_ID = 48121
        private const val CHANNEL_ID = "t3plus_thread_sync"

        @Volatile
        private var running: Boolean = false

        @Volatile
        var lastPulseAtMs: Long = 0L

        fun isHolding(nowMs: Long = System.currentTimeMillis()): Boolean =
            ThreadSyncHold.isHolding(running, lastPulseAtMs, nowMs)

        fun reconcile(context: Context) {
            if (!ThreadSyncStore.shouldRun(context)) {
                if (!running) return
                running = false
                context.stopService(Intent(context, ThreadSyncService::class.java))
                return
            }
            if (running) return
            ContextCompat.startForegroundService(
                context,
                Intent(context, ThreadSyncService::class.java),
            )
        }
    }
}
