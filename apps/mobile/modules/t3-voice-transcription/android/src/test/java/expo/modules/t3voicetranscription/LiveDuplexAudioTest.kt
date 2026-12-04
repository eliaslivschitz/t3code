package expo.modules.t3voicetranscription

import android.media.AudioManager
import android.util.Base64
import java.nio.ByteBuffer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAudioRecord

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [31])
class LiveDuplexAudioTest {
  @Test fun assemblesPartialMicrophoneReadsAndRestoresTheCommunicationSession() = runTest {
    val context = RuntimeEnvironment.getApplication()
    val manager = context.getSystemService(AudioManager::class.java)
    val originalMode = manager.mode
    val expected = ByteArray(640) { it.toByte() }
    val frame = CompletableDeferred<String>()
    val audio = LiveDuplexAudio(context) { frame.complete(it) }
    ShadowAudioRecord.setSource(object : ShadowAudioRecord.AudioRecordSource {
      private var offset = 0
      override fun readInDirectBuffer(buffer: ByteBuffer, size: Int, blocking: Boolean): Int {
        val count = minOf(320, size, expected.size - offset)
        buffer.duplicate().put(expected, offset, count)
        offset += count
        return count
      }
    })
    try {
      audio.start()
      assertEquals(AudioManager.MODE_IN_COMMUNICATION, manager.mode)
      assertArrayEquals(expected, Base64.decode(frame.await(), Base64.DEFAULT))
    } finally {
      audio.stop()
      audio.stop()
      ShadowAudioRecord.clearSource()
    }
    assertEquals(originalMode, manager.mode)
    assertNotNull(shadowOf(manager).lastAbandonedAudioFocusRequest)
  }
}
