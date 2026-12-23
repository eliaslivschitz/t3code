package com.t3tools.t3code.plus.control.sound

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.R
import java.io.IOException
import kotlin.concurrent.thread
import kotlin.math.roundToInt

/**
 * Records the sound studio's microphone to a [SoundTake], also with the screen off or the page gone,
 * until someone stops it from the page or from the notification.
 */
class SoundCaptureService : Service() {
    internal class Request(
        val take: SoundTake,
        val echo: Boolean,
        val noise: Boolean,
        val gain: Boolean,
        val back: Intent,
        /** Called once: null when the microphone is open, or the reason that it is not. */
        val opened: (problem: String?) -> Unit,
    ) {
        /** Setting a reason is what stops the microphone. */
        @Volatile var stop: String? = null
    }

    private var current: Request? = null
    private var lastStart = 0
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStart = startId
        val request = active
        if (intent?.action == ACTION_STOP) {
            request?.stop = "asked"
            if (request == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (request == null || request === current) {
            if (current == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        current = request
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                startForeground(NOTIFICATION, notification(request), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            else startForeground(NOTIFICATION, notification(request))
        } catch (e: RuntimeException) {
            request.take.finish("lost")
            request.opened(e.message ?: e.toString())
            close(request)
            return START_NOT_STICKY
        }
        awake()
        thread(name = "Sound studio microphone") { record(request) }
        return START_NOT_STICKY
    }

    private fun record(request: Request) {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO)
        val clock = Clock(request.take)
        var answered = false
        var failing = 0L
        var heard = 0L
        while (request.stop == null) {
            try {
                listen(request, clock) {
                    if (!answered) request.opened(null)
                    answered = true
                }
            } catch (e: IOException) {
                request.stop = "full"
            } catch (e: RuntimeException) {
                BbLog.w("SoundStudio", "The microphone failed", e)
                if (!answered) {
                    request.opened(e.message ?: e.toString())
                    request.stop = "lost"
                }
            }
            // Android restarts its sound service at times. The recording waits for it and goes on.
            if (request.stop != null) break
            // A microphone can open again and again and still give nothing, so only sound counts as working.
            val now = SystemClock.elapsedRealtime()
            if (failing == 0L || request.take.samples > heard) failing = now
            heard = request.take.samples
            request.take.silence(true)
            if (now - failing > GIVE_UP_MS) request.stop = "lost" else Thread.sleep(300)
        }
        request.take.finish(request.stop ?: "lost")
        mainExecutor.execute { close(request) }
    }

    /** Returns when the recording should end, and also when the microphone stopped answering. */
    @SuppressLint("MissingPermission")
    private fun listen(request: Request, clock: Clock, onOpen: () -> Unit) {
        val format = AudioFormat.Builder()
            .setSampleRate(SoundTake.RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .build()
        val least = AudioRecord.getMinBufferSize(SoundTake.RATE, format.channelMask, format.encoding)
        val recorder = AudioRecord.Builder()
            // The plain microphone path; the phone's own processing is added only when asked for.
            .setAudioSource(
                if (request.echo) MediaRecorder.AudioSource.VOICE_COMMUNICATION
                else MediaRecorder.AudioSource.VOICE_RECOGNITION,
            )
            .setAudioFormat(format)
            .setBufferSizeInBytes(maxOf(least, 4 * SoundTake.RATE * Short.SIZE_BYTES))
            .build()
        val id = recorder.audioSessionId
        val watch = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                val mine = configs.find { it.clientAudioSessionId == id } ?: return
                request.take.silence(mine.isClientSilenced)
            }
        }
        val effects = listOfNotNull(
            if (request.echo && AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(id) else null,
            if (request.noise && NoiseSuppressor.isAvailable()) NoiseSuppressor.create(id) else null,
            if (request.gain && AutomaticGainControl.isAvailable()) AutomaticGainControl.create(id) else null,
        )
        try {
            recorder.registerAudioRecordingCallback(mainExecutor, watch)
            effects.forEach { it.enabled = true }
            recorder.startRecording()
            check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "The microphone is busy" }
            request.take.silence(recorder.activeRecordingConfiguration?.isClientSilenced == true)
            onOpen()
            val sound = ShortArray(SoundTake.RATE / 10)
            while (request.stop == null) {
                val n = recorder.read(sound, 0, sound.size, AudioRecord.READ_BLOCKING)
                if (n <= 0) return
                request.take.write(sound, n)
                clock.heard()
            }
        } finally {
            recorder.unregisterAudioRecordingCallback(watch)
            effects.forEach { it.release() }
            recorder.release()
        }
    }

    /** Notices sound that never arrived, by comparing what was written with the time that passed. */
    private class Clock(private val take: SoundTake) {
        private val began = SystemClock.elapsedRealtime()
        private var lost = 0.0
        private var late = 0L

        fun heard() {
            val now = SystemClock.elapsedRealtime()
            val behind = (now - began) / 1000.0 - take.samples.toDouble() / SoundTake.RATE - lost
            when {
                // The sound clock and the system clock drift apart a little over hours.
                behind < 1 -> {
                    late = 0
                    lost += behind * 5e-4
                }
                late == 0L -> late = now
                now - late > 2000 -> {
                    late = 0
                    lost += behind
                    take.gap(take.samples, behind.roundToInt(), false)
                }
            }
        }
    }

    private fun close(request: Request) {
        if (active === request) active = null
        if (current !== request) return
        current = null
        wakeLock?.release()
        wakeLock = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        // With the number, so that a new recording that is just being started is not stopped too.
        stopSelf(lastStart)
    }

    override fun onDestroy() {
        current?.let {
            it.stop = it.stop ?: "lost"
            close(it)
        }
        super.onDestroy()
    }

    @SuppressLint("WakelockTimeout")
    private fun awake() {
        if (wakeLock != null) return
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "t3plus:sound-studio")
            .apply {
                setReferenceCounted(false)
                acquire()
            }
    }

