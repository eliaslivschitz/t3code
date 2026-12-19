package com.t3tools.t3code.plus.control;

import ai.onnxruntime.*;
import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Environment;
import android.system.Os;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.common.LifecycleState;
import com.facebook.react.modules.core.PermissionAwareActivity;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.UIManagerHelper;
import com.facebook.react.uimanager.events.Event;
import java.io.*;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.json.*;

public final class VoiceTimelineView extends WebView implements LifecycleEventListener {
  private static volatile WeakReference<VoiceTimelineView> activeView = new WeakReference<>(null);

  // Delivers a validated wrapped action straight to the live view, bypassing the React prop path.
  public static boolean dispatchActiveAction(String action) {
    if (action == null || !DesertAntAudioLab.isValidWrappedTimelineAction(action)) return false;
    VoiceTimelineView view = activeView.get();
    if (view == null || view.disposed) return false;
    view.post(
        () -> {
          if (!view.disposed) {
            view.evaluateJavascript("window.onTimelineAction?.('" + action + "')", null);
          }
        });
    return true;
  }

  private final ThemedReactContext context;
  private final Engine engine = new Engine();
  private final DesertAntAudioLab desertAnt;
  private final Object captureBufferLock = new Object();
  private final List<short[]> capturedFrames = new ArrayList<>();
  private int capturedId;
  private volatile boolean disposed;
  private boolean pageLoaded;

