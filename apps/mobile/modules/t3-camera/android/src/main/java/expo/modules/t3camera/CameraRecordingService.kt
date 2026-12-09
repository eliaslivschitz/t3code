package expo.modules.t3camera

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Holds camera and microphone access while a take runs, even if the app leaves the screen. */
class CameraRecordingService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Camera recording", NotificationManager.IMPORTANCE_LOW),
      )
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.let {
      android.app.PendingIntent.getActivity(this, 0, it, android.app.PendingIntent.FLAG_IMMUTABLE)
    }
    val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.presence_video_online)
      .setContentTitle("Recording")
      .setContentText("T3 Camera is recording a take")
      .setOngoing(true)
      .setContentIntent(launch)
      .build()
    val microphone = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED
    ServiceCompat.startForeground(
      this,
      NOTIFICATION_ID,
      notification,
      foregroundTypes(microphone),
    )
    // A take that ended before Android started the service still has to reach startForeground.
    if (!wanted) stopSelf()
    return START_NOT_STICKY
  }

  companion object {
    private const val CHANNEL_ID = "t3camera-recording"
    private const val NOTIFICATION_ID = 4103

    @Volatile private var wanted = false

    fun start(context: Context) {
      wanted = true
      runCatching {
        ContextCompat.startForegroundService(context, Intent(context, CameraRecordingService::class.java))
      }
    }

    fun stop(context: Context) {
      wanted = false
      // Sent as a start so a service Android has not started yet still calls startForeground first.
      runCatching {
        ContextCompat.startForegroundService(context, Intent(context, CameraRecordingService::class.java))
      }.onFailure {
        // Background apps may not start a foreground service; then a plain stop is all that is left.
        context.stopService(Intent(context, CameraRecordingService::class.java))
      }
    }
  }
}

// Camera and microphone service types exist from Android 11; Android 10 takes no type.
private fun foregroundTypes(microphone: Boolean): Int = when {
  Build.VERSION.SDK_INT < Build.VERSION_CODES.R -> 0
  microphone -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
  else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
}