    private fun notification(request: Request): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.sound_studio_title), NotificationManager.IMPORTANCE_LOW)
                .apply { setShowBadge(false) },
        )
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val icon = resources.getIdentifier("notification_icon", "drawable", packageName)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(if (icon != 0) icon else android.R.drawable.ic_btn_speak_now)
            .setContentTitle(getString(R.string.sound_studio_title))
            .setContentText(getString(R.string.sound_studio_recording))
            .setContentIntent(PendingIntent.getActivity(this, NOTIFICATION, request.back, flags))
            .addAction(
                0,
                getString(R.string.sound_studio_stop),
                PendingIntent.getService(this, NOTIFICATION, Intent(this, javaClass).setAction(ACTION_STOP), flags),
            )
            .setUsesChronometer(true)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    internal companion object {
        private const val NOTIFICATION = 48122
        private const val CHANNEL = "t3plus_sound_studio"
        private const val ACTION_STOP = "com.t3tools.t3code.plus.control.STOP_SOUND_STUDIO"
        private const val GIVE_UP_MS = 60_000L

        /** The one recording that is running. */
        @Volatile private var active: Request? = null

        /** Another recording runs, and nobody asked it to stop. */
        val isBusy get() = active.let { it != null && it.stop == null }

        /** Call with the app on screen: Android opens a microphone in the background only for a service that started there. */
        fun start(context: Context, request: Request) {
            active?.stop = "stopped"
            active = request
            try {
                context.startService(Intent(context, SoundCaptureService::class.java))
            } catch (e: RuntimeException) {
                active = null
                request.take.finish("lost")
                request.opened(e.message ?: e.toString())
            }
        }

        fun stop(take: String) {
            active?.takeIf { it.take.id == take }?.stop = "stopped"
        }

        fun isRunning(take: String?) = take != null && active?.take?.id == take
    }
}
