package expo.modules.t3camera

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.AudioRouting
import android.media.AudioTimestamp
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Process
import android.os.SystemClock
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import androidx.annotation.RequiresApi

data class AudioInput(
  val uid: String,
  val kind: String,
  val name: String,
  val device: AudioDeviceInfo?,
)

@RequiresApi(Build.VERSION_CODES.BAKLAVA)
fun audioInputKind(type: Int): String = when (type) {
  AudioDeviceInfo.TYPE_BUILTIN_MIC -> "builtin"
  AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
  AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth"
  AudioDeviceInfo.TYPE_BLE_HEADSET -> "bluetooth-le"
  AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
  else -> "other"
}

@RequiresApi(Build.VERSION_CODES.BAKLAVA)
private fun isBluetooth(type: Int) =
  type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET

@RequiresApi(Build.VERSION_CODES.BAKLAVA)
private fun deviceKey(device: AudioDeviceInfo) =
  "${audioInputKind(device.type)}:${device.address.ifBlank { device.productName }}"

/** Inputs worth offering, including Bluetooth mics that only appear once their link is up. */
@RequiresApi(Build.VERSION_CODES.BAKLAVA)
fun listAudioInputs(manager: AudioManager): List<AudioInput> {
  val byKey = LinkedHashMap<String, AudioInput>()
  byKey["builtin"] = AudioInput("builtin", "builtin", "Phone microphone", null)
  val sources = manager.getDevices(AudioManager.GET_DEVICES_INPUTS)
    .filter { audioInputKind(it.type) in setOf("usb", "bluetooth", "bluetooth-le", "wired") }
  val bluetoothSinks = manager.availableCommunicationDevices.filter { isBluetooth(it.type) }
  for (device in sources + bluetoothSinks) {
    val key = deviceKey(device)
    if (!byKey.containsKey(key)) {
      byKey[key] = AudioInput(key, audioInputKind(device.type), device.productName.toString(), device)
    }
  }
  return byKey.values.toList()
}

/** The input the app should use when the person has not chosen: a receiver beats Bluetooth beats the phone. */
fun defaultAudioInput(inputs: List<AudioInput>): AudioInput =
  inputs.firstOrNull { it.kind == "usb" }
    ?: inputs.firstOrNull { it.kind == "wired" }
    ?: inputs.firstOrNull { it.kind == "bluetooth-le" }
    ?: inputs.firstOrNull { it.kind == "bluetooth" }
    ?: inputs.first()

data class AudioRoute(
  val requested: String,
  val routedKind: String,
  val routedName: String,
  val sampleRate: Int,
  val channels: Int,
  val silenced: Boolean,
)

/**
 * One AudioRecord feeds the level meter whenever the camera is open and, while a take runs,
 * an AAC encoder. The route shown to the person is the one Android reports, never the request.
 */
