package expo.modules.t3camera

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import android.os.Build
import androidx.annotation.RequiresApi

@SuppressLint("ViewConstructor")
@RequiresApi(Build.VERSION_CODES.Q)
class T3CameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onFocusTap by EventDispatcher()
  private val onZoom by EventDispatcher()
  private var surface: Surface? = null
  private var surfaceWidth = 0
  private var surfaceHeight = 0

  private val surfaceView = SurfaceView(context).also { view ->
    view.holder.addCallback(object : SurfaceHolder.Callback {
      override fun surfaceCreated(holder: SurfaceHolder) = Unit

      override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        surface = holder.surface
        surfaceWidth = width
        surfaceHeight = height
        attach()
      }

      override fun surfaceDestroyed(holder: SurfaceHolder) {
        surface = null
        CameraEngine.attachPreview(null, 0, 0, displayRotation())
      }
    })
    addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  private val scaleDetector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      val lens = CameraEngine.lens ?: return false
      val next = (CameraEngine.zoom * detector.scaleFactor).coerceIn(lens.zoomMin, lens.zoomMax)
      CameraEngine.zoom = next
      CameraEngine.updateControls { it.copy(zoom = next) }
      onZoom(mapOf("zoom" to next))
      return true
    }
  })

  private fun displayRotation(): Int = when (display?.rotation ?: Surface.ROTATION_0) {
    Surface.ROTATION_90 -> 90
    Surface.ROTATION_180 -> 180
    Surface.ROTATION_270 -> 270
    else -> 0
  }

  private fun attach() {
    CameraEngine.attachPreview(surface, surfaceWidth, surfaceHeight, displayRotation())
  }

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration?) {
    super.onConfigurationChanged(newConfig)
    attach()
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    surfaceView.layout(0, 0, r - l, b - t)
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    scaleDetector.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP && !scaleDetector.isInProgress && event.pointerCount == 1) {
      val rect = CameraEngine.previewContentRect()
      val x = (event.x / width - rect[0]) / rect[2]
      val y = (event.y / height - rect[1]) / rect[3]
      if (x in 0f..1f && y in 0f..1f) {
        CameraEngine.focusAt(x, y)
        onFocusTap(mapOf("x" to event.x / resources.displayMetrics.density, "y" to event.y / resources.displayMetrics.density))
      }
    }
    return true
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    if (surface != null) CameraEngine.attachPreview(null, 0, 0, displayRotation())
    surface = null
  }
}
