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
import android.util.Base64
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

private const val CAPTURE_RATE = 16_000
private const val PLAYBACK_RATE = 24_000
private const val FRAMES_PER_SECOND = 50
private const val PLAYBACK_FRAME_BYTES = PLAYBACK_RATE * 2 / FRAMES_PER_SECOND
private const val MAX_QUEUED_FRAMES = 3 * FRAMES_PER_SECOND

internal class LiveDuplexAudio(
  context: Context,
  private val emitFrame: (String) -> Unit,
  private val emitEnded: (String) -> Unit,
) {
  private val manager = context.getSystemService(AudioManager::class.java)
  private val main = Handler(Looper.getMainLooper())
  private val teardownExecutor = Executors.newSingleThreadExecutor { work ->
    Thread(work, "T3 voice teardown").apply { isDaemon = true }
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
  private var captureThread: Thread? = null
  @Volatile private var running = false
  private var playback: ThreadPoolExecutor? = null
  private val outputLock = Any()
  private var generation = 0L

  @Synchronized fun prepare() {
    if (recorder != null) return
    try {
      lateinit var request: AudioFocusRequest
      request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener({ change ->
          if (change < 0) {
            teardownExecutor.execute {
              val shouldNotify = synchronized(this@LiveDuplexAudio) {
                if (focus === request) {
                  stop()
                  true
                } else false
              }
              if (shouldNotify) main.post { emitEnded("focus-lost") }
            }
          }
        }, main).build()
      check(manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
        "Could not acquire voice audio focus."
      }
      focus = request
      previousMode = manager.mode
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) previousDevice = manager.communicationDevice
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) = refresh()
        override fun onAudioDevicesRemoved(removed: Array<AudioDeviceInfo>) = refresh()
        private fun refresh() = synchronized(this@LiveDuplexAudio) {
          if (deviceCallback === this) updateRoute()
        }
      }
      deviceCallback = devices
      manager.registerAudioDeviceCallback(devices, main)
      updateRoute()
      val input = createRecorder()
      recorder = input
      if (AcousticEchoCanceler.isAvailable()) {
        echo = AcousticEchoCanceler.create(input.audioSessionId)
        echo?.enabled = true
      }
      if (NoiseSuppressor.isAvailable()) {
        noise = NoiseSuppressor.create(input.audioSessionId)
        noise?.enabled = true
      }
      val minimum = AudioTrack.getMinBufferSize(PLAYBACK_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
      check(minimum > 0) { "24 kHz voice playback is unavailable." }
      track = AudioTrack.Builder().setAudioAttributes(attributes)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(PLAYBACK_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setBufferSizeInBytes(maxOf(minimum, 2 * PLAYBACK_FRAME_BYTES)).build()
      check(track?.state == AudioTrack.STATE_INITIALIZED)
    } catch (failure: Exception) {
      stop()
      throw failure
    }
  }

  private fun createRecorder(): AudioRecord {
    for (rate in listOf(CAPTURE_RATE, 48_000, 44_100)) {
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
    if (running) return
    prepare()
    val input = checkNotNull(recorder)
    try {
      input.startRecording()
      check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      checkNotNull(track).play()
      playback = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue(MAX_QUEUED_FRAMES),
        { work -> Thread(work, "T3 voice playback") }, ThreadPoolExecutor.DiscardOldestPolicy())
      running = true
      captureThread = thread(name = "T3 voice capture") {
        try {
          capture(input)
        } catch (failure: Exception) {
          if (running) Log.w("T3LiveDuplexAudio", "Voice capture stopped.", failure)
        } finally {
          if (running) {
            teardownExecutor.execute {
              val shouldNotify = synchronized(this@LiveDuplexAudio) {
                if (recorder === input) {
                  stop()
                  true
                } else false
              }
              if (shouldNotify) main.post { emitEnded("capture-ended") }
            }
          }
        }
      }
    } catch (failure: Exception) {
      stop()
      throw failure
    }
  }

  private fun capture(input: AudioRecord) {
    val raw = ByteBuffer.allocateDirect(input.sampleRate / FRAMES_PER_SECOND * 2).order(ByteOrder.nativeOrder())
    val frame = ByteArray(CAPTURE_RATE * 2 / FRAMES_PER_SECOND)
    var used = 0
    RecordingPcmConverter(input.sampleRate, 1) { bytes ->
      while (running && bytes.hasRemaining()) {
        val count = minOf(frame.size - used, bytes.remaining())
        bytes.get(frame, used, count)
        used += count
        if (used == frame.size) {
          emitFrame(Base64.encodeToString(frame, Base64.NO_WRAP))
          used = 0
        }
      }
      bytes.position(bytes.limit())
    }.use { converter ->
      while (running) {
        raw.clear()
        val count = input.read(raw, raw.capacity(), AudioRecord.READ_BLOCKING)
        if (count <= 0 || !running) break
        raw.limit(count)
        converter.write(raw)
      }
    }
  }

  @Synchronized fun write(encoded: String) {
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
    if (!running) return
    playback?.queue?.clear()
    synchronized(outputLock) {
      generation++
      track?.pause()
      track?.flush()
      track?.play()
    }
  }

  @Suppress("DEPRECATION")
  @Synchronized fun stop() {
    running = false
    runCatching { recorder?.stop() }
    captureThread?.join()
    captureThread = null
    synchronized(outputLock) {
      generation++
      playback?.shutdownNow()
      playback = null
      runCatching { track?.pause() }
      runCatching { track?.flush() }
      track?.release()
      track = null
    }
    echo?.release()
    echo = null
    noise?.release()
    noise = null
    recorder?.release()
    recorder = null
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