@RequiresApi(Build.VERSION_CODES.BAKLAVA)
class AudioCapture(
  private val context: Context,
  private val requested: AudioInput,
  bootTimeClock: Boolean,
  private val onRoute: (AudioRoute) -> Unit,
) {
  private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  /** Audio is stamped on the same clock as the camera frames; the engine corrects it on the first frame. */
  @Volatile var bootTimeClock = bootTimeClock
  private var previousMode: Int? = null
  private lateinit var record: AudioRecord
  private val effects = mutableListOf<AudioEffect>()
  private var thread: Thread? = null
  @Volatile private var running = false
  @Volatile var peakDb = -120f
    private set
  @Volatile var route: AudioRoute? = null
    private set
  private var recordingCallback: AudioManager.AudioRecordingCallback? = null
  private var routingListener: AudioRouting.OnRoutingChangedListener? = null
  @Volatile private var released = false

  private var encoder: MediaCodec? = null
  private var writer: TakeWriter? = null
  @Volatile private var stopEncoderRequested = false
  private var encoderDone: CountDownLatch? = null
  private var framesRead = 0L

  val sampleRate get() = record.sampleRate
  val channelCount get() = record.channelCount

  @SuppressLint("MissingPermission")
  fun start() {
    try {
      open()
    } catch (error: Throwable) {
      release()
      throw error
    }
  }

  @SuppressLint("MissingPermission")
  private fun open() {
    val device = requested.device
    val bluetooth = device != null && isBluetooth(device.type)
    var input: AudioDeviceInfo? = device?.takeIf { it.isSource }
    if (bluetooth) input = openBluetoothLink(device!!) ?: input
    // CAMCORDER never routes to Bluetooth and skips USB while a built-in mic exists, so any
    // external input is recorded through MIC with an explicit preferred device.
    val source = if (device != null) MediaRecorder.AudioSource.MIC else MediaRecorder.AudioSource.CAMCORDER
    val mono = bluetooth || input?.channelCounts?.let { counts -> counts.isNotEmpty() && counts.all { it < 2 } } == true
    record = build(source, input, mono)
    record.startRecording()
    if (bluetooth && !routedTo(device!!.type)) {
      // Some HALs only send SCO to the voice-call source.
      record.release()
      record = build(MediaRecorder.AudioSource.VOICE_COMMUNICATION, input, true)
      record.startRecording()
    }
    disableVoiceProcessing(record.audioSessionId)
    routingListener = AudioRouting.OnRoutingChangedListener { publishRoute() }.also {
      record.addOnRoutingChangedListener(it, null)
    }
    recordingCallback = object : AudioManager.AudioRecordingCallback() {
      override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
        publishRoute(configs.firstOrNull { it.clientAudioSessionId == record.audioSessionId })
      }
    }.also { manager.registerAudioRecordingCallback(it, null) }
    publishRoute()
    running = true
    thread = Thread(::loop, "t3camera-audio").apply { start() }
  }

  private fun routedTo(type: Int): Boolean {
    repeat(10) {
      if (record.routedDevice?.type == type) return true
      SystemClock.sleep(100)
    }
    return record.routedDevice?.type == type
  }

  /** Bring up the headset link; Android pairs the microphone with the output it is given. */
  private fun openBluetoothLink(device: AudioDeviceInfo): AudioDeviceInfo? {
    val sink = manager.availableCommunicationDevices.firstOrNull {
      it.isSink && it.type == device.type &&
        if (device.address.isNotBlank()) it.address == device.address else it.productName == device.productName
    } ?: return null
    val ready = CountDownLatch(1)
    val listener = AudioManager.OnCommunicationDeviceChangedListener { if (it?.id == sink.id) ready.countDown() }
    manager.addOnCommunicationDeviceChangedListener(Executor { it.run() }, listener)
    try {
      previousMode = manager.mode
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      if (!manager.setCommunicationDevice(sink)) {
        restoreCommunication()
        return null
      }
      if (manager.communicationDevice?.id == sink.id) ready.countDown()
      if (!ready.await(5, TimeUnit.SECONDS)) {
        restoreCommunication()
        return null
      }
    } finally {
      manager.removeOnCommunicationDeviceChangedListener(listener)
    }
    return manager.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull {
      it.type == device.type && (device.address.isBlank() || it.address == device.address)
    }
  }

  @SuppressLint("MissingPermission")
  private fun build(source: Int, input: AudioDeviceInfo?, mono: Boolean): AudioRecord {
    val channelMask = if (mono) AudioFormat.CHANNEL_IN_MONO else AudioFormat.CHANNEL_IN_STEREO
    val minimum = AudioRecord.getMinBufferSize(48_000, channelMask, AudioFormat.ENCODING_PCM_16BIT)
    check(minimum > 0) { "The microphone does not support 48 kHz" }
    val built = AudioRecord.Builder()
      .setContext(context)
      .setAudioSource(source)
      .setAudioFormat(
        AudioFormat.Builder()
          .setSampleRate(48_000)
          .setChannelMask(channelMask)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .build(),
      )
      // A second of headroom so a slow disk flush never overruns the microphone.
      .setBufferSizeInBytes(max(minimum * 4, 48_000 * 2 * (if (mono) 1 else 2)))
      .build()
    check(built.state == AudioRecord.STATE_INITIALIZED) { "Microphone unavailable" }
    input?.let { built.setPreferredDevice(it) }
    return built
  }

  private fun disableVoiceProcessing(session: Int) {
    if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(session)?.let { effects += it }
    if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(session)?.let { effects += it }
    if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(session)?.let { effects += it }
    for (effect in effects) runCatching { effect.enabled = false }
  }

  private fun publishRoute(config: AudioRecordingConfiguration? = null) {
    if (released) return
    val routed = config?.audioDevice ?: record.routedDevice
    val next = AudioRoute(
      requested = requested.kind,
      routedKind = routed?.let { audioInputKind(it.type) } ?: "unknown",
      routedName = routed?.productName?.toString() ?: "",
      sampleRate = record.sampleRate,
      channels = record.channelCount,
      silenced = config?.isClientSilenced ?: false,
    )
    route = next
    onRoute(next)
  }

  /** Attaches an AAC encoder; samples flow into [target] until [detachEncoder]. */
  fun attachEncoder(target: TakeWriter) {
    val channels = record.channelCount
    val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, record.sampleRate, channels).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, if (channels >= 2) 320_000 else 192_000)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 64 * 1024)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    codec.start()
    synchronized(this) {
      stopEncoderRequested = false
      encoderDone = CountDownLatch(1)
      writer = target
      encoder = codec
    }
  }

  fun detachEncoder() {
    val done = synchronized(this) {
      if (encoder == null) return
      stopEncoderRequested = true
      encoderDone
    }
    done?.await(3, TimeUnit.SECONDS)
  }

  private fun loop() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    val bytesPerFrame = 2 * record.channelCount
    val buffer = ByteArray(record.sampleRate / 50 * bytesPerFrame)
    val timestamp = AudioTimestamp()
    while (running) {
      val read = record.read(buffer, 0, buffer.size)
      if (read <= 0) {
        // A dead route (Bluetooth dropped) returns errors forever; still end a take cleanly.
        val pending = synchronized(this) { encoder?.let { it to writer!! } }
        if (pending != null && stopEncoderRequested) {
          endStream(pending.first)
          finishEncoder(pending.first, pending.second)
        }
        if (read < 0) SystemClock.sleep(20)
        continue
      }
      val frames = read / bytesPerFrame
      val firstFrame = framesRead
      framesRead += frames
      meter(buffer, read)
      val (codec, target) = synchronized(this) { encoder?.let { it to writer!! } } ?: continue
      val boot = bootTimeClock
      val timebase = if (boot) AudioTimestamp.TIMEBASE_BOOTTIME else AudioTimestamp.TIMEBASE_MONOTONIC
      val nowNs = if (boot) SystemClock.elapsedRealtimeNanos() else System.nanoTime()
      val fallbackNs = nowNs - frames * 1_000_000_000L / record.sampleRate
      val measuredNs = if (record.getTimestamp(timestamp, timebase) == AudioRecord.SUCCESS && timestamp.nanoTime > 0) {
        timestamp.nanoTime + (firstFrame - timestamp.framePosition) * 1_000_000_000L / record.sampleRate
      } else {
        fallbackNs
      }
      // A HAL that reports another timebase, or frames lost to an overrun, must not shift the
      // whole track; the read clock is never more than a buffer off.
      val startNs = if (abs(measuredNs - fallbackNs) < 500_000_000L) measuredNs else fallbackNs
      val endOfStream = stopEncoderRequested
      feed(codec, target, buffer, read, startNs / 1_000, bytesPerFrame)
      drain(codec, target)
      if (endOfStream) {
        endStream(codec)
        finishEncoder(codec, target)
      }
    }
  }

  /** Queues every byte, splitting across input buffers and draining when the codec is full. */
  private fun feed(codec: MediaCodec, target: TakeWriter, pcm: ByteArray, length: Int, ptsUs: Long, bytesPerFrame: Int) {
    var offset = 0
    var attempts = 0
    while (offset < length && attempts < 50) {
      val index = codec.dequeueInputBuffer(10_000)
      if (index < 0) {
        attempts++
        drain(codec, target)
        continue
      }
      val input = codec.getInputBuffer(index) ?: return
      input.clear()
      val size = minOf(length - offset, input.remaining() / bytesPerFrame * bytesPerFrame)
      input.put(pcm, offset, size)
      val chunkPtsUs = ptsUs + (offset / bytesPerFrame) * 1_000_000L / record.sampleRate
      codec.queueInputBuffer(index, 0, size, chunkPtsUs, 0)
      offset += size
    }
  }

  private fun endStream(codec: MediaCodec) {
    repeat(50) {
      val index = codec.dequeueInputBuffer(10_000)
      if (index >= 0) {
        codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        return
      }
    }
  }

  private fun drain(codec: MediaCodec, target: TakeWriter, untilEndOfStream: Boolean = false) {
    val info = MediaCodec.BufferInfo()
    val deadline = SystemClock.uptimeMillis() + 2_000
    while (true) {
      val index = codec.dequeueOutputBuffer(info, if (untilEndOfStream) 10_000 else 0)
      when {
        index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> target.setAudioFormat(codec.outputFormat)
        index >= 0 -> {
          codec.getOutputBuffer(index)?.let { target.writeAudio(it, info) }
          codec.releaseOutputBuffer(index, false)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
        }
        !untilEndOfStream || SystemClock.uptimeMillis() > deadline -> return
      }
    }
  }

  private fun finishEncoder(codec: MediaCodec, target: TakeWriter) {
    try {
      drain(codec, target, untilEndOfStream = true)
    } finally {
      codec.stop()
      codec.release()
      synchronized(this) {
        encoder = null
        writer = null
        encoderDone?.countDown()
      }
    }
  }

  private fun meter(pcm: ByteArray, length: Int) {
    var peak = 0
    var index = 0
    while (index + 1 < length) {
      val sample = (pcm[index].toInt() and 0xff) or (pcm[index + 1].toInt() shl 8)
      peak = max(peak, abs(sample.toShort().toInt()))
      index += 2
    }
    val db = if (peak == 0) -120f else (20 * log10(peak / 32768.0)).toFloat()
    // Fast attack, slow release so a glance at the meter shows recent peaks.
    peakDb = if (db > peakDb) db else max(db, peakDb - 1.5f)
  }

  fun stop() {
    detachEncoder()
    running = false
    thread?.join(1_000)
    release()
  }

  /** Safe after a partial start: whatever was taken is given back, the call audio mode first. */
  private fun release() {
    released = true
    recordingCallback?.let { runCatching { manager.unregisterAudioRecordingCallback(it) } }
    recordingCallback = null
    if (::record.isInitialized) {
      routingListener?.let { runCatching { record.removeOnRoutingChangedListener(it) } }
      routingListener = null
    }
    for (effect in effects) runCatching { effect.release() }
    effects.clear()
    if (::record.isInitialized) {
      runCatching { record.stop() }
      record.release()
    }
    restoreCommunication()
  }

  private fun restoreCommunication() {
    val mode = previousMode ?: return
    previousMode = null
    runCatching { manager.clearCommunicationDevice() }
    if (manager.mode == AudioManager.MODE_IN_COMMUNICATION) manager.mode = mode
  }
}