  public VoiceTimelineView(ThemedReactContext context) {
    super(context);
    this.context = context;
    this.foreground = isHostResumed();
    this.desertAnt = new DesertAntAudioLab(context.getApplicationContext());
    WebSettings settings = getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    settings.setBlockNetworkLoads(true);
    setBackgroundColor(0xff0c1115);
    setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return true;
          }
        });
    // Only packaged markup runs here. The thread document never receives this bridge or PCM.
    addJavascriptInterface(engine, "FoldVoice");
    context.addLifecycleEventListener(this);
  }

  // ThemedReactContext does not forward getLifecycleState(); ask the application context.
  private boolean isHostResumed() {
    var appContext = context.getReactApplicationContext();
    return appContext != null && appContext.getLifecycleState() == LifecycleState.RESUMED;
  }

  // Loaded on first attach so the React tag and window attachment exist before boot() emits events.
  private void loadTimelinePage() {
    try {
      String html = asset("index.html").replace("/*ENGINE*/", asset("voice.js"));
      // Same private origin as the T3+ local lab, so an existing enrollment stays on the device.
      loadDataWithBaseURL(
          "https://pages.t3plus.invalid/voice-lab-f8/", html, "text/html", "UTF-8", null);
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  private String asset(String name) throws IOException {
    try (InputStream in = context.getAssets().open("voice-timeline/" + name)) {
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      byte[] buffer = new byte[8192];
      int n;
      while ((n = in.read(buffer)) != -1) bytes.write(buffer, 0, n);
      return bytes.toString("UTF-8");
    }
  }

  private void askPermission() {
    Activity activity = context.getCurrentActivity();
    if (!(activity instanceof PermissionAwareActivity owner)) return;
    owner.requestPermissions(
        new String[] {Manifest.permission.RECORD_AUDIO},
        9618,
        (code, perms, grants) -> {
          if (code != 9618) return false;
          boolean ok = grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED;
          if (!disposed) evaluateJavascript("window.onLabPermission?.(" + ok + ")", null);
          return true;
        });
  }

  @Override
  public void onHostResume() {
    if (!disposed) {
      foreground = true;
      onResume();
    }
  }

  @Override
  public void onHostPause() {
    synchronized (micLock) {
      foreground = false;
      stopCapture();
    }
    desertAnt.stopPlayback();
    if (!disposed) {
      evaluateJavascript("window.dispatchEvent(new Event('pagehide'))", null);
      onPause();
    }
  }

  @Override
  protected void onAttachedToWindow() {
    super.onAttachedToWindow();
    activeView = new WeakReference<>(this);
    foreground = isHostResumed();
    if (!pageLoaded && !disposed) {
      pageLoaded = true;
      loadTimelinePage();
    }
  }

  @Override
  protected void onDetachedFromWindow() {
    if (activeView.get() == this) activeView = new WeakReference<>(null);
    stopCapture();
    desertAnt.stopPlayback();
    super.onDetachedFromWindow();
  }

  @Override
  public void onHostDestroy() {
    dispose();
  }

  public void dispose() {
    if (disposed) return;
    disposed = true;
    if (activeView.get() == this) activeView = new WeakReference<>(null);
    context.removeLifecycleEventListener(this);
    stopCapture();
    desertAnt.stopPlayback();
    removeJavascriptInterface("FoldVoice");
    destroy();
    new Thread(
            () -> {
              desertAnt.close();
              engine.close();
            },
            "Release speaker model")
        .start();
  }

  private final Object micLock = new Object();
  private volatile boolean foreground;
  private volatile AudioRecord recorder;
  private volatile int recordingId;

  private void stopCapture() {
    synchronized (micLock) {
      AudioRecord old = recorder;
      recorder = null;
      if (old != null)
        try {
          old.stop();
        } catch (IllegalStateException ignored) {
        }
    }
  }

  private void postFrame(int id, String base64) {
    post(
        () -> {
          if (foreground && id == recordingId && !disposed)
            evaluateJavascript("window.onLabFrame?.(" + id + ",'" + base64 + "')", null);
        });
  }

  private void capture(AudioRecord mic, int id, int frames) {
    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO);
    byte[] bytes = new byte[3200];
    try {
      for (int i = 0; i < frames && recorder == mic; i++) {
        int pos = 0;
        while (pos < bytes.length && recorder == mic) {
          int n = mic.read(bytes, pos, bytes.length - pos, AudioRecord.READ_BLOCKING);
          if (n <= 0) throw new IllegalStateException("Audio read " + n);
          pos += n;
        }
        if (pos == bytes.length && recorder == mic) {
          short[] pcmFrame = new short[1600];
          ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcmFrame);
          synchronized (captureBufferLock) {
            if (capturedId == id && capturedFrames.size() < 300) {
              capturedFrames.add(pcmFrame);
            }
          }
          postFrame(id, Base64.encodeToString(bytes, Base64.NO_WRAP));
        }
      }
    } catch (RuntimeException e) {
      if (recorder == mic) postFrame(id, "");
    } finally {
      synchronized (micLock) {
        if (recorder == mic) stopCapture();
        mic.release();
      }
    }
  }

  private String beginCapture(int id, int frames) {
    if (frames != 20 && frames != 200 && frames != 300) return "invalid";
    synchronized (micLock) {
      if (!foreground || disposed || !isAttachedToWindow()) return "paused";
      if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
          != PackageManager.PERMISSION_GRANTED) {
        post(
            () -> {
              if (foreground && !disposed) askPermission();
            });
        return "permission";
      }
      stopCapture();
      desertAnt.cancelChain();
      desertAnt.stopPlayback();
      synchronized (captureBufferLock) {
        capturedFrames.clear();
        capturedId = id;
      }
      int channel = AudioFormat.CHANNEL_IN_MONO, format = AudioFormat.ENCODING_PCM_16BIT;
      int min = AudioRecord.getMinBufferSize(16000, channel, format);
      if (min <= 0) return "format";
      for (int source :
          new int[] {MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.VOICE_RECOGNITION}) {
        AudioRecord mic = null;
        try {
          mic = new AudioRecord(source, 16000, channel, format, Math.max(min * 2, 12800));
          if (mic.getState() != AudioRecord.STATE_INITIALIZED) continue;
          mic.startRecording();
          if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) continue;
          final AudioRecord current = mic;
          recordingId = id;
          recorder = mic;
          new Thread(() -> capture(current, id, frames), "Lab microphone").start();
          return "ready";
        } catch (SecurityException e) {
          return "denied";
        } catch (IllegalArgumentException | IllegalStateException e) {
          /* Try the alternate input preset. */
        } finally {
          if (mic != null && recorder != mic) mic.release();
        }
      }
      return "unavailable";
    }
  }

  private static float[] decode(String s) {
    FloatBuffer b =
        ByteBuffer.wrap(Base64.decode(s, Base64.NO_WRAP))
            .order(ByteOrder.LITTLE_ENDIAN)
            .asFloatBuffer();
    float[] f = new float[b.remaining()];
    b.get(f);
    return f;
  }

  private static String encode(float[] v) {
    ByteBuffer b = ByteBuffer.allocate(v.length * 4).order(ByteOrder.LITTLE_ENDIAN);
    b.asFloatBuffer().put(v);
    return Base64.encodeToString(b.array(), Base64.NO_WRAP);
  }

  private static String problem(Throwable e) {
    String s = e.toString();
    return s.substring(0, Math.min(320, s.length()));
  }

  private static final class TimelineEvent extends Event<TimelineEvent> {
    private final String payload;

    TimelineEvent(int surfaceId, int viewId, String payload) {
      super(surfaceId, viewId);
      this.payload = payload;
    }

    @Override
    public String getEventName() {
      return "topVoiceTimeline";
    }

    @Override
    public boolean canCoalesce() {
      return false;
    }

    @Override
    protected WritableMap getEventData() {
      WritableMap data = Arguments.createMap();
      data.putString("payload", payload);
      return data;
    }
  }

  private record Spec(
      String id, String label, String file, long size, String sha, String url, int mb) {}

  private static final long MAX_DOWNLOAD = 160L * 1024 * 1024;
  private static final String SPEAKER_RELEASE =
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/";
  private static final Spec VAD =
      new Spec(
          "vad",
          "Silero VAD",
          "silero_vad.onnx",
          643_854L,
          "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
          "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
          1);
  private static final Spec LIVE =
      new Spec(
          "live",
          "NPU live",
          "live.onnx",
          -1L,
          "3b91fbb74242cee4bdcfd7de883ef32838849401087647262efd9070b4f2bd90",
          null,
          0);
  private static final Map<String, Spec> MODELS = new LinkedHashMap<>();

  static {
    MODELS.put(
        "base",
        new Spec(
            "base",
            "ERes2Net Base",
            "speaker.onnx",
            39_593_762L,
            "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498",
            SPEAKER_RELEASE + "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
            38));
    MODELS.put(
        "v2",
        new Spec(
            "v2",
            "ERes2Net V2",
            "speaker-v2.onnx",
            71_441_527L,
            "eda0bf86422a9725a3523d5a1d3d75dedf340664e0ba65cfc1c7b2a78b6cf0b5",
            SPEAKER_RELEASE + "3dspeaker_speech_eres2netv2_sv_zh-cn_16k-common.onnx",
            68));
    MODELS.put(
        "large",
        new Spec(
            "large",
            "ERes2Net Large",
            "speaker-large.onnx",
            116_058_711L,
            "5d2456a101e8d9e785027c8af5ece72ccdef0bd8c1946388cb4391a6b62b2a2a",
            SPEAKER_RELEASE + "3dspeaker_speech_eres2net_large_sv_zh-cn_3dspeaker_16k.onnx",
            111));
  }

  public final class Engine {
    @JavascriptInterface
    public void publishTimeline(String payload) {
      if (disposed || payload.length() > 65536) return;
      post(
          () -> {
            if (disposed || !isAttachedToWindow()) return;
            var dispatcher = UIManagerHelper.getEventDispatcherForReactTag(context, getId());
            if (dispatcher != null)
              dispatcher.dispatchEvent(
                  new TimelineEvent(
                      UIManagerHelper.getSurfaceId(VoiceTimelineView.this), getId(), payload));
          });
    }

    @JavascriptInterface
    public String saveTimeline(String data) {
      if (!foreground || disposed || data.length() > 65536) return "";
      try {
        Path downloads =
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).toPath();
        String name = "VoiceTimeline-" + System.currentTimeMillis() + ".json";
        Files.write(
            downloads.resolve(name),
            data.getBytes(java.nio.charset.StandardCharsets.UTF_8),
            StandardOpenOption.CREATE_NEW);
        return name;
      } catch (IOException | SecurityException e) {
        return "";
      }
    }

    @JavascriptInterface
    public String startMic(int id, int frames) {
      return beginCapture(id, frames);
    }

    @JavascriptInterface
    public void stopMic(int id) {
      synchronized (micLock) {
        if (id == recordingId) stopCapture();
      }
    }

    @JavascriptInterface
    public String desertAntStatus() {
      return desertAnt.modelDownloadStatusJson();
    }

    @JavascriptInterface
    public void setProfile(String base64) {
      if (base64 == null || base64.isEmpty()) {
        desertAnt.setProfile(null);
        return;
      }
      try {
        float[] vec = decode(base64);
        desertAnt.setProfile(vec.length >= 64 && vec.length <= 2048 ? vec : null);
      } catch (IllegalArgumentException e) {
        desertAnt.setProfile(null);
      }
    }

    @JavascriptInterface
    public void finalizeRecording(int frameCount) {
      if (frameCount <= 0) {
        desertAnt.clearRecording();
        return;
      }
      short[][] snapshot;
      synchronized (captureBufferLock) {
        int count = Math.min(frameCount, capturedFrames.size());
        snapshot = new short[count][];
        for (int i = 0; i < count; i++) snapshot[i] = capturedFrames.get(i);
      }
      if (snapshot.length == 0) {
        desertAnt.clearRecording();
        return;
      }
      float[] pcm = new float[snapshot.length * 1600];
      for (int i = 0; i < snapshot.length; i++) {
        short[] frame = snapshot[i];
        int offset = i * 1600;
        for (int j = 0; j < frame.length; j++) pcm[offset + j] = frame[j] / 32768f;
      }
      desertAnt.setRecording(pcm, snapshot.length);
    }

    @JavascriptInterface
    public void clearRecording() {
      synchronized (captureBufferLock) {
        capturedFrames.clear();
      }
      desertAnt.clearRecording();
    }

    @JavascriptInterface
    public boolean runChain(String spec) {
      DesertAntAudioLab.ChainRequest req = DesertAntAudioLab.parseChainRequest(spec);
      if (req == null) return false;
      return desertAnt.runChain(
          req,
          this::embedDirect,
          json ->
              post(
                  () -> {
                    if (!disposed) {
                      evaluateJavascript(
                          "window.onDesertAntEvent?.(" + JSONObject.quote(json) + ")", null);
                    }
                  }));
    }

    @JavascriptInterface
    public void cancelChain() {
      desertAnt.cancelChain();
    }

    @JavascriptInterface
    public boolean playNative(
        String sourceId, boolean useClear, int startFrame, int endFrame, String mask) {
      if (sourceId == null || !sourceId.matches("[a-z-]{1,24}")) return false;
      if (mask != null && !mask.isEmpty() && !mask.matches("[01]{1,300}")) return false;
      return desertAnt.playAudio(
          sourceId,
          useClear,
          startFrame,
          endFrame,
          mask,
          (id, frameIndex, ended) ->
              post(
                  () -> {
                    if (!disposed) {
                      evaluateJavascript(
                          "window.onNativePlayback?.("
                              + JSONObject.quote(id)
                              + ","
                              + frameIndex
                              + ","
                              + ended
                              + ")",
                          null);
                    }
                  }));
    }

    @JavascriptInterface
    public void stopNativePlayback() {
      desertAnt.stopPlayback();
    }

    synchronized float[] embedDirect(float[] f) {
      if (!loaded || cpu == null) return null;
      try {
        if (activeModelId.equals("base") && htp != null && f.length == 4000) {
          try {
            return compute(htp, f);
          } catch (Exception | LinkageError e) {
            fallback(e);
            return compute(cpu, f);
          }
        }
        return compute(cpu, f);
      } catch (Exception e) {
        return null;
      }
    }

    private OrtEnvironment env;
    private OrtSession vad, cpu, htp;
    private float[] h = new float[128], c = new float[128];
    private float[] probeSample;
    private String details = "";
    private String activeModelId = "base";
    private boolean loaded = false;
    private final AtomicBoolean switching = new AtomicBoolean();

    private File privateDir() {
      return new File(context.getFilesDir(), "speaker-gate");
    }

    private File find(Spec spec) {
      File[] dirs = {
        privateDir(),
        new File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "VoiceLabF8")
      };
      for (File dir : dirs) {
        File f = new File(dir, spec.file());
        if (f.isFile() && (spec.size() < 0 || f.length() == spec.size())) return f;
      }
      return null;
    }

    private static String sha256(File file) throws Exception {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      try (InputStream in = new FileInputStream(file)) {
        byte[] buffer = new byte[65536];
        int n;
        while ((n = in.read(buffer)) != -1) md.update(buffer, 0, n);
      }
      return String.format(Locale.ROOT, "%064x", new java.math.BigInteger(1, md.digest()));
    }

    private File download(Spec spec, Consumer<String> status) throws Exception {
      File dir = privateDir();
      if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create model folder");
      File part = new File(dir, spec.file() + ".partial"), out = new File(dir, spec.file());
      HttpURLConnection http = (HttpURLConnection) new URL(spec.url()).openConnection();
      http.setInstanceFollowRedirects(true);
      http.setRequestProperty("User-Agent", "T3Code");
      http.setConnectTimeout(15000);
      http.setReadTimeout(60000);
      try {
        if (http.getResponseCode() != 200) throw new IOException("HTTP " + http.getResponseCode());
        long length = http.getContentLengthLong();
        if (length > MAX_DOWNLOAD || (length > 0 && length != spec.size()))
          throw new IOException("Unexpected model size");
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long total = 0;
        int shown = -1;
        try (InputStream in = http.getInputStream();
            OutputStream os = new FileOutputStream(part)) {
          byte[] buffer = new byte[65536];
          int n;
          while ((n = in.read(buffer)) != -1) {
            total += n;
            if (total > MAX_DOWNLOAD || total > spec.size()) throw new IOException("Model too big");
            md.update(buffer, 0, n);
            os.write(buffer, 0, n);
            int pct = (int) (total * 100 / spec.size()) / 5 * 5;
            if (status != null && pct != shown) {
              shown = pct;
              status.accept("מוריד " + spec.label() + " · " + pct + "%");
            }
          }
        }
        String actual =
            String.format(Locale.ROOT, "%064x", new java.math.BigInteger(1, md.digest()));
        if (total != spec.size() || !actual.equals(spec.sha()))
          throw new IOException("Model checksum mismatch");
        try {
          Files.move(
              part.toPath(),
              out.toPath(),
              StandardCopyOption.REPLACE_EXISTING,
              StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException ignored) {
          Files.move(part.toPath(), out.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
        return out;
      } finally {
        http.disconnect();
        Files.deleteIfExists(part.toPath());
      }
    }

    private File ensure(Spec spec, Consumer<String> status) throws Exception {
      File f = find(spec);
      if (f == null) {
        if (spec.url() == null) throw new IOException("Missing " + spec.file());
        return download(spec, status);
      }
      if (!sha256(f).equals(spec.sha())) throw new IOException("Model checksum mismatch");
      return f;
    }

    private OrtSession session(Spec spec, OrtSession.SessionOptions opts) throws Exception {
      return env.createSession(ensure(spec, null).getAbsolutePath(), opts);
    }

    private OnnxTensor tensor(float[] f, long... dims) throws Exception {
      return OnnxTensor.createTensor(env, FloatBuffer.wrap(f), dims);
    }

    private float[] result(OrtSession.Result r, String name) {
      FloatBuffer fb = ((OnnxTensor) r.get(name).get()).getFloatBuffer();
      float[] out = new float[fb.remaining()];
      fb.get(out);
      return out;
    }

    private float[] compute(OrtSession model, float[] f) throws Exception {
      String inputName = model.getInputNames().stream().findFirst().orElse("x");
      String outputName = model.getOutputNames().stream().findFirst().orElse("embedding");
      try (OnnxTensor x = tensor(f, 1, f.length / 80, 80);
          OrtSession.Result out = model.run(Collections.singletonMap(inputName, x))) {
        float[] v = result(out, outputName);
        if (v.length < 64 || v.length > 2048) throw new IOException("Bad embedding size");
        return v;
      }
    }

    private JSONObject models() {
      JSONObject all = new JSONObject();
      try {
        for (Spec spec : MODELS.values())
          all.put(
              spec.id(),
              new JSONObject()
                  .put("cached", find(spec) != null)
                  .put("npu", spec.id().equals("base") && find(LIVE) != null)
                  .put("mb", spec.mb()));
      } catch (JSONException ignored) {
      }
      return all;
    }

    private void modelEvent(JSONObject event) {
      String json = event.toString();
      post(
          () -> {
            if (!disposed)
              evaluateJavascript("window.onModelEvent?.(" + JSONObject.quote(json) + ")", null);
          });
    }

    private void modelEvent(String type, String id, String message) {
      try {
        modelEvent(new JSONObject().put("type", type).put("modelId", id).put("message", message));
      } catch (JSONException ignored) {
      }
    }

    @JavascriptInterface
    public String modelCatalog() {
      try {
        return new JSONObject().put("active", activeModelId).put("models", models()).toString();
      } catch (JSONException e) {
        return "{}";
      }
    }

    @JavascriptInterface
    public void selectModel(String modelId) {
      Spec spec = modelId == null ? null : MODELS.get(modelId);
      if (spec == null || disposed) return;
      if (!switching.compareAndSet(false, true)) {
        modelEvent("modelError", modelId, "מעבר מודל כבר מתבצע");
        return;
      }
      new Thread(
              () -> {
                try {
                  switchModel(spec);
                } catch (Throwable e) {
                  modelEvent("modelError", spec.id(), problem(e));
                } finally {
                  switching.set(false);
                }
              },
              "Select speaker model")
          .start();
    }

    private void switchModel(Spec spec) throws Exception {
      Consumer<String> status = message -> modelEvent("modelStatus", spec.id(), message);
      status.accept("בודק " + spec.label() + "…");
      File file = ensure(spec, status);
      status.accept("טוען " + spec.label() + "…");
      synchronized (this) {
        if (!loaded || disposed) throw new IllegalStateException("המנוע עדיין לא מוכן");
        OrtSession next;
        try (OrtSession.SessionOptions so = new OrtSession.SessionOptions()) {
          so.setIntraOpNumThreads(2);
          next = env.createSession(file.getAbsolutePath(), so);
        }
        OrtSession old = cpu;
        cpu = next;
        activeModelId = spec.id();
        if (old != null) old.close();
        if (htp != null) {
          htp.close();
          htp = null;
        }
        if (spec.id().equals("base")) {
          try {
            prepareNpu(probeSample);
          } catch (Exception | LinkageError e) {
            fallback(e);
          }
        } else {
          details = spec.label() + " · CPU";
        }
        File dir = privateDir();
        if (dir.isDirectory() || dir.mkdirs())
          Files.write(
              new File(dir, "timeline-model").toPath(),
              spec.id().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        modelEvent(
            new JSONObject()
                .put("type", "modelReady")
                .put("modelId", spec.id())
                .put("npu", htp != null)
                .put("models", models())
                .put("info", details));
      }
    }

    private String savedModelId() {
      try {
        String id =
            new String(
                    Files.readAllBytes(new File(privateDir(), "timeline-model").toPath()),
                    java.nio.charset.StandardCharsets.UTF_8)
                .trim();
        Spec spec = MODELS.get(id);
        return spec != null && find(spec) != null ? id : "base";
      } catch (IOException e) {
        return "base";
      }
    }

    private void prepareNpu(float[] sample) throws Exception {
      String dir = context.getApplicationInfo().nativeLibraryDir;
      Os.setenv(
          "ADSP_LIBRARY_PATH",
          dir + ";/vendor/lib/rfsa/adsp;/vendor/dsp;/system/lib/rfsa/adsp;/dsp",
          true);
      try {
        env.registerExecutionProviderLibrary(
            "QNNExecutionProvider", dir + "/libonnxruntime_providers_qnn.so");
      } catch (OrtException e) {
        if (env.getEpDevices().stream()
            .noneMatch(d -> d.getEpName().equals("QNNExecutionProvider"))) throw e;
      }
      List<OrtEpDevice> choices = new ArrayList<>();
      for (OrtEpDevice d : env.getEpDevices()) {
        if (d.getEpName().equals("QNNExecutionProvider")
            && d.getDevice().getType() == OrtHardwareDevice.OrtHardwareDeviceType.NPU)
          choices.add(d);
      }
      if (choices.isEmpty()) throw new Exception("QNN NPU unavailable");
      Map<String, String> opts = new HashMap<>();
      opts.put("backend_path", dir + "/libQnnHtp.so");
      opts.put("enable_htp_fp16_precision", "1");
      try (OrtSession.SessionOptions so = new OrtSession.SessionOptions()) {
        so.setIntraOpNumThreads(2);
        so.enableProfiling(context.getCacheDir().getPath() + "/voice-" + System.nanoTime());
        so.addExecutionProvider(Collections.singletonList(choices.get(0)), opts);
        htp = session(LIVE, so);
      }
      float[] a = compute(cpu, sample), b = compute(htp, sample);
      if (a.length != b.length) throw new Exception("HTP embedding size mismatch");
      double x = 0, y = 0, z = 0;
      for (int i = 0; i < a.length; i++) {
        x += a[i] * b[i];
        y += a[i] * a[i];
        z += b[i] * b[i];
      }
      double corr = x / Math.sqrt(y * z);
      Path file = Paths.get(htp.endProfiling());
      int hits = 0;
      try {
        JSONArray events = new JSONArray(new String(Files.readAllBytes(file), "UTF-8"));
        for (int i = 0; i < events.length(); i++) {
          JSONObject args = events.getJSONObject(i).optJSONObject("args");
          if (args != null && "QNNExecutionProvider".equals(args.optString("provider"))) hits++;
        }
      } finally {
        Files.deleteIfExists(file);
      }
      if (hits == 0 || !(corr > .97))
        throw new Exception("HTP verification failed: " + hits + ", " + corr);
      details =
          "QNN HTP · "
              + hits
              + " kernels · cosine "
              + String.format(Locale.US, "%.5f", corr)
              + "\n500 ms speaker: NPU + CPU · VAD / enrollment / other lengths: CPU";
    }

    private void fallback(Throwable e) {
      details = problem(e);
      if (htp != null) {
        try {
          htp.close();
        } catch (Exception ignored) {
        }
        htp = null;
      }
    }

    @JavascriptInterface
    public synchronized String init(String probe) {
      try {
        if (disposed) throw new IllegalStateException("View closed");
        if (!loaded) {
          env = OrtEnvironment.getEnvironment();
          probeSample = decode(probe);
          activeModelId = savedModelId();
          try (OrtSession.SessionOptions so = new OrtSession.SessionOptions()) {
            so.setIntraOpNumThreads(2);
            vad = session(VAD, so);
            try {
              cpu = session(MODELS.get(activeModelId), so);
            } catch (Exception e) {
              if (activeModelId.equals("base")) throw e;
              activeModelId = "base";
              cpu = session(MODELS.get("base"), so);
            }
          }
          if (activeModelId.equals("base")) {
            try {
              prepareNpu(probeSample);
            } catch (Exception | LinkageError e) {
              fallback(e);
            }
          } else {
            details = MODELS.get(activeModelId).label() + " · CPU";
          }
          loaded = true;
        }
        return "{\"ready\":true,\"npu\":"
            + (htp != null)
            + ",\"modelId\":"
            + JSONObject.quote(activeModelId)
            + ",\"models\":"
            + models()
            + ",\"info\":"
            + JSONObject.quote(details)
            + "}";
      } catch (Throwable e) {
        close();
        return "{\"ready\":false,\"info\":" + JSONObject.quote(problem(e)) + "}";
      }
    }

    @JavascriptInterface
    public synchronized void resetVad() {
      Arrays.fill(h, 0);
      Arrays.fill(c, 0);
    }

    @JavascriptInterface
    public synchronized double vad(String data) {
      try (OnnxTensor x = tensor(decode(data), 1, 512);
          OnnxTensor th = tensor(h, 2, 1, 64);
          OnnxTensor tc = tensor(c, 2, 1, 64)) {
        Map<String, OnnxTensor> feed = new HashMap<>();
        feed.put("x", x);
        feed.put("h", th);
        feed.put("c", tc);
        try (OrtSession.Result out = vad.run(feed)) {
          h = result(out, "new_h");
          c = result(out, "new_c");
          return result(out, "prob")[0];
        }
      } catch (Exception e) {
        return -1;
      }
    }

    @JavascriptInterface
    public synchronized String embed(String data) {
      try {
        float[] f = decode(data), v;
        String flag = "";
        if (activeModelId.equals("base") && htp != null && f.length == 4000) {
          try {
            v = compute(htp, f);
          } catch (Exception | LinkageError e) {
            fallback(e);
            v = compute(cpu, f);
            flag = ",\"fallback\":" + JSONObject.quote(details);
          }
        } else v = compute(cpu, f);
        return "{\"data\":\"" + encode(v) + "\"" + flag + "}";
      } catch (Exception e) {
        return "{\"error\":" + JSONObject.quote(problem(e)) + "}";
      }
    }

    synchronized void close() {
      loaded = false;
      for (OrtSession s : new OrtSession[] {vad, cpu, htp})
        if (s != null)
          try {
            s.close();
          } catch (Exception ignored) {
          }
      vad = cpu = htp = null;
    }
  }
}
