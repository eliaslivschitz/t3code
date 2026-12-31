package expo.modules.t3voicetranscription

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.widget.Toast
import androidx.core.app.NotificationCompat
import com.t3tools.assistant.AssistantActivity
import com.t3tools.assistant.isAssistantWindow

class LiveCallService : Service() {
  class BackgroundControl internal constructor(val label: String, val stop: () -> Unit) {
    /** Null while the draft takes no pictures. */
    var pictures: ThreadPictures? = null
      internal set
  }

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
    val startedAt = System.currentTimeMillis()
    var service: LiveCallService? = null
    var savingLabel: String? = null
    var pausedLabel: String? = null
    val deadline = Runnable { if (active === this) finish(this) }
    var stopping = false
    var stoppedAt = 0L
    var background = false
    val control = BackgroundControl(label) {
      if (active === this && background && !stopping) service?.requestStop(this)
    }

    fun beginStop(): Boolean {
      if (stopping) return false
      stopping = true
      stoppedAt = SystemClock.elapsedRealtime()
      publishControl()
      main.postDelayed(deadline, SAVE_TIMEOUT_MS)
      return true
    }

    fun finishStart(success: Boolean) {
      val callback = started
      started = null
      callback?.invoke(success)
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private val timers by lazy { BackgroundTimers(applicationContext) }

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
      requestStop(call)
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
    if (call.dictation && call.background) timers.start()
    call.finishStart(true)
    publishControl()
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // Android reports every window of the app here. Only closing T3 itself ends the call.
    if (!isAssistantWindow(rootIntent)) active?.let { requestStop(it) }
  }

  private fun requestStop(call: Call) {
    if (call.dictation) {
      if (!call.beginStop()) return
    } else {
      finish(call)
    }
    call.hangUp()
  }

  override fun onDestroy() {
    active?.takeIf { it.service === this }?.let {
      active = null
      publishControl()
      main.removeCallbacks(it.deadline)
      it.finishStart(false)
      if (!it.stopping) it.hangUp()
    }
    release()
    super.onDestroy()
  }

  private fun release() {
    timers.stop()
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
    val action = PendingIntent.getService(this, call.id, stop, flags)
    // CallStyle replaces the supplied hang-up label with the system's own text.
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(call.title)
      .setContentText(call.savingLabel ?: call.pausedLabel ?: call.text)
      .setContentIntent(PendingIntent.getActivity(this, NOTIFICATION, call.back, flags))
      .apply {
        if (call.savingLabel == null) {
          addAction(0, call.label, action)
          setDeleteIntent(action)
          setWhen(call.startedAt)
          setUsesChronometer(call.pausedLabel == null)
        }
        // It says only that a dictation runs, never its words, and Stop has to work on a locked phone.
        if (call.dictation) setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      }
      .setOngoing(true)
      .setSilent(true)
      .setCategory(if (call.dictation) Notification.CATEGORY_SERVICE else Notification.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  companion object {
    private const val CHANNEL = "t3_live_calls"
    // Counts from the last word of the app, so only an app that hangs loses the wake lock.
    private const val SAVE_TIMEOUT_MS = 90_000L
    // An app can stall and still report. A long recording on a slow computer needs far less than this.
    private const val LONGEST_SAVE_MS = 30 * 60_000L
    private const val NOTIFICATION = 48123
    private const val HANG_UP = "expo.modules.t3voicetranscription.HANG_UP"
    private const val CALL_ID = "callId"
    private val main = Handler(Looper.getMainLooper())
    private var nextId = 0
    private var active: Call? = null

    private var controlListener: ((BackgroundControl?) -> Unit)? = null

    fun observeBackgroundControl(listener: ((BackgroundControl?) -> Unit)?) {
      controlListener = listener
      publishControl()
    }

    private fun publishControl() {
      controlListener?.invoke(active?.takeIf {
        it.service != null && it.background && !it.stopping
      }?.control)
    }

    /** A thread's dictation runs, or still saves its words. */
    internal val dictating get() = active?.dictation == true

    internal fun stopDictation() {
      val call = active?.takeIf { it.dictation } ?: return
      if (call.beginStop()) call.hangUp()
    }

    private fun canNotify(context: Context): Boolean {
      val manager = context.getSystemService(NotificationManager::class.java)
      return manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    internal fun setBackground(owner: () -> Unit, background: Boolean) {
      val call = active?.takeIf { it.hangUp === owner } ?: return
      call.background = background
      val service = call.service
      if (background && service != null && !canNotify(service)) {
        service.requestStop(call)
        return
      }
      if (call.dictation) service?.timers?.let { if (background) it.start() else it.stop() }
      publishControl()
    }

    internal fun start(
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
      if (dictation && active != null) {
        started(false)
        return
      }
      if (!canNotify(activity)) {
        Toast.makeText(activity, R.string.t3_voice_needs_notifications, Toast.LENGTH_LONG).show()
        started(false)
        return
      }
      active?.let {
        finish(it)
        if (it.dictation && !it.stopping) it.hangUp()
      }
      // The assistant's own window is not a way back. Its call goes on in the app.
      val launcher = activity.packageManager.getLaunchIntentForPackage(activity.packageName)
        .takeIf { activity is AssistantActivity }
      val back = (launcher ?: Intent.makeMainActivity(activity.componentName))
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

    internal fun offerPictures(hangUp: () -> Unit, pictures: ThreadPictures) {
      val call = active?.takeIf { it.dictation && !it.stopping && it.hangUp === hangUp } ?: return
      call.control.pictures = pictures
      publishControl()
    }

    internal fun saving(hangUp: () -> Unit, label: String) {
      val call = active?.takeIf { it.dictation && it.hangUp === hangUp } ?: return
      if (!call.beginStop() && SystemClock.elapsedRealtime() - call.stoppedAt < LONGEST_SAVE_MS) {
        // The app says again that it still works on it.
        main.removeCallbacks(call.deadline)
        main.postDelayed(call.deadline, SAVE_TIMEOUT_MS)
      }
      if (call.savingLabel != null) return
      call.savingLabel = label
      refresh(call)
    }

    /** `label` says why nothing is recorded now, or null once it records again. */
    internal fun paused(hangUp: () -> Unit, label: String?) {
      val call = active?.takeIf { it.dictation && it.hangUp === hangUp } ?: return
      if (call.savingLabel != null || call.pausedLabel == label) return
      call.pausedLabel = label
      refresh(call)
    }

    private fun refresh(call: Call) {
      val service = call.service ?: return
      try {
        service.getSystemService(NotificationManager::class.java)
          .notify(NOTIFICATION, service.notification(call))
      } catch (_: RuntimeException) {
        // The notification channel can be disabled during capture. Still let the draft finish.
      }
    }

    internal fun stop(hangUp: () -> Unit) {
      if (Looper.myLooper() != Looper.getMainLooper()) {
        main.post { stop(hangUp) }
        return
      }
      active?.takeIf { it.hangUp === hangUp }?.let { finish(it) }
    }

    private fun finish(call: Call) {
      main.removeCallbacks(call.deadline)
      active = null
      publishControl()
      call.service?.let {
        it.release()
        it.stopSelf()
      }
      call.finishStart(false)
    }
  }
}
