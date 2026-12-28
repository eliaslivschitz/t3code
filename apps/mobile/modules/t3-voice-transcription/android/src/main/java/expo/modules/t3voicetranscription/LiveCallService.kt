package expo.modules.t3voicetranscription

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat

class LiveCallService : Service() {
  private class Call(
    val id: Int,
    val back: Intent,
    val title: String,
    val text: String,
    val label: String,
    val dictation: Boolean,
    val hangUp: () -> Unit,
    var started: ((Boolean) -> Unit)?,
  ) {
    var service: LiveCallService? = null

    fun finishStart(success: Boolean) {
      val callback = started
      started = null
      callback?.invoke(success)
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  @SuppressLint("WakelockTimeout")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val call = active
    if (call == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (intent?.getIntExtra(CALL_ID, 0) != call.id) return START_NOT_STICKY
    if (intent.action == HANG_UP) {
      finish(call)
      call.hangUp()
      return START_NOT_STICKY
    }
    if (call.service === this) return START_NOT_STICKY
    call.service = this
    try {
      val notification = notification(call)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIFICATION, notification)
      }
      wakeLock = getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "t3code:live-call")
        .apply { acquire() }
    } catch (_: RuntimeException) {
      finish(call)
      return START_NOT_STICKY
    }
    call.finishStart(true)
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    active?.let {
      finish(it)
      it.hangUp()
    }
  }

  override fun onDestroy() {
    active?.takeIf { it.service === this }?.let {
      active = null
      it.finishStart(false)
      if (it.dictation) it.hangUp()
    }
    release()
    super.onDestroy()
  }

  private fun release() {
    wakeLock?.release()
    wakeLock = null
    stopForeground(STOP_FOREGROUND_REMOVE)
  }

  private fun notification(call: Call): Notification {
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL, "Live calls", NotificationManager.IMPORTANCE_LOW)
        .apply { setShowBadge(false) },
    )
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val stop = Intent(this, LiveCallService::class.java).setAction(HANG_UP).putExtra(CALL_ID, call.id)
    // CallStyle replaces the supplied hang-up label with the system's own text.
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(call.title)
      .setContentText(call.text)
      .setContentIntent(PendingIntent.getActivity(this, NOTIFICATION, call.back, flags))
      .addAction(0, call.label, PendingIntent.getService(this, call.id, stop, flags))
      .setUsesChronometer(true)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(if (call.dictation) Notification.CATEGORY_SERVICE else Notification.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  internal companion object {
    private const val CHANNEL = "t3_live_calls"
    private const val NOTIFICATION = 48123
    private const val HANG_UP = "expo.modules.t3voicetranscription.HANG_UP"
    private const val CALL_ID = "callId"
    private val main = Handler(Looper.getMainLooper())
    private var nextId = 0
    private var active: Call? = null

    fun start(
      activity: Activity,
      title: String,
      text: String,
      label: String,
      hangUp: () -> Unit,
      dictation: Boolean = false,
      started: (Boolean) -> Unit,
    ) {
      if (activity.isFinishing || activity.isDestroyed ||
          activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        started(false)
        return
      }
      if (dictation) {
        val manager = activity.getSystemService(NotificationManager::class.java)
        if (active != null || !manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
          started(false)
          return
        }
      }
      active?.let {
        finish(it)
        if (it.dictation) it.hangUp()
      }
      val back = Intent.makeMainActivity(activity.componentName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val call = Call(++nextId, back, title, text, label, dictation, hangUp, started)
      active = call
      try {
        // The activity is visible. A regular start lets us report a failed promotion without a foreground deadline.
        val intent = Intent(activity, LiveCallService::class.java).putExtra(CALL_ID, call.id)
        if (activity.startService(intent) == null) finish(call)
      } catch (_: RuntimeException) {
        finish(call)
      }
    }

    fun stop(hangUp: () -> Unit) {
      if (Looper.myLooper() != Looper.getMainLooper()) {
        main.post { stop(hangUp) }
        return
      }
      active?.takeIf { it.hangUp === hangUp }?.let { finish(it) }
    }

    private fun finish(call: Call) {
      active = null
      call.service?.let {
        it.release()
        it.stopSelf()
      }
      call.finishStart(false)
    }
  }
}
