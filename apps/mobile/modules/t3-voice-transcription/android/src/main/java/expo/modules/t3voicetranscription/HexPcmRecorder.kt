package expo.modules.t3voicetranscription

import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import expo.modules.audio.RecordingInputRoute
import expo.modules.audio.getMapFromDeviceInfo
import expo.modules.audio.recordingInputs
import expo.modules.audio.recordingInputUid
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.sharedobjects.SharedObject
import java.io.File
import java.util.UUID
import kotlin.math.abs
import kotlin.math.log10
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/**
 * Pull-based 16 kHz mono PCM16 microphone capture (~100 ms / 3,200-byte frames) for Hex live
 * streaming. Works on Android 10+ (API 29+) outside the SDK 31 Google-recognition gate.
 */
internal class HexPcmRecorder(
  private val context: Context,
  appContext: AppContext?,
  private val scope: CoroutineScope,
  private val onRelease: (String) -> Unit
) : SharedObject(appContext?.runtime) {
  val id = UUID.randomUUID().toString()
  private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val route = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    RecordingInputRoute(manager)
  } else {
    null
  }

  private var audio: AudioRecord? = null
  private var capacityBytes = 32000
  private var frames: Channel<ByteArray>? = null
  private var attachment: File? = null
  private var copy: File? = null
  @Volatile private var worker: Job? = null
  private var microphoneStopped = CompletableDeferred<Result<Unit>>()
  private var inputSelection: Job? = null
  private var inputCanceled = false
  @Volatile private var stopping = false
  @Volatile private var reopening = false
  private var sourceStopped = false
  private var sourceReleased = false

  @Volatile var bytes = 0L
    private set
  @Volatile var metering = -160.0
    private set
  /** Where the last sound was that is not all zeros. Unlike the level, nobody can miss it. */
  @Volatile private var lastSoundBytes = 0L
  @Volatile private var lastReadAt = 0L
  /** A phone call has the microphone. Nothing is recorded until it gives the microphone back. */
  @Volatile var paused = false
    private set

  val hasStarted get() = worker != null
  val isRecording get() = hasStarted && !microphoneStopped.isCompleted

  @Suppress("TooGenericExceptionCaught")
  fun prepare() {
    check(!isRecording) { "Another voice recording is active." }
    abortInternal()
    attachment = null
    copy = null
    paused = false
    inputCanceled = false
    stopping = false
    reopening = false
    sourceStopped = false
    sourceReleased = false
    bytes = 0L
    lastSoundBytes = 0L
    metering = -160.0
    microphoneStopped = CompletableDeferred()

    val recorder = createSource()
    try {
      check(recorder.state == AudioRecord.STATE_INITIALIZED) {
        "The microphone could not prepare."
      }
      audio = recorder
      // A minute, because a busy app in the background can be slow to take the sound.
      frames = Channel(capacity = 600)
    } catch (error: Throwable) {
      recorder.release()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        route?.close()
      }
      throw error
    }
  }

  private fun createSource(): AudioRecord {
    val minBuffer = AudioRecord.getMinBufferSize(
      16000,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT
    )
    check(minBuffer > 0) { "The microphone format is not supported on this device." }
    capacityBytes = maxOf(32000, minBuffer)
    return AudioRecord.Builder()
      .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
      .setAudioFormat(
        AudioFormat.Builder()
          .setSampleRate(16000)
          .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .build()
      )
      .setBufferSizeInBytes(capacityBytes)
      .build()
  }

  fun prepareVoiceMessage(): String {
    prepare()
    val file = File.createTempFile("voice-", ".m4a", context.cacheDir)
    attachment = file
    return Uri.fromFile(file).toString()
  }

  /** Also writes the sound to `uri`, readable up to its last frame whatever happens to the app. */
  fun keepCopy(uri: String) {
    check(audio != null && worker == null) { "The microphone is not prepared." }
    copy = File(requireNotNull(Uri.parse(uri).path)).also { it.parentFile?.mkdirs() }
  }

  fun start() {
    val recorder = requireNotNull(audio) { "The microphone is not prepared." }
    val channel = requireNotNull(frames) { "The microphone is not prepared." }
    check(worker == null && !sourceReleased) { "The microphone is not prepared." }

    val file = attachment
    val safety = copy?.let(::SafetyCopy)
    worker = scope.launch {
      var result = runCatching {
        recorder.startRecording()
        check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
          "The microphone could not start."
        }
        if (file == null) {
          captureLoop(recorder, channel, null, safety)
        } else {
          VoiceMessageEncoder(file).use { encoder ->
            captureLoop(recorder, channel, encoder, safety)
            encoder.finish()
          }
        }
      }
      safety?.close()
      result = finishSource(result)
      val failure = result.exceptionOrNull()
      if (failure != null && failure !is CancellationException) {
        channel.close(failure)
      } else {
        channel.close()
      }
      microphoneStopped.complete(result)
    }.also { job ->
      job.invokeOnCompletion { error ->
        if (!microphoneStopped.isCompleted) {
          val result =
            finishSource(Result.failure(error ?: CancellationException("Capture stopped.")))
          channel.close(error)
          microphoneStopped.complete(result)
        }
      }
    }
  }

  /**
   * Opens a microphone again that sends only zeros. It stays one recording with one clock, because
   * the time without a microphone is not in it.
   */
  fun reopen() {
    val stuck = synchronized(this) {
      if (stopping || sourceReleased) return
      val recorder = audio ?: return
      if (manager.isSilencing(recorder)) return
      reopening = true
      recorder.takeIf { SystemClock.elapsedRealtime() - lastReadAt > STUCK_READ_MS }
    } ?: return
    // A read that waits for sound that never comes ends only when its microphone stops.
    metering = -160.0
    runCatching { stuck.stop() }
  }

  @Synchronized private fun startAgain(recorder: AudioRecord) {
    if (!stopping && !sourceReleased) runCatching { recorder.startRecording() }
  }

  @Synchronized private fun reopenSource(old: AudioRecord): AudioRecord {
    if (stopping || sourceReleased) return old
    return openedAgain(old, ::createSource).also { audio = it }
  }

  private suspend fun captureLoop(
    first: AudioRecord,
    channel: Channel<ByteArray>,
    encoder: VoiceMessageEncoder?,
    safety: SafetyCopy?
  ) {
    var recorder = first
    val buffer = ByteArray(3200)
    var drained = 0
    var reads = 0
    lastReadAt = SystemClock.elapsedRealtime()
    while (true) {
      currentCoroutineContext().ensureActive()
      if (reads++ % PAUSE_CHECK_READS == 0) paused = manager.isSilencing(recorder)
      if (reopening) {
        reopening = false
        paused = manager.isSilencing(recorder)
        // Sound that came back in the meantime is worth more than a fresh microphone.
        if (!paused && metering == -160.0) recorder = reopenSource(recorder)
      }
      val draining = stopping
      if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
        if (draining) break
        // Neither the new nor the old microphone started. The recording waits for it.
        delay(REOPEN_RETRY_MS)
        paused = manager.isSilencing(recorder)
        if (!paused) startAgain(recorder)
        continue
      }
      val count = recorder.read(
        buffer,
        0,
        buffer.size,
        if (draining) AudioRecord.READ_NON_BLOCKING else AudioRecord.READ_BLOCKING
      )
      // `reopen` stopped it under a read that hung.
      if (count < 0 && recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) continue
      if (count < 0) {
        throw VoiceTranscriptionException(
          "incomplete-audio",
          "The microphone stopped supplying audio (code $count)."
        )
      }
      val evenCount = count and 1.inv()
      if (evenCount == 0) {
        if (draining) break
        continue
      }
      lastReadAt = SystemClock.elapsedRealtime()
      if (draining) {
        drained += evenCount
        if (drained > capacityBytes + buffer.size) break
      }
      if (paused) {
        metering = -160.0
        continue
      }
      encoder?.write(buffer, evenCount)
      safety?.write(buffer, evenCount)
      // A stalled caption must never truncate the voice message or skip a hole in its transcript.
      val sent = channel.trySend(buffer.copyOf(evenCount))
      if (!sent.isSuccess && encoder != null) {
        channel.close()
      } else if (!sent.isSuccess) {
        val behind = VoiceTranscriptionException(
          "audio-overflow",
          "Hex live dictation fell behind microphone capture."
        )
        // The rest of the recording still has a file to go to.
        if (safety?.isWriting != true) throw behind
        channel.close(behind)
      }
      bytes += evenCount
      var peak = 0
      for (i in 0 until evenCount step 2) {
        val sample = ((buffer[i].toInt() and 255) or (buffer[i + 1].toInt() shl 8)).toShort()
        peak = maxOf(peak, abs(sample.toInt()))
      }
      if (peak != 0) lastSoundBytes = bytes
      metering = if (peak == 0) -160.0 else 20 * log10(peak / 32768.0)
    }
  }

  /** Pulls the next 100 ms PCM16 frame, or null once stop() has cleanly drained all audio. */
  suspend fun readFrame(): ByteArray? {
    val channel = frames ?: return null
    val received = channel.receiveCatching()
    if (received.isSuccess) return received.getOrNull()
    val cause = received.exceptionOrNull()
    if (cause == null || cause is CancellationException) return null
    throw cause
  }

  /** Stops the microphone, drains remaining buffered samples into the queue, and closes at EOF. */
  suspend fun stop() {
    // Under the lock, so that nothing opens a microphone or chooses one from here on.
    val selection = synchronized(this) {
      stopping = true
      cancelInputSelection()
      inputSelection
    }
    selection?.join()
    if (worker == null) {
      finishSource(Result.success(Unit))
      frames?.close()
      return
    }
    try {
      withTimeout(2000) { microphoneStopped.await().getOrThrow() }
    } catch (error: TimeoutCancellationException) {
      cancel()
      throw VoiceTranscriptionException("incomplete-audio", "The microphone did not stop.", error)
    }
  }

  /** Cancels capture immediately, discards queued frames, and releases the microphone. */
  suspend fun cancel() {
    val job = worker
    val selection = synchronized(this) { inputSelection }
    abortInternal()
    selection?.join()
    job?.join()
  }

  fun status() = mapOf(
    "canRecord" to (audio != null && !sourceReleased),
    "isRecording" to isRecording,
    "durationMillis" to (bytes / 32L),
    "metering" to metering,
    "lastSoundMillis" to (lastSoundBytes / 32L),
    "paused" to (isRecording && paused)
  )

  fun inputs(): List<android.os.Bundle> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return emptyList()
    val list = recordingInputs(manager)
    return list.map { getMapFromDeviceInfo(it, list) }
  }

  @Suppress("TooGenericExceptionCaught")
  suspend fun setInput(uid: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    val currentRoute = route ?: return
    val job = currentCoroutineContext().job
    synchronized(this) {
      check(!inputCanceled) { "Microphone selection was cancelled." }
      inputSelection = job
    }
    try {
      val list = recordingInputs(manager)
      val selected = list.firstOrNull { recordingInputUid(it, list) == uid }
        ?: error("The preferred microphone is disconnected.")
      currentRoute.select(selected)
      val routed = recordingInputs(manager)
      val source = routed.firstOrNull { it.isSource && recordingInputUid(it, routed) == uid }
        ?: error("The preferred microphone is disconnected.")
      synchronized(this) {
        check(!inputCanceled) { "Microphone selection was cancelled." }
        check(audio?.setPreferredDevice(source) == true) { "Could not select the microphone." }
      }
    } catch (error: Throwable) {
      // A microphone that is opened again would go back to the one that is gone.
      synchronized(this) { if (!stopping) audio?.setPreferredDevice(null) }
      currentRoute.close()
      throw error
    } finally {
      synchronized(this) { if (inputSelection === job) inputSelection = null }
    }
  }

  @Synchronized fun cancelInputSelection() {
    inputCanceled = true
    inputSelection?.cancel()
  }

  private fun abortInternal() {
    synchronized(this) { stopping = true }
    cancelInputSelection()
    worker?.cancel()
    runCatching { stopSource() }
    frames?.cancel(CancellationException("Capture was cancelled."))
    val result = finishSource(Result.failure(CancellationException("Capture was cancelled.")))
    microphoneStopped.complete(result)
    worker = null
    frames = null
  }

  @Synchronized private fun stopSource() {
    if (sourceStopped) return
    sourceStopped = true
    val recorder = audio ?: return
    if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
      recorder.stop()
    }
  }

  @Synchronized private fun finishSource(result: Result<Unit>): Result<Unit> {
    if (sourceReleased) return result
    sourceReleased = true
    val recorder = audio
    audio = null
    var outcome = runCatching { stopSource() }.fold(
      onSuccess = { result },
      onFailure = { err -> result.exceptionOrNull()?.also { it.addSuppressed(err) }?.let { result } ?: Result.failure(err) }
    )
    if (recorder != null) {
      outcome = runCatching { recorder.release() }.fold(
        onSuccess = { outcome },
        onFailure = { err -> outcome.exceptionOrNull()?.also { it.addSuppressed(err) }?.let { outcome } ?: Result.failure(err) }
      )
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      runCatching { route?.close() }
    }
    return outcome
  }

  override fun sharedObjectDidRelease() {
    super.sharedObjectDidRelease()
    abortInternal()
    onRelease(id)
  }

  private companion object {
    /** Twice a second. */
    const val PAUSE_CHECK_READS = 5
    const val REOPEN_RETRY_MS = 500L
    /** Sound comes every 100 ms. */
    const val STUCK_READ_MS = 1_000L
  }
}

