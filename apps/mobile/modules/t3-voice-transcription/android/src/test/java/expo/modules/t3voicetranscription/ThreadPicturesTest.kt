package expo.modules.t3voicetranscription

import android.graphics.Bitmap
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34])
class ThreadPicturesTest {
  @get:Rule val folder = TemporaryFolder()

  @Test
  fun aFingerLiftedBeforeTheFileIsWrittenStillEndsTheHold() {
    val sent = mutableListOf<Pair<String, Map<String, Any>>>()
    val pictures = ThreadPictures(folder.root, room = 1) { event, body -> sent += event to body }
    val bitmap = Bitmap.createBitmap(3000, 1500, Bitmap.Config.ARGB_8888)

    val picture = pictures.begin(1_000, held = true)
    picture.release(2_000)
    picture.release(3_000)
    assertEquals(emptyList<Any>(), sent)
    assertTrue(picture.save(bitmap))

    assertEquals(listOf("onThreadPicture", "onThreadPictureReleased"), sent.map { it.first })
    assertEquals(sent[0].second["picture"], sent[1].second["picture"])
    assertEquals(2_000L, sent[1].second["atMillis"])
    assertEquals(1, folder.root.list()!!.size)

    // The message is full, and a picture that comes after the end leaves no file.
    assertFalse(pictures.begin(4_000, held = false).save(bitmap))
    val late = ThreadPictures(folder.newFolder("late"), room = 5) { event, body -> sent += event to body }
    late.close()
    assertFalse(late.begin(5_000, held = false).save(bitmap))
    assertEquals(0, File(folder.root, "late").list()!!.size)
    assertEquals(2, sent.size)
  }

  @Test
  fun theEndWaitsForAPictureThatIsBeingTold() {
    val telling = CountDownLatch(1)
    val told = CountDownLatch(1)
    val closed = CountDownLatch(1)
    val pictures = ThreadPictures(folder.root, room = 1) { _, _ ->
      telling.countDown()
      told.await(5, TimeUnit.SECONDS)
    }
    thread { pictures.begin(1_000, held = false).save(Bitmap.createBitmap(10, 10, Bitmap.Config.ARGB_8888)) }
    assertTrue(telling.await(5, TimeUnit.SECONDS))
    thread {
      pictures.close()
      closed.countDown()
    }
    assertFalse(closed.await(200, TimeUnit.MILLISECONDS))
    told.countDown()
    assertTrue(closed.await(5, TimeUnit.SECONDS))
  }
}
