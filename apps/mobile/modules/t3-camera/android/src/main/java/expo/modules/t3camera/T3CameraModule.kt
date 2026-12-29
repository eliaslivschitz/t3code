package expo.modules.t3camera

import android.content.ClipData
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.hardware.camera2.CameraMetadata
import android.os.Build
import android.os.Environment
import android.os.BatteryManager
import android.content.Context
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Coroutine
import java.io.File
import java.io.FileInputStream
import java.net.URL
import java.security.MessageDigest
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.annotation.RequiresApi

// The camera is built and tested for the Galaxy Z Fold 8 alone, which runs Android 16.
private val SUPPORTED = Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA

// Every function is reachable only when `supported` is true; JS treats the module as absent otherwise.
@RequiresApi(Build.VERSION_CODES.BAKLAVA)
class T3CameraModule : Module() {
  // A gallery opens with many tiles at once; decoding 4K frames for all of them in parallel stalls.
  private val thumbnailDispatcher = Dispatchers.IO.limitedParallelism(2)

  private val awbModes = mapOf(
    "auto" to CameraMetadata.CONTROL_AWB_MODE_AUTO,
    "daylight" to CameraMetadata.CONTROL_AWB_MODE_DAYLIGHT,
    "cloudy" to CameraMetadata.CONTROL_AWB_MODE_CLOUDY_DAYLIGHT,
    "incandescent" to CameraMetadata.CONTROL_AWB_MODE_INCANDESCENT,
    "fluorescent" to CameraMetadata.CONTROL_AWB_MODE_FLUORESCENT,
  )

  private fun requireSharedMediaFile(rawPath: String): File {
    val file = File(rawPath).canonicalFile
    val allowedRoots = listOf("/sdcard", "/storage/emulated/0", "/storage/self/primary")
      .map { runCatching { File(it).canonicalPath }.getOrDefault(it) }
    val path = file.path
    check(allowedRoots.any { path == it || path.startsWith("$it/") }) {
      "Refusing to read outside shared storage."
    }
    check(file.exists() && file.isFile && file.canRead() && file.length() > 0L) {
      "File does not exist or is unreadable: $rawPath"
    }
    return file
  }

  private fun engine(): CameraEngine {
    check(SUPPORTED) { "T3 Camera runs on the Galaxy Z Fold 8 only." }
    CameraEngine.initialize(requireNotNull(appContext.reactContext))
    return CameraEngine
  }

