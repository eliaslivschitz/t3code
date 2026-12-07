package expo.modules.t3nativecontrols

import android.content.Context
import android.content.res.Configuration
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.view.Display
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class T3FoldCoverModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3FoldCover")
    View(T3FoldCoverView::class) { Events("onCoverChange") }
  }
}

internal fun isPhoneCover(displayId: Int?, desktopMode: Boolean?, hingeAngle: Float?): Boolean =
  displayId == Display.DEFAULT_DISPLAY && desktopMode == false && hingeAngle == 0f

// Samsung exposes these fields on its Configuration at runtime, outside the Android SDK.
private fun Configuration.samsungDesktopMode(): Boolean? = try {
  when (javaClass.getField("semDesktopModeEnabled").getInt(this)) {
    javaClass.getField("SEM_DESKTOP_MODE_ENABLED").getInt(null) -> true
    javaClass.getField("SEM_DESKTOP_MODE_DISABLED").getInt(null) -> false
    else -> null
  }
} catch (_: ReflectiveOperationException) {
  null
} catch (_: SecurityException) {
  null
}

class T3FoldCoverView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), SensorEventListener, ViewTreeObserver.OnPreDrawListener {
  private val onCoverChange by EventDispatcher()
  private val sensors = context.getSystemService(SensorManager::class.java)
  private val hinge = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
    sensors?.getDefaultSensor(Sensor.TYPE_HINGE_ANGLE)
  } else null
  private var listening = false
  private var angle: Float? = null
  private var displayId: Int? = null
  private var desktopMode: Boolean? = null
  private var reported: Boolean? = null

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(this)
    updateSensor()
    refreshWindow()
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(this)
    stopSensor()
    reported = null
    super.onDetachedFromWindow()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (isAttachedToWindow) {
      updateSensor()
      refreshWindow()
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    refreshWindow()
  }

  override fun onPreDraw(): Boolean {
    // A window can move between already-connected displays with identical configurations.
    if (display?.displayId != displayId) refreshWindow()
    return true
  }

  private fun refreshWindow() {
    displayId = display?.displayId
    desktopMode = resources.configuration.samsungDesktopMode()
    report()
  }

  private fun updateSensor() {
    if (windowVisibility != VISIBLE) {
      stopSensor()
    } else if (!listening && hinge != null) {
      listening = try {
        sensors.registerListener(this, hinge, SensorManager.SENSOR_DELAY_UI)
      } catch (_: SecurityException) {
        false
      }
    }
  }

  private fun stopSensor() {
    if (listening) sensors.unregisterListener(this)
    listening = false
    angle = null
  }

  override fun onSensorChanged(event: SensorEvent) {
    if (!listening) return
    angle = event.values.firstOrNull()
    if (display?.displayId != displayId) refreshWindow() else report()
  }

  override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit

  private fun report() {
    val cover = isPhoneCover(displayId, desktopMode, angle)
    if (cover == reported || !isAttachedToWindow) return
    reported = cover
    onCoverChange(mapOf("cover" to cover))
  }
}
