package expo.modules.t3voicetranscription

import android.Manifest
import android.app.Activity
import android.os.Looper
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.util.Base64
import java.nio.ByteBuffer
import java.time.Duration
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.AudioDeviceInfoBuilder
import org.robolectric.shadows.ShadowAudioRecord
import org.robolectric.shadows.ShadowAudioTrack
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowSystemClock

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [31])
class LiveDuplexAudioTest {
  @Test @Config(sdk = [35])
  fun dismissingDictationRequestsOneStopAndKeepsTheServiceUntilSaved() {
    val app = RuntimeEnvironment.getApplication()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    val controller = Robolectric.buildService(LiveCallService::class.java).create()
    val service = controller.get()
    val state = shadowOf(service)
    var stops = 0
    val stop: () -> Unit = { stops++ }
    fun start() {
      LiveCallService.start(activity.get(), "Dictation", "", "Stop", stop, dictation = true) {
        assertTrue(it)
      }
      service.onStartCommand(shadowOf(app).nextStartedService, 0, 1)
    }
    try {
      start()
      val recording = state.lastForegroundNotification
      assertEquals(android.app.Notification.VISIBILITY_PUBLIC, recording.visibility)
      LiveCallService.paused(stop, "Paused")
      val manager = shadowOf(app.getSystemService(android.app.NotificationManager::class.java))
      fun text() = manager.allNotifications.single().extras.getCharSequence("android.text").toString()
      assertEquals("Paused", text())
      ShadowSystemClock.advanceBy(Duration.ofSeconds(30))
      LiveCallService.paused(stop, null)
      assertEquals(recording.`when`, manager.allNotifications.single().`when`)
      assertEquals("", text())
      val lock = ShadowPowerManager.getLatestWakeLock()
      val dismiss = shadowOf(recording.deleteIntent).savedIntent
      val button = shadowOf(recording.actions.single().actionIntent).savedIntent
      service.onStartCommand(dismiss, 0, 2)
      service.onStartCommand(button, 0, 3)
      assertEquals(1, stops)
      assertFalse(state.isStoppedBySelf)
      LiveCallService.saving(stop, "Saving")
      assertFalse(state.isStoppedBySelf)
      assertTrue(lock.isHeld)
      LiveCallService.stop(stop)
      assertFalse(lock.isHeld)
      assertTrue(state.isStoppedBySelf)
      start()
      service.onStartCommand(dismiss, 0, 4)
      assertEquals(1, stops)
      service.onStartCommand(shadowOf(state.lastForegroundNotification.actions.single().actionIntent).savedIntent, 0, 5)
      assertEquals(2, stops)
      val nextLock = ShadowPowerManager.getLatestWakeLock()
      assertTrue(nextLock.isHeld)
      shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(91))
      assertFalse(nextLock.isHeld)
    } finally {
      LiveCallService.stop(stop)
      controller.destroy()
      activity.pause().stop().destroy()
    }
  }

  @Test @Config(sdk = [35])
  fun onlyTheCurrentBackgroundRecordingOffersStopAndSavingHidesIt() {
    val app = RuntimeEnvironment.getApplication()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    val controller = Robolectric.buildService(LiveCallService::class.java).create()
    val service = controller.get()
    var control: LiveCallService.BackgroundControl? = null
    var stops = 0
    val stop: () -> Unit = { stops++ }
    LiveCallService.observeBackgroundControl { control = it }
    try {
      fun start() {
        LiveCallService.start(activity.get(), "Dictation", "", "Stop", stop, dictation = true) {
          assertTrue(it)
        }
        service.onStartCommand(shadowOf(app).nextStartedService, 0, 1)
      }
      start()
      assertNull(control)
      LiveCallService.setBackground(stop, true)
      val first = requireNotNull(control)
      assertEquals("Stop", first.label)
      LiveCallService.setBackground(stop, false)
      assertNull(control)
      first.stop()
      assertEquals(0, stops)
      LiveCallService.setBackground(stop, true)
      LiveCallService.saving(stop, "Saving")
      assertNull(control)
      LiveCallService.stop(stop)
      start()
      LiveCallService.setBackground(stop, true)
      first.stop()
      assertEquals(0, stops)
      val current = requireNotNull(control)
      current.stop()
      current.stop()
      assertNull(control)
      assertEquals(1, stops)
      assertTrue(ShadowPowerManager.getLatestWakeLock().isHeld)
      LiveCallService.stop(stop)
      assertFalse(ShadowPowerManager.getLatestWakeLock().isHeld)
    } finally {
      LiveCallService.observeBackgroundControl(null)
      LiveCallService.stop(stop)
      controller.destroy()
      activity.pause().stop().destroy()
    }
  }

  @Test @Config(sdk = [35])
  fun liveCallCannotContinueWhenNotificationsAreBlockedAtMinimize() {
    val app = RuntimeEnvironment.getApplication()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    val controller = Robolectric.buildService(LiveCallService::class.java).create()
    var stops = 0
    val hangUp: () -> Unit = { stops++ }
    val manager = app.getSystemService(android.app.NotificationManager::class.java)
    try {
      LiveCallService.start(activity.get(), "Call", "Assistant", "Hang up", hangUp) { assertTrue(it) }
      controller.get().onStartCommand(shadowOf(app).nextStartedService, 0, 1)
      val notification = shadowOf(controller.get()).lastForegroundNotification
      assertNotNull(notification.deleteIntent)
      assertEquals("Hang up", notification.actions.single().title)
      shadowOf(manager).setNotificationsEnabled(false)
      LiveCallService.setBackground(hangUp, true)
      assertEquals(1, stops)
      assertFalse(ShadowPowerManager.getLatestWakeLock().isHeld)
    } finally {
      shadowOf(manager).setNotificationsEnabled(true)
      LiveCallService.stop(hangUp)
      controller.destroy()
      activity.pause().stop().destroy()
    }
  }

  @Test fun assemblesPartialMicrophoneReadsAndRestoresTheCommunicationSession() = runTest {
    val context = RuntimeEnvironment.getApplication()
    val manager = context.getSystemService(AudioManager::class.java)
    val originalMode = manager.mode
    val expected = ByteArray(1920) { it.toByte() }
    val frame = CompletableDeferred<Pair<String, Int>>()
    val ended = CompletableDeferred<String>()
    val audio = LiveDuplexAudio(context, { pcm, rate -> frame.complete(pcm to rate) }, { ended.complete(it) }, {})
    val source = object : ShadowAudioRecord.AudioRecordSource {
      private var offset = 0
      override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean): Int {
        val count = minOf(320, size, expected.size - offset)
        buffer.duplicate().put(expected, offset, count)
        offset += count
        return count
      }
    }
    ShadowAudioRecord.setSourceProvider { source }
    try {
      audio.prepare(24_000)
      assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
      audio.start()
      val (pcm, rate) = frame.await()
      assertEquals(24_000, rate)
      assertArrayEquals(expected, Base64.decode(pcm, Base64.DEFAULT))
      assertEquals("capture-ended", ended.await())
    } finally {
      audio.stop()
      audio.stop()
      ShadowAudioRecord.clearSource()
    }
    assertEquals(originalMode, manager.mode)
    assertNotNull(shadowOf(manager).lastAbandonedAudioFocusRequest)
  }

  @Test @Config(shadows = [NoRecordingConfiguration::class])
  fun reopensAnInitiallySilentMicrophoneOnceWithoutRestartingTheCall() = runTest {
    val ended = CompletableDeferred<String>()
    var lastFrame: Pair<String, Int>? = null
    val audio = LiveDuplexAudio(RuntimeEnvironment.getApplication(),
      { pcm, rate -> lastFrame = pcm to rate }, { ended.complete(it) }, {})
    val speech = ByteArray(1920) { it.toByte() }
    val reads = mutableMapOf<AudioRecord, Int>()
    ShadowAudioRecord.setSourceProvider { input ->
      object : ShadowAudioRecord.AudioRecordSource {
        override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean): Int {
          val count = (reads[input] ?: 0) + 1
          reads[input] = count
          // Four seconds of digital zero on both handles. Only the second eventually delivers sound.
          if (reads.size > 2) return 0
          if (count <= 100) return size
          if (reads.size != 2 || count != 101) return 0
          buffer.duplicate().put(speech)
          return speech.size
        }
      }
    }
    try {
      audio.prepare(24_000)
      audio.start()
      assertEquals("capture-ended", ended.await())
      assertEquals(2, reads.size)
      val (pcm, rate) = checkNotNull(lastFrame)
      assertEquals(24_000, rate)
      assertArrayEquals(speech, Base64.decode(pcm, Base64.DEFAULT))
    } finally {
      audio.stop()
      ShadowAudioRecord.clearSource()
    }
  }

  @Test @Config(shadows = [NoRecordingConfiguration::class])
  fun keepsTheMicrophoneDuringSystemMuteOrSilenceAfterSound() = runTest {
    val context = RuntimeEnvironment.getApplication()
    val manager = context.getSystemService(AudioManager::class.java)
    suspend fun checkCapture(muted: Boolean) {
      val ended = CompletableDeferred<String>()
      val audio = LiveDuplexAudio(context, { _, _ -> }, { ended.complete(it) }, {})
      val inputs = mutableSetOf<AudioRecord>()
      var reads = 0
      ShadowAudioRecord.setSourceProvider { input ->
        inputs.add(input)
        object : ShadowAudioRecord.AudioRecordSource {
          override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean): Int {
            if (++reads > 110) return 0
            buffer.put(0, if (!muted && reads == 1) 1 else 0)
            return size
          }
        }
      }
      try {
        audio.prepare()
        manager.isMicrophoneMute = muted
        audio.start()
        assertEquals("capture-ended", ended.await())
        assertEquals(111, reads)
        assertEquals(1, inputs.size)
      } finally {
        manager.isMicrophoneMute = false
        audio.stop()
        ShadowAudioRecord.clearSource()
      }
    }
    checkCapture(muted = true)
    checkCapture(muted = false)
  }

  @Test fun recordsAtTheRateOfTheNewestCallAndKeepsItWhenRestarted() = runTest {
    val frames = Channel<Pair<String, Int>>(Channel.CONFLATED)
    val audio = LiveDuplexAudio(RuntimeEnvironment.getApplication(),
      { pcm, rate -> frames.trySend(pcm to rate) }, {}, {})
    suspend fun assertFrame(rate: Int) {
      val (pcm, sampleRate) = frames.receive()
      assertEquals(rate, sampleRate)
      assertEquals(rate * 2 * 40 / 1000, Base64.decode(pcm, Base64.DEFAULT).size)
    }
    ShadowAudioRecord.setSourceProvider {
      object : ShadowAudioRecord.AudioRecordSource {
        override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean) = size
      }
    }
    try {
      audio.prepare(24_000)
      audio.prepare(16_000)
      audio.start()
      assertFrame(16_000)
      audio.stop()
      frames.tryReceive()
      audio.prepare(24_000)
      audio.stop()
      audio.start()
      assertFrame(24_000)
    } finally {
      audio.stop()
      ShadowAudioRecord.clearSource()
    }
  }

  @Test fun transientLossSilencesCaptureAndDropsPlaybackUntilFocusReturns() = runTest {
    val context = RuntimeEnvironment.getApplication()
    val manager = context.getSystemService(AudioManager::class.java)
    val speaker = AudioDeviceInfoBuilder.newBuilder().setType(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER).build()
    shadowOf(manager).setAvailableCommunicationDevices(listOf(speaker))
    val frames = Channel<String>(Channel.CONFLATED)
    val events = Channel<String>(Channel.UNLIMITED)
    val writes = Channel<Pair<AudioTrack, ByteArray>>(Channel.UNLIMITED)
    val listener = ShadowAudioTrack.OnAudioDataWrittenListener { track, data, _ ->
      writes.trySend(track to data)
    }
    val audio = LiveDuplexAudio(context, { pcm, _ -> frames.trySend(pcm) }, { events.trySend(it) },
      { events.trySend(if (it) "paused" else "resumed") })
    val mic = ByteArray(1280) { 7 }
    val speech = ByteArray(960) { 1 }
    fun write(bytes: ByteArray) = audio.write(Base64.encodeToString(bytes, Base64.NO_WRAP))
    val source = object : ShadowAudioRecord.AudioRecordSource {
      override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean): Int {
        buffer.duplicate().put(mic)
        return mic.size
      }
    }
    ShadowAudioRecord.setSourceProvider { source }
    ShadowAudioTrack.addAudioDataListener(listener)
    try {
      audio.prepare()
      write(speech)
      audio.flush()
      audio.start()
      val focus = shadowOf(manager).lastAudioFocusRequest.listener
      focus.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
      focus.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertArrayEquals(mic, Base64.decode(frames.receive(), Base64.DEFAULT))
      write(speech)
      val (track, data) = writes.receive()
      assertArrayEquals(speech, data)

      focus.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
      assertEquals("paused", events.receive())
      frames.tryReceive()
      assertArrayEquals(ByteArray(1280), Base64.decode(frames.receive(), Base64.DEFAULT))
      audio.flush()
      write(speech)
      assertEquals(AudioTrack.PLAYSTATE_PAUSED, track.playState)
      manager.clearCommunicationDevice()
      manager.mode = AudioManager.MODE_NORMAL
      focus.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertEquals("resumed", events.receive())
      assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
      assertEquals(speaker, manager.communicationDevice)
      assertEquals(AudioTrack.PLAYSTATE_PLAYING, track.playState)
      frames.tryReceive()
      assertArrayEquals(mic, Base64.decode(frames.receive(), Base64.DEFAULT))
      val next = ByteArray(960) { 2 }
      write(next)
      assertArrayEquals(next, writes.receive().second)

      focus.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
      assertEquals("focus-lost", events.receive())
      write(speech)
      audio.flush()
      assertTrue(writes.tryReceive().isFailure)
    } finally {
      audio.stop()
      ShadowAudioTrack.removeAudioDataListener(listener)
      ShadowAudioRecord.clearSource()
    }
  }
}
