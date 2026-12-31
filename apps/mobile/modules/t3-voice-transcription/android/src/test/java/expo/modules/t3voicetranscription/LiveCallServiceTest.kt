package expo.modules.t3voicetranscription

import android.Manifest
import android.app.Activity
import android.os.Looper
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34])
class LiveCallServiceTest {
  private val main = shadowOf(Looper.getMainLooper())

  private fun recording(stop: () -> Unit): LiveCallService {
    shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    LiveCallService.start(activity, "Dictation", "", "Stop", stop, dictation = true) {}
    return Robolectric.buildService(
      LiveCallService::class.java, shadowOf(activity).nextStartedService).create().startCommand(0, 1).get()
  }

  @Test
  fun aLongSaveEndsOnlyWhenTheAppGoesQuiet() {
    val stop = {}
    val service = recording(stop)

    repeat(5) {
      LiveCallService.saving(stop, "Saving")
      main.idleFor(60, TimeUnit.SECONDS)
    }
    assertFalse(shadowOf(service).isStoppedBySelf)
    main.idleFor(31, TimeUnit.SECONDS)
    assertTrue(shadowOf(service).isStoppedBySelf)
  }

  @Test
  fun aSaveThatNeverEndsLetsGoInTheEnd() {
    val stop = {}
    val service = recording(stop)

    repeat(29) {
      LiveCallService.saving(stop, "Saving")
      main.idleFor(60, TimeUnit.SECONDS)
    }
    assertFalse(shadowOf(service).isStoppedBySelf)
    repeat(4) {
      LiveCallService.saving(stop, "Saving")
      main.idleFor(60, TimeUnit.SECONDS)
    }
    assertTrue(shadowOf(service).isStoppedBySelf)
  }
}