  override fun definition() = ModuleDefinition {
    Name("T3Camera")

    Constant("supported") { SUPPORTED }

    Events(
      "onCameraStatus",
      "onCameraError",
      "onTakeFinished",
      "onUploadProgress",
      "onAiModelProgress",
      "onAiLiveState",
      "onAiObservation",
      "onAiStillProgress",
    )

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

    AsyncFunction("openLive").Coroutine { lensId: String, width: Int, height: Int, fps: Int ->
      engine().openLive(lensId, width, height, fps)
    }

    AsyncFunction("liveFrames").Coroutine { views: List<Map<String, Any?>> ->
      withContext(Dispatchers.Default) {
        engine().liveFrames(
          views.map { LiveView(it["effect"] == true, (it["width"] as Number).toInt()) },
        )
      }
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
        (update["mirrorFront"] as? Boolean)?.let { next = next.copy(mirrorFront = it) }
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

    Function("shareEditedTake") { phonePath: String ->
      val context = appContext.reactContext ?: error("The app is not active.")
      val root = File(Environment.getExternalStorageDirectory(), "Download/T3 Camera")
      val file = File(phonePath).canonicalFile
      require(file.isFile && file.path.startsWith(root.canonicalPath + File.separator)) {
        "The edited take is not in T3 Camera downloads."
      }
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.t3camera", file)
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "video/mp4"
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri("take", uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // The camera opens from the home screen like its own app, while staying inside this one APK.
    AsyncFunction("pinToHomeScreen") { url: String, label: String ->
      val context = appContext.reactContext ?: error("The app is not active.")
      val link = Uri.parse(url)
      require(link.host == "camera" && link.path.isNullOrEmpty()) { "Only the camera can be pinned." }
      val manager = context.getSystemService(ShortcutManager::class.java)
      if (manager == null || !manager.isRequestPinShortcutSupported) return@AsyncFunction "unsupported"
      if (manager.pinnedShortcuts.any { it.id == HOME_SCREEN_SHORTCUT_ID && it.isEnabled }) return@AsyncFunction "pinned"
      val open = Intent(Intent.ACTION_VIEW, link).setPackage(context.packageName)
      val shortcut = ShortcutInfo.Builder(context, HOME_SCREEN_SHORTCUT_ID)
        .setShortLabel(label)
        .setLongLabel(label)
        .setIcon(Icon.createWithResource(context, R.drawable.t3_camera_shortcut))
        .setIntent(open)
        .build()
      if (manager.requestPinShortcut(shortcut, null)) "requested" else "unsupported"
    }

    AsyncFunction("startRecording") {
        projectId: String, projectTitle: String, takeId: String, hevc: Boolean, groupId: String?, clipIndex: Int? ->
      engine().startRecording(projectId, projectTitle, takeId, hevc, groupId, clipIndex ?: 0)
    }

    AsyncFunction("stopRecording").Coroutine<Map<String, Any?>?> {
      withContext(Dispatchers.IO) { engine().stopRecording() }
    }

    AsyncFunction("listTakes").Coroutine<List<Map<String, Any?>>> {
      withContext(Dispatchers.IO) {
        val store = engine().store
        store.withGroups(store.all().onEach(store::publish)).map(::jsonToMap)
      }
    }

    AsyncFunction("importTake").Coroutine { sourceUri: String, takeId: String, originalName: String ->
      withContext(Dispatchers.IO) {
        jsonToMap(engine().store.importVideo(Uri.parse(sourceUri), takeId, originalName))
      }
    }

    AsyncFunction("deleteTake") { takeId: String ->
      check(!CameraEngine.isRecording) { "Stop recording first." }
      engine().store.delete(takeId)
    }

    AsyncFunction("keepGroup").Coroutine { groupId: String, clipIds: List<String> ->
      withContext(Dispatchers.IO) { engine().store.keepGroup(groupId, clipIds) }
    }

    AsyncFunction("takeThumbnail").Coroutine { takeId: String ->
      withContext(thumbnailDispatcher) { engine().store.thumbnail(takeId) }
    }

    AsyncFunction("hashTake").Coroutine { takeId: String ->
      withContext(Dispatchers.IO) { engine().store.sha256(takeId) }
    }

    AsyncFunction("hashFilePath").Coroutine { localPath: String ->
      withContext(Dispatchers.IO) {
        val file = requireSharedMediaFile(localPath)
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
          val buffer = ByteArray(1 shl 20)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            digest.update(buffer, 0, read)
          }
        }
        mapOf(
          "sha256" to digest.digest().joinToString("") { "%02x".format(it) },
          "sizeBytes" to file.length().toDouble(),
          "mtimeMs" to file.lastModified().toDouble(),
        )
      }
    }

    AsyncFunction("uploadFilePath").Coroutine { takeId: String, localPath: String, tusUrl: String, sizeBytes: Double ->
      withContext(Dispatchers.IO) {
        val file = requireSharedMediaFile(localPath)
        val expectedSize = sizeBytes.toLong()
        check(file.length() == expectedSize) { "The video changed on the phone. Hash it again." }
        val outcome = FileInputStream(file).use { input ->
          TusTakeUpload.send(URL(tusUrl), expectedSize, input) { offset ->
            sendEvent(
              "onUploadProgress",
              mapOf("takeId" to takeId, "sentBytes" to offset.toDouble(), "totalBytes" to expectedSize.toDouble()),
            )
          }
        }
        when (outcome) {
          is TusOutcome.Settled -> jsonToMap(outcome.state)
          TusOutcome.Unsettled -> mapOf("complete" to false, "receivedBytes" to 0.0, "unsettled" to true)
          TusOutcome.NotTus -> mapOf("complete" to false, "receivedBytes" to 0.0, "remint" to true, "error" to "Server does not accept tus upload.")
          is TusOutcome.Refused -> mapOf(
            "complete" to false,
            "receivedBytes" to 0.0,
            "status" to outcome.status,
            "remint" to (outcome.status == 404 || outcome.status == 422),
            "error" to outcome.reason,
          )
        }
      }
    }

    AsyncFunction("getBatteryState") {
      val ctx = requireNotNull(appContext.reactContext)
      val intent = ctx.registerReceiver(null, android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED))
      val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
      val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
      val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
      val plugged = intent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
      val pct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
      val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL || plugged > 0
      mapOf("batteryPct" to pct, "charging" to charging, "plugged" to (plugged > 0))
    }

    AsyncFunction("uploadTake").Coroutine { takeId: String, tusUrl: String, putUrl: String, sizeBytes: Double ->
      withContext(Dispatchers.IO) {
        val state = engine().store.upload(takeId, tusUrl, putUrl, sizeBytes.toLong()) { sent, total ->
          sendEvent(
            "onUploadProgress",
            mapOf("takeId" to takeId, "sentBytes" to sent.toDouble(), "totalBytes" to total.toDouble()),
          )
        }
        jsonToMap(state)
      }
    }

    AsyncFunction("removeTakeVideo").Coroutine { takeId: String ->
      withContext(Dispatchers.IO) { engine().store.removeVideo(takeId) }
    }

    AsyncFunction("getAiModels") {
      CameraAiModels.listStatus(engine().run { requireNotNull(appContext.reactContext) })
    }

    AsyncFunction("getAiState") {
      engine().aiState()
    }

    AsyncFunction("downloadAiModel").Coroutine { modelId: String ->
      val ctx = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        CameraAiModels.download(ctx, modelId) { id, done, total, phase ->
          sendEvent(
            "onAiModelProgress",
            mapOf(
              "modelId" to id,
              "bytesDone" to done.toDouble(),
              "bytesTotal" to total.toDouble(),
              "phase" to phase,
            ),
          )
        }
        CameraAiModels.listStatus(ctx)
      }
    }

