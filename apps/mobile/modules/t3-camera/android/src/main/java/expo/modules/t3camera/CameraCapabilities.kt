package expo.modules.t3camera

import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.os.Build
import android.util.Size
import androidx.annotation.RequiresApi

data class CaptureMode(val width: Int, val height: Int, val fps: Int)

data class LensCapabilities(
  val id: String,
  val facing: String,
  val label: String,
  val sensorOrientation: Int,
  val modes: List<CaptureMode>,
  val zoomMin: Float,
  val zoomMax: Float,
  val isoMin: Int,
  val isoMax: Int,
  val exposureMinNs: Long,
  val exposureMaxNs: Long,
  val evMin: Int,
  val evMax: Int,
  val evStep: Float,
  val manualSensor: Boolean,
  val previewStabilization: Boolean,
  val videoStabilization: Boolean,
  val opticalStabilization: Boolean,
  val focusable: Boolean,
  val timestampRealtime: Boolean,
  val physicalIds: List<String>,
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "id" to id,
    "facing" to facing,
    "label" to label,
    "sensorOrientation" to sensorOrientation,
    "modes" to modes.map { mapOf("width" to it.width, "height" to it.height, "fps" to it.fps) },
    "zoomMin" to zoomMin,
    "zoomMax" to zoomMax,
    "isoMin" to isoMin,
    "isoMax" to isoMax,
    "exposureMinNs" to exposureMinNs.toDouble(),
    "exposureMaxNs" to exposureMaxNs.toDouble(),
    "evMin" to evMin,
    "evMax" to evMax,
    "evStep" to evStep,
    "manualSensor" to manualSensor,
    "previewStabilization" to previewStabilization,
    "videoStabilization" to videoStabilization,
    "opticalStabilization" to opticalStabilization,
    "focusable" to focusable,
    "physicalIds" to physicalIds,
  )
}

private val CANDIDATE_SIZES = listOf(Size(3840, 2160), Size(1920, 1080))
private val CANDIDATE_FPS = listOf(24, 25, 30, 60)

@RequiresApi(Build.VERSION_CODES.Q)
fun probeLenses(manager: CameraManager): List<LensCapabilities> {
  val lenses = manager.cameraIdList.mapNotNull { id ->
    runCatching { probeLens(id, manager.getCameraCharacteristics(id)) }.getOrNull()
  }.filter { it.modes.isNotEmpty() }
  val labelled = mutableListOf<LensCapabilities>()
  var backCount = 0
  var frontCount = 0
  for (lens in lenses) {
    labelled += when (lens.facing) {
      "back" -> lens.copy(label = if (backCount++ == 0) "Back" else "Back ${backCount}")
      "front" -> lens.copy(label = if (frontCount++ == 0) "Front" else "Front ${frontCount}")
      else -> lens.copy(label = "External")
    }
  }
  return labelled
}

@RequiresApi(Build.VERSION_CODES.Q)
private fun probeLens(id: String, chars: CameraCharacteristics): LensCapabilities {
  val facing = when (chars.get(CameraCharacteristics.LENS_FACING)) {
    CameraMetadata.LENS_FACING_FRONT -> "front"
    CameraMetadata.LENS_FACING_BACK -> "back"
    else -> "external"
  }
  val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
  val sizes = map?.getOutputSizes(SurfaceTexture::class.java).orEmpty().toSet()
  val fixedRates = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES).orEmpty()
    .filter { it.lower == it.upper }
    .map { it.upper }
    .toSet()
  val modes = buildList {
    for (size in CANDIDATE_SIZES) {
      if (size !in sizes) continue
      val minFrameNs = map!!.getOutputMinFrameDuration(SurfaceTexture::class.java, size)
      for (fps in CANDIDATE_FPS) {
        if (fps !in fixedRates) continue
        if (minFrameNs > 0 && minFrameNs > 1_000_000_000L / fps) continue
        if (!VideoEncoder.supports("video/hevc", VideoEncoderConfig(size.width, size.height, fps, 0, true)) &&
          !VideoEncoder.supports("video/avc", VideoEncoderConfig(size.width, size.height, fps, 0, false))
        ) continue
        add(CaptureMode(size.width, size.height, fps))
      }
    }
  }
  val zoom = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE) else null
  val iso = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
  val exposure = chars.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE)
  val ev = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE)
  val evStep = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP)
  val capabilities = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
  val stabilization = chars.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES) ?: IntArray(0)
  val ois = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION) ?: IntArray(0)
  val minFocus = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
  val physicalIds = if (CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA in capabilities) {
    chars.physicalCameraIds.toList()
  } else {
    emptyList()
  }
  return LensCapabilities(
    id = id,
    facing = facing,
    label = facing,
    sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90,
    modes = modes,
    zoomMin = zoom?.lower ?: 1f,
    zoomMax = zoom?.upper ?: 1f,
    isoMin = iso?.lower ?: 0,
    isoMax = iso?.upper ?: 0,
    exposureMinNs = exposure?.lower ?: 0,
    exposureMaxNs = exposure?.upper ?: 0,
    evMin = ev?.lower ?: 0,
    evMax = ev?.upper ?: 0,
    evStep = evStep?.toFloat() ?: 0f,
    manualSensor = CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR in capabilities,
    previewStabilization = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION in stabilization,
    videoStabilization = CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_ON in stabilization,
    opticalStabilization = CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_ON in ois,
    focusable = minFocus > 0f,
    timestampRealtime = chars.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE) ==
      CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME,
    physicalIds = physicalIds,
  )
}

/** Bitrates sit at the top of YouTube's upload ranges so one later transcode keeps detail. */
fun targetBitrate(width: Int, height: Int, fps: Int, hevc: Boolean): Int {
  val pixels = width.toLong() * height
  val base = when {
    pixels >= 3840L * 2160 -> if (fps > 30) 85_000_000 else 56_000_000
    else -> if (fps > 30) 30_000_000 else 20_000_000
  }
  // H.264 needs roughly 40% more bits for the same quality.
  return if (hevc) base else (base * 1.4).toInt()
}
