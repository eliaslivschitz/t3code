package expo.modules.t3voicetranscription

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * Keeps React Native timers running while a dictation records in the background. React Native stops
 * them with the activity unless a headless task runs, and the screen's clock stops with the screen.
 */
internal class BackgroundTimers(private val application: Context) {
  private val handler = Handler(Looper.getMainLooper())
  private var task: Pair<ReactContext, Int>? = null

  private val pulse = object : Runnable {
    override fun run() {
      val context = (application as? ReactApplication)?.reactHost?.currentReactContext
      if (context != null) {
        if (task?.first !== context) startTask(context)
        ReactTimerPulse.pulse(context)
      }
      handler.postDelayed(this, PULSE_MS)
    }
  }

  fun start() {
    stop()
    handler.post(pulse)
  }

  fun stop() {
    handler.removeCallbacks(pulse)
    val (context, id) = task ?: return
    task = null
    try {
      HeadlessJsTaskContext.getInstance(context).finishTask(id)
    } catch (_: RuntimeException) {
      // The instance may already be gone with the activity.
    }
  }

  private fun startTask(context: ReactContext) {
    val config = HeadlessJsTaskConfig(TASK_KEY, Arguments.createMap(), 0L, true)
    try {
      task = context to HeadlessJsTaskContext.getInstance(context).startTask(config)
    } catch (_: RuntimeException) {
      task = null
    }
  }

  private companion object {
    /** Registered in `liveDuplexAudio.ts`. */
    const val TASK_KEY = "T3ThreadRecording"
    /** A stream sends sound every 400 ms. */
    const val PULSE_MS = 200L
  }
}