    AsyncFunction("deleteAiModel").Coroutine { modelId: String ->
      val ctx = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        engine().stopAiVisionModel(modelId)
        CameraAiModels.delete(ctx, modelId)
        CameraAiModels.listStatus(ctx)
      }
    }

    Function("setAiEffect") { effect: String, strength: Double, code: String? ->
      engine().setAiEffect(effect, strength.toFloat(), code)
    }

    AsyncFunction("checkAiEffect").Coroutine { code: String ->
      withContext(Dispatchers.IO) { engine().problemOfAiEffect(code) }
    }

    Function("setAiEffectOptions") { options: Map<String, Any?> ->
      engine().setAiEffectOptions(
        nightDenoise = (options["nightDenoise"] as? Number)?.toFloat() ?: 0.5f,
        maskFeather = (options["maskFeather"] as? Number)?.toFloat() ?: 0.5f,
        blurRadius = (options["blurRadius"] as? Number)?.toFloat() ?: 0.65f,
        invertMask = (options["invertMask"] as? Boolean) ?: false,
        autoNight = (options["autoNight"] as? Boolean) ?: false,
        visionIntervalMs = (options["visionIntervalMs"] as? Number)?.toLong() ?: 100L,
      )
    }

    AsyncFunction("setAiVisionModels").Coroutine { models: Map<String, String>, maskModelId: String? ->
      val request = CameraEngine.AiVisionRequest(
        models.mapValues { CameraAiProcessor.fromWire(it.value) },
        maskModelId,
      )
      // Requests are taken in the order of the calls; only the loads may overlap.
      engine().requestAiVision(request)
      withContext(Dispatchers.IO) { engine().loadAiVision(request) }
    }

    Function("setAiLiveMode") { mode: String ->
      engine().setAiLiveMode(mode)
    }

    Function("setAiSpeakReplies") { enabled: Boolean ->
      engine().setAiSpeakReplies(enabled)
    }

    Function("setAiLiveSettings") { options: Map<String, Any?> ->
      engine().setAiLiveSettings(
        outputMode = (options["outputMode"] as? String) ?: "bubble",
        language = (options["language"] as? String) ?: "auto",
        customPrompt = (options["customPrompt"] as? String) ?: "",
        maxOutputTokens = (options["maxOutputTokens"] as? Number)?.toInt() ?: 160,
        scoutIntervalMs = (options["scoutIntervalMs"] as? Number)?.toLong() ?: 3_500L,
        keepMemory = (options["keepMemory"] as? Boolean) ?: false,
        fastVlmBackend = (options["fastVlmBackend"] as? String) ?: "npu",
        gemmaBackend = (options["gemmaBackend"] as? String) ?: "gpu",
      )
    }

    Function("resetAiLiveConversation") {
      engine().resetAiLiveConversation()
    }

    Function("stopAiLiveListening") {
      engine().stopAiLiveListening()
    }

    Function("setAiSidecarEnabled") { enabled: Boolean ->
      engine().setAiSidecarEnabled(enabled)
    }

    Function("askAiLive") { prompt: String?, audioSeconds: Int ->
      engine().askAiLive(prompt, audioSeconds)
    }

    Function("setAiZoomFrame") { zoom: Double ->
      engine().setAiZoomFrame(zoom.toFloat())
    }

    AsyncFunction("captureAiStill").Coroutine { zoom: Double ->
      withContext(Dispatchers.IO) { engine().captureAiStill(zoom.toFloat()) }
    }

    AsyncFunction("upscaleAiStill").Coroutine { uri: String, processor: String ->
      withContext(Dispatchers.IO) { engine().upscaleAiStill(uri, CameraAiProcessor.fromWire(processor)) }
    }

    Function("stopAiUpscale") {
      engine().stopAiUpscale()
    }

    AsyncFunction("getTakeAiSidecar").Coroutine { takeId: String ->
      withContext(Dispatchers.IO) { engine().readTakeAiSidecar(takeId) }
    }

    View(T3CameraView::class) {}
  }
}

private const val HOME_SCREEN_SHORTCUT_ID = "t3-camera"
