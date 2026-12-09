package expo.modules.t3camera

import android.hardware.camera2.CameraMetadata
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import androidx.annotation.RequiresApi

private val SUPPORTED = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

// Every function is reachable only when `supported` is true; JS treats the module as absent otherwise.
@RequiresApi(Build.VERSION_CODES.Q)
class T3CameraModule : Module() {
  private val uploadCancelled = AtomicBoolean(false)

  private val awbModes = mapOf(
    "auto" to CameraMetadata.CONTROL_AWB_MODE_AUTO,
    "daylight" to CameraMetadata.CONTROL_AWB_MODE_DAYLIGHT,
    "cloudy" to CameraMetadata.CONTROL_AWB_MODE_CLOUDY_DAYLIGHT,
    "incandescent" to CameraMetadata.CONTROL_AWB_MODE_INCANDESCENT,
    "fluorescent" to CameraMetadata.CONTROL_AWB_MODE_FLUORESCENT,
  )

  private fun engine(): CameraEngine {
    check(SUPPORTED) { "T3 Camera needs Android 10 or newer." }
    CameraEngine.initialize(requireNotNull(appContext.reactContext))
    return CameraEngine
  }

  override fun definition() = ModuleDefinition {
    Name("T3Camera")

    // Shared storage paths, recording callbacks and thermal status all start at Android 10.
    Constants("supported" to SUPPORTED)

    Events("onCameraStatus", "onCameraError", "onTakeFinished", "onUploadProgress")

    OnCreate {
      if (!SUPPORTED) return@OnCreate
      CameraEngine.emit = { name, body -> sendEvent(name, body) }
    }

    AsyncFunction("getCapabilities") {
      engine().capabilities().map { it.toMap() }
    }

    AsyncFunction("getAudioInputs") {
      engine().audioInputs().map {
        mapOf(
          "uid" to it.uid,
          "kind" to it.kind,
          "name" to it.name,
          "sampleRates" to it.device?.sampleRates?.toList().orEmpty(),
          "channelCounts" to it.device?.channelCounts?.toList().orEmpty(),
        )
      }
    }

    AsyncFunction("open").Coroutine { lensId: String, width: Int, height: Int, fps: Int ->
      engine().open(lensId, width, height, fps)
    }

    AsyncFunction("close") {
      engine().close()
    }

    Function("isRecording") { CameraEngine.isRecording }

    Function("setControls") { update: Map<String, Any?> ->
      engine().updateControls { current ->
        var next = current
        (update["zoom"] as? Number)?.let { next = next.copy(zoom = it.toFloat()) }
        (update["ev"] as? Number)?.let { next = next.copy(ev = it.toInt()) }
        (update["aeLocked"] as? Boolean)?.let { next = next.copy(aeLocked = it) }
        (update["focusLocked"] as? Boolean)?.let { next = next.copy(focusLocked = it) }
        (update["awbLocked"] as? Boolean)?.let { next = next.copy(awbLocked = it) }
        (update["stabilization"] as? Boolean)?.let { next = next.copy(stabilization = it) }
        (update["awb"] as? String)?.let { mode -> awbModes[mode]?.let { next = next.copy(awbMode = it) } }
        if (update.containsKey("manual")) {
          val manual = update["manual"] as? Map<*, *>
          next = if (manual == null) {
            next.copy(manualIso = null, manualExposureNs = null)
          } else {
            next.copy(
              manualIso = (manual["iso"] as? Number)?.toInt(),
              manualExposureNs = (manual["exposureNs"] as? Number)?.toLong(),
            )
          }
        }
        next
      }
    }

    Function("resetFocus") { engine().resetFocus() }

    Function("setAudioInput") { uid: String -> engine().selectAudio(uid) }

    AsyncFunction("startRecording") { projectId: String, projectTitle: String, takeId: String, hevc: Boolean ->
      engine().startRecording(projectId, projectTitle, takeId, hevc)
    }

    AsyncFunction("stopRecording").Coroutine<Map<String, Any?>?> {
      withContext(Dispatchers.IO) { engine().stopRecording() }
    }

    AsyncFunction("listTakes").Coroutine<List<Map<String, Any?>>> {
      withContext(Dispatchers.IO) { engine().store.all().map(::jsonToMap) }
    }

    AsyncFunction("deleteTake") { takeId: String ->
      check(!CameraEngine.isRecording) { "Stop recording first." }
      engine().store.delete(takeId)
    }

    AsyncFunction("hashTake").Coroutine { takeId: String ->
      withContext(Dispatchers.IO) { engine().store.sha256(takeId) }
    }

    AsyncFunction("uploadTake").Coroutine { takeId: String, url: String, offset: Double ->
      uploadCancelled.set(false)
      withContext(Dispatchers.IO) {
        val state = engine().store.upload(takeId, url, offset.toLong(), { uploadCancelled.get() }) { sent, total ->
          sendEvent(
            "onUploadProgress",
            mapOf("takeId" to takeId, "sentBytes" to sent.toDouble(), "totalBytes" to total.toDouble()),
          )
        }
        jsonToMap(state)
      }
    }

    Function("cancelUpload") { uploadCancelled.set(true) }

    View(T3CameraView::class) {
      Events("onFocusTap", "onZoom")
    }
  }
}
