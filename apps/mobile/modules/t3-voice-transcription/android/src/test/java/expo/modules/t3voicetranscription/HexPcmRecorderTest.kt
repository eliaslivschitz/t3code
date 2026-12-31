package expo.modules.t3voicetranscription

import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.AudioDeviceInfoBuilder
import org.robolectric.shadows.ShadowAudioRecord
import org.robolectric.shadows.ShadowSystemClock
import org.robolectric.util.ReflectionHelpers

/** Robolectric has no audio service that knows who records. */
@Implements(className = "android.media.AudioRecordingMonitorImpl", isInAndroidSdk = false)
class NoRecordingConfiguration {
  @Implementation fun getActiveRecordingConfiguration(): AudioRecordingConfiguration? = null
}

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [31], shadows = [NoRecordingConfiguration::class])
class HexPcmRecorderTest {
  private val manager = RuntimeEnvironment.getApplication().getSystemService(AudioManager::class.java)
  /** Every microphone that sound was read from, in order. */
  private val microphones = CopyOnWriteArrayList<AudioRecord>()
  @Volatile private var reads = 0

  @After fun clear() {
    ShadowAudioRecord.clearSource()
    manager.mode = AudioManager.MODE_NORMAL
  }

  /** `read` fills the buffer of the given microphone, counted from 0, and returns its bytes. */
  private fun record(read: (Int, AudioRecord, ByteArray) -> Int): HexPcmRecorder {
    ShadowAudioRecord.setSourceProvider { microphone ->
      object : ShadowAudioRecord.AudioRecordSource {
        override fun readInByteArray(data: ByteArray, offset: Int, size: Int, blocking: Boolean): Int {
          microphones.addIfAbsent(microphone)
          reads++
          Thread.sleep(1)
          return read(microphones.indexOf(microphone), microphone, data)
        }
      }
    }
    return HexPcmRecorder(
      RuntimeEnvironment.getApplication(), null, CoroutineScope(Dispatchers.IO)) {}.apply {
      prepare()
      start()
    }
  }

  private fun waitUntil(what: String, met: () -> Boolean) {
    val end = System.nanoTime() + 5_000_000_000
    while (!met()) {
      assertTrue(what, System.nanoTime() < end)
      Thread.sleep(2)
    }
  }

  private fun waitForReads(more: Int) {
    val target = reads + more
    waitUntil("the recording goes on") { reads >= target }
  }

  @Test fun aSilentMicrophoneIsOpenedAgainInTheSameRecording() = runBlocking {
    val recorder = record { index, _, data -> data.fill(if (index == 0) 0 else 1); data.size }
    waitForReads(5)
    assertEquals(0L, recorder.status()["lastSoundMillis"])
    val before = recorder.bytes
    recorder.reopen()
    waitUntil("the new microphone is heard") { recorder.status()["lastSoundMillis"] as Long > 0 }
    assertEquals(2, microphones.size)
    assertTrue(recorder.bytes > before)
    recorder.stop()
  }

  @Test fun tryAgainFreesARecorderThatGetsNoMoreSound() = runBlocking {
    val recorder = record { index, microphone, data ->
      data.fill(1)
      if (index == 0 && reads > 3) {
        while (microphone.recordingState == AudioRecord.RECORDSTATE_RECORDING) Thread.sleep(1)
        AudioRecord.ERROR
      } else data.size
    }
    waitUntil("the first sound") { reads == 4 }
    val before = recorder.bytes
    ShadowSystemClock.advanceBy(Duration.ofSeconds(2))
    recorder.reopen()
    waitUntil("the recording grows again") { recorder.bytes > before }
    assertEquals(2, microphones.size)
    assertTrue(recorder.isRecording)
    recorder.stop()
  }

  @Test fun aPhoneCallKeepsTheMicrophoneAsItIs() = runBlocking {
    val recorder = record { index, _, data ->
      // The call begins between asking for a new microphone and opening it.
      if (index == 0 && reads == 7) manager.mode = AudioManager.MODE_IN_CALL
      data.fill(0)
      if (reads == 7) Thread.sleep(200)
      data.size
    }
    waitUntil("the call") { reads == 7 }
    recorder.reopen()
    waitForReads(8)
    recorder.reopen()
    waitForReads(8)
    assertEquals(1, microphones.size)
    recorder.stop()
  }

  @Test fun nothingOpensOrChoosesAMicrophoneAfterStop() = runBlocking {
    var waiting = false
    val recorder = record { _, microphone, data ->
      if (reads == 5) {
        microphone.stop()
        waiting = true
        0
      } else data.size
    }
    waitUntil("it waits to start again") { waiting }
    Thread.sleep(100)
    recorder.stop()
    assertEquals(5, reads)

    val refused = runCatching { recorder.setInput("any") }.exceptionOrNull()
    assertEquals("Microphone selection was cancelled.", refused?.message)
    assertEquals(AudioManager.MODE_NORMAL, manager.mode)
    recorder.reopen()
    assertEquals(1, microphones.size)
  }

  @Test fun aHeadsetThatIsGoneIsNotOpenedAgain() = runBlocking {
    val recorder = record { _, _, data -> data.size }
    waitForReads(1)
    val microphone = microphones.single()
    val headset =
      AudioDeviceInfoBuilder.newBuilder().setType(AudioDeviceInfo.TYPE_BLUETOOTH_SCO).build()
    // Only a source can be a microphone, and the builder makes neither a source nor a sink.
    val port = ReflectionHelpers.getField<Any>(headset, "mPort")
    ReflectionHelpers.setField(port, "mRole", 1)
    assertTrue(microphone.setPreferredDevice(headset))
    assertTrue(runCatching { recorder.setInput("gone") }.isFailure)
    assertNull(microphone.preferredDevice)
    recorder.stop()
  }

  private fun microphone() = AudioRecord(
    MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO,
    AudioFormat.ENCODING_PCM_16BIT, 32000)

  @Test fun reopeningEndsWithOneMicrophoneThatRecords() {
    val old = microphone().apply { startRecording() }
    var stateWhenOpening = 0
    val next = openedAgain(old) {
      stateWhenOpening = old.recordingState
      microphone()
    }
    assertNotSame(old, next)
    assertEquals(AudioRecord.RECORDSTATE_STOPPED, stateWhenOpening)
    assertEquals(AudioRecord.RECORDSTATE_RECORDING, next.recordingState)
    assertEquals(AudioRecord.STATE_UNINITIALIZED, old.state)
    next.release()
  }

  @Test fun theRecordingGoesOnWhenNoOtherMicrophoneOpens() {
    val old = microphone().apply { startRecording() }
    assertSame(old, openedAgain(old) { throw UnsupportedOperationException("busy") })
    assertEquals(AudioRecord.RECORDSTATE_RECORDING, old.recordingState)

    val released = microphone().apply { release() }
    assertSame(old, openedAgain(old) { released })
    assertEquals(AudioRecord.RECORDSTATE_RECORDING, old.recordingState)
    old.release()
  }
}