internal fun AudioManager.isSilencing(recorder: AudioRecord) =
  mode == AudioManager.MODE_IN_CALL || (
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
      recorder.activeRecordingConfiguration?.isClientSilenced == true
    )

/** Another microphone in place of `old`, or `old` itself when no other one starts. */
@Suppress("TooGenericExceptionCaught")
internal fun openedAgain(old: AudioRecord, create: () -> AudioRecord): AudioRecord {
  var next: AudioRecord? = null
  return try {
    // Android shares one input among recorders, so a dead one has to stop before the next starts.
    old.stop()
    next = create()
    next.preferredDevice = old.preferredDevice
    next.startRecording()
    check(next.recordingState == AudioRecord.RECORDSTATE_RECORDING)
    old.release()
    next
  } catch (_: RuntimeException) {
    next?.release()
    runCatching { old.startRecording() }
    old
  }
}

/** The recording goes on without its copy when the copy fails, as on a full disk. */
private class SafetyCopy(file: File) : AutoCloseable {
  private var encoder = runCatching { VoiceMessageEncoder(file, readableAtOnce = true) }.getOrNull()
  val isWriting get() = encoder != null

  fun write(pcm: ByteArray, count: Int) {
    runCatching { encoder?.write(pcm, count) }.onFailure { release() }
  }

  override fun close() {
    runCatching { encoder?.finish() }
    release()
  }

  private fun release() {
    runCatching { encoder?.close() }
    encoder = null
  }
}
