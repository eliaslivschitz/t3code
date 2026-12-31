package expo.modules.t3voicetranscription

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

private const val DEFAULT_CAPTURE_RATE = 16_000
private const val PLAYBACK_RATE = 24_000
private const val CAPTURE_MS = 40
private const val SILENT_START_MS = 4_000
private const val PLAYBACK_FRAMES_PER_SECOND = 50
private const val PLAYBACK_FRAME_BYTES = PLAYBACK_RATE * 2 / PLAYBACK_FRAMES_PER_SECOND
private const val MAX_QUEUED_FRAMES = 3 * PLAYBACK_FRAMES_PER_SECOND

internal class LiveDuplexAudio(
  context: Context,
  private val emitFrame: (String, Int) -> Unit,
  private val emitEnded: (String) -> Unit,
  private val emitPaused: (Boolean) -> Unit,
) {
  private val manager = context.getSystemService(AudioManager::class.java)
  private val main = Handler(Looper.getMainLooper())
  private val control = Executors.newSingleThreadExecutor { work ->
    Thread(work, "T3 voice control").apply { isDaemon = true }
  }
  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()
  private var focus: AudioFocusRequest? = null
  private var previousMode: Int? = null
  private var previousDevice: AudioDeviceInfo? = null
  private var selectedDevice: AudioDeviceInfo? = null
  private var speakerSelected = false
  private var deviceCallback: AudioDeviceCallback? = null
  private var recorder: AudioRecord? = null
  private var track: AudioTrack? = null
  private var echo: AcousticEchoCanceler? = null
  private var noise: NoiseSuppressor? = null
  @Volatile private var captureThread: Thread? = null
  private var paused = false
  @Volatile private var captureRate = DEFAULT_CAPTURE_RATE
  private val captureFrameBytes get() = captureRate * 2 * CAPTURE_MS / 1000
  @Volatile private var playback: ThreadPoolExecutor? = null
  val isRunning get() = playback != null
  private val outputLock = Any()
  private var generation = 0L

  /** False while another call holds the audio. */
  @Synchronized fun prepare(sampleRate: Int = DEFAULT_CAPTURE_RATE): Boolean {
    if (focus != null) {
      if (captureRate == sampleRate) return true
      stop()
    }
    captureRate = sampleRate
    try {
      lateinit var request: AudioFocusRequest
      request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener({ change ->
          control.execute { onFocusChanged(request, change) }
        }, main).build()
      if (manager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
      focus = request
      previousMode = manager.mode
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) previousDevice = manager.communicationDevice
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) = refresh()
        override fun onAudioDevicesRemoved(removed: Array<AudioDeviceInfo>) = refresh()
        private fun refresh() = synchronized(this@LiveDuplexAudio) {
          if (deviceCallback === this && !paused) updateRoute()
        }
      }
      deviceCallback = devices
      manager.registerAudioDeviceCallback(devices, main)
      updateRoute()
      openMicrophone()
      val minimum = AudioTrack.getMinBufferSize(PLAYBACK_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
      check(minimum > 0) { "24 kHz voice playback is unavailable." }
      track = AudioTrack.Builder().setAudioAttributes(attributes)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(PLAYBACK_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setBufferSizeInBytes(maxOf(minimum, 2 * PLAYBACK_FRAME_BYTES)).build()
      check(track?.state == AudioTrack.STATE_INITIALIZED)
      return true
    } catch (failure: Exception) {
      stop()
      throw failure
    }
  }

  @Synchronized private fun onFocusChanged(request: AudioFocusRequest, change: Int) {
    if (focus !== request) return
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> end("focus-lost")
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (!paused) {
        paused = true
        flush()
        closeMicrophone()
        if (playback != null) startCapture(null)
        emitPaused(true)
      }
      AudioManager.AUDIOFOCUS_GAIN -> if (paused) {
        try {
          manager.mode = AudioManager.MODE_IN_COMMUNICATION
          updateRoute()
          stopCapture()
          openMicrophone()
          if (playback != null) {
            startCapture(checkNotNull(recorder))
            track?.play()
          }
          paused = false
        } catch (failure: Exception) {
          Log.w("T3LiveDuplexAudio", "Could not resume voice capture.", failure)
          end("capture-ended")
          return
        }
        emitPaused(false)
      }
    }
  }

  private fun end(reason: String) {
    stop()
    emitEnded(reason)
  }

  fun hangUp(onStopped: () -> Unit) {
    val session = playback ?: return
    control.execute {
      synchronized(this@LiveDuplexAudio) {
        if (playback !== session) return@execute
        stop()
        onStopped()
      }
    }
  }

  private fun openMicrophone(input: AudioRecord = createRecorder()) {
    recorder = input
    releaseEffects()
    if (AcousticEchoCanceler.isAvailable()) {
      echo = AcousticEchoCanceler.create(input.audioSessionId)
      echo?.enabled = true
    }
    if (NoiseSuppressor.isAvailable()) {
      noise = NoiseSuppressor.create(input.audioSessionId)
      noise?.enabled = true
    }
  }

  private fun createRecorder(): AudioRecord {
    for (rate in listOf(captureRate, 48_000, 44_100, DEFAULT_CAPTURE_RATE).distinct()) {
      val minimum = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      if (minimum <= 0) continue
      val input = try {
        AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, rate / 10 * 2))
      } catch (_: IllegalArgumentException) {
        continue
      }
      if (input.state == AudioRecord.STATE_INITIALIZED) return input
      input.release()
    }
    error("No supported voice capture sample rate.")
  }

  @Suppress("DEPRECATION")
  private fun updateRoute() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val devices = manager.availableCommunicationDevices
      val speaker = devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
      val external = devices.filter { it.type != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE && it != speaker }
      val current = manager.communicationDevice
      val preferred = external.firstOrNull { it.id == current?.id } ?: external.firstOrNull() ?: speaker
      if (preferred != null && current?.id != preferred.id && manager.setCommunicationDevice(preferred)) {
        selectedDevice = preferred
      }
    } else {
      val external = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type in listOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
          AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
          AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID)
      }
      if (external && speakerSelected) {
        manager.isSpeakerphoneOn = false
        speakerSelected = false
      } else if (!external && !manager.isSpeakerphoneOn) {
        manager.isSpeakerphoneOn = true
        speakerSelected = true
      }
    }
  }

  @Synchronized fun start() {
    if (playback != null) return
    check(prepare(captureRate)) { "Could not acquire voice audio focus." }
    try {
      startCapture(recorder)
      if (!paused) checkNotNull(track).play()
      playback = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue(MAX_QUEUED_FRAMES),
        { work -> Thread(work, "T3 voice playback") }, ThreadPoolExecutor.DiscardOldestPolicy())
    } catch (failure: Exception) {
      stop()
      throw failure
    }
  }

  private fun startCapture(input: AudioRecord?, reopened: Boolean = false) {
    if (input != null) {
      if (!reopened) input.startRecording()
      check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
    }
    captureThread = thread(start = false, name = "T3 voice capture") {
      val worker = Thread.currentThread()
      var retry = false
      try {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        if (input != null) retry = capture(input, !reopened) else sendSilence()
      } catch (failure: Exception) {
        if (captureThread === worker) Log.w("T3LiveDuplexAudio", "Voice capture stopped.", failure)
      } finally {
        if (captureThread === worker) control.execute { captureEnded(worker, retry) }
      }
    }
    captureThread?.start()
  }

  @Synchronized private fun captureEnded(worker: Thread, retry: Boolean) {
    if (captureThread !== worker) return
    val input = recorder
    if (retry && input != null) {
      try {
        val next = openedAgain(input, ::createRecorder)
        if (next !== input) openMicrophone(next)
        startCapture(next, reopened = true)
        return
      } catch (failure: Exception) {
        Log.w("T3LiveDuplexAudio", "Could not resume silent microphone.", failure)
      }
    }
    end("capture-ended")
  }

  // A competing call can silence or stall AudioRecord. Keep the provider clock independent.
  private fun sendSilence() {
    val silence = Base64.encodeToString(ByteArray(captureFrameBytes), Base64.NO_WRAP)
    val interval = TimeUnit.MILLISECONDS.toNanos(CAPTURE_MS.toLong())
    var next = System.nanoTime() + interval
    while (captureThread === Thread.currentThread()) {
      TimeUnit.NANOSECONDS.sleep(next - System.nanoTime())
      if (captureThread !== Thread.currentThread()) return
      emitFrame(silence, captureRate)
      next = maxOf(next + interval, System.nanoTime())
    }
  }

  private fun stopCapture() {
    val worker = captureThread ?: return
    captureThread = null
    if (recorder == null) worker.interrupt() else runCatching { recorder?.stop() }
    worker.join()
  }

  private fun closeMicrophone() {
    stopCapture()
    releaseEffects()
    recorder?.release()
    recorder = null
  }

  private fun releaseEffects() {
    echo?.release()
    echo = null
    noise?.release()
    noise = null
  }

  /** True requests a single new recorder without disturbing playback or the provider session. */
  private fun capture(input: AudioRecord, checkStart: Boolean): Boolean {
    val raw = ByteBuffer.allocateDirect(input.sampleRate * 2 * CAPTURE_MS / 1000).order(ByteOrder.nativeOrder())
    val frame = ByteArray(captureFrameBytes)
    var used = 0
    var checking = checkStart
    var silentMs = 0
    RecordingPcmConverter(input.sampleRate, 1, captureRate) { bytes ->
      while (captureThread === Thread.currentThread() && bytes.hasRemaining()) {
        val count = minOf(frame.size - used, bytes.remaining())
        bytes.get(frame, used, count)
        used += count
        if (used == frame.size) {
          if (checking) {
            checking = frame.all { it == 0.toByte() }
            if (checking) silentMs += CAPTURE_MS
          }
          emitFrame(Base64.encodeToString(frame, Base64.NO_WRAP), captureRate)
          used = 0
        }
      }
      bytes.position(bytes.limit())
    }.use { converter ->
      while (captureThread === Thread.currentThread()) {
        raw.clear()
        val count = input.read(raw, raw.capacity(), AudioRecord.READ_BLOCKING)
        if (count <= 0 || captureThread !== Thread.currentThread()) break
        raw.limit(count)
        converter.write(raw)
        if (checking && silentMs >= SILENT_START_MS) {
          if (!manager.isMicrophoneMute && !manager.isSilencing(input)) return true
          silentMs = 0
        }
      }
    }
    return false
  }

  @Synchronized fun write(encoded: String) {
    if (paused) return
    val executor = playback ?: return
    val output = track ?: return
    val bytes = Base64.decode(encoded, Base64.DEFAULT)
    require(bytes.size % 2 == 0) { "Incomplete PCM16 sample." }
    val epoch = generation
    // Each queued write holds at most 20 ms. Barge-in invalidates an in-flight partial write too.
    val first = maxOf(0, bytes.size - MAX_QUEUED_FRAMES * PLAYBACK_FRAME_BYTES)
    for (start in first until bytes.size step PLAYBACK_FRAME_BYTES) {
      val end = minOf(start + PLAYBACK_FRAME_BYTES, bytes.size)
      executor.execute {
        var offset = start
        while (offset < end) {
          val count = synchronized(outputLock) {
            if (epoch != generation) return@execute
            output.write(bytes, offset, end - offset, AudioTrack.WRITE_NON_BLOCKING)
          }
          if (count < 0) return@execute
          offset += count
          if (offset < end) java.util.concurrent.locks.LockSupport.parkNanos(5_000_000)
        }
      }
    }
  }

  @Synchronized fun flush() {
    if (playback == null) return
    playback?.queue?.clear()
    synchronized(outputLock) {
      generation++
      track?.pause()
      track?.flush()
      if (!paused) track?.play()
    }
  }

  @Suppress("DEPRECATION")
  @Synchronized fun stop() {
    closeMicrophone()
    paused = false
    synchronized(outputLock) {
      generation++
      playback?.shutdownNow()
      playback = null
      runCatching { track?.pause() }
      runCatching { track?.flush() }
      track?.release()
      track = null
    }
    deviceCallback?.let { manager.unregisterAudioDeviceCallback(it) }
    deviceCallback = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && selectedDevice != null) {
      if (manager.communicationDevice?.id == selectedDevice?.id) {
        manager.clearCommunicationDevice()
        if (previousMode == AudioManager.MODE_IN_COMMUNICATION) {
          manager.availableCommunicationDevices.firstOrNull { it.id == previousDevice?.id }?.let {
            manager.setCommunicationDevice(it)
          }
        }
      }
      selectedDevice = null
      previousDevice = null
    } else if (speakerSelected) {
      manager.isSpeakerphoneOn = false
      speakerSelected = false
    }
    previousMode?.let { manager.mode = it }
    previousMode = null
    focus?.let { manager.abandonAudioFocusRequest(it) }
    focus = null
  }
}
