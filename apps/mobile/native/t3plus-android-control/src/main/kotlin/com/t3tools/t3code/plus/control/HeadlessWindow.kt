package com.t3tools.t3code.plus.control

import android.app.Presentation
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.Display
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inspector.WindowInspector
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentController
import androidx.fragment.app.FragmentHostCallback
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

/**
 * A second T3Code+ window for agents, on a display that only this app can see, so they can look at a
 * screen without taking over the phone. Runs on the main thread (BridgeDispatcher's scope).
 *
 * It is a Presentation because Android refuses an app's own activity on its own private display
 * without the signature permission ACTIVITY_EMBEDDING (ActivityTaskSupervisor). A Presentation needs
 * no permission there, and opens while the app is in the background.
 *
 * The window shares the process, the JavaScript and the app state with the real one. It takes the
 * phone's own size and density because React Native keeps one set of window dimensions per process.
 */
internal object HeadlessWindow {
    private const val FIRST_FRAME_MS = 5_000L
    /** Long enough for a transition and the first rows; a picture can always be taken again. */
    private const val SETTLE_MS = 1_200L
    /** A forgotten window would keep drawing and use the battery. */
    private const val IDLE_MS = 3 * 60_000L
    private const val JPEG_QUALITY = 85
    private const val MAX_NODES = 120
    private const val MAX_LABEL_CHARS = 200

    private class Session(val width: Int, val height: Int, val reader: ImageReader, val display: VirtualDisplay) {
        var root: HeadlessRoot? = null
        val firstFrame = CompletableDeferred<Unit>()
        var frame: Image? = null
        var idle: Job? = null
    }

    private var session: Session? = null

    suspend fun handle(appCtx: Context, action: String, params: JSONObject): JSONObject = when (action) {
        "open" -> open(appCtx, params.optString("path").ifEmpty { "/" })
        "screenshot" -> screenshot(live())
        "tap" -> touch(live(), point(params, "xPct", "yPct"), null)
        "swipe" -> touch(live(), point(params, "x1Pct", "y1Pct"), point(params, "x2Pct", "y2Pct"))
        "ui_tree" -> uiTree(live())
        "click_text" -> clickText(live(), params.optString("text").trim())
        "type_text" -> typeText(live(), params.optString("text"))
        "back" -> back(live())
        "close" -> JSONObject().put("closed", session != null).also { close() }
        else -> throw IllegalArgumentException("Unknown headlessWindow action \"$action\"")
    }

    private fun live(): Session {
        val current = checkNotNull(session) { "No headless window is open. Open one with action open" }
        touchIdle(current)
        return current
    }

    private suspend fun open(appCtx: Context, path: String): JSONObject {
        val opened = session?.also { it.root?.show(path) } ?: start(appCtx, path)
        touchIdle(opened)
        withTimeoutOrNull(FIRST_FRAME_MS) { opened.firstFrame.await() }
        delay(SETTLE_MS)
        check(session === opened) { "The headless window closed while it was opening" }
        return JSONObject().put("open", true).put("path", path).put("width", opened.width).put("height", opened.height)
    }

    private fun start(appCtx: Context, path: String): Session {
        val react = (appCtx.applicationContext as ReactApplication).reactHost
        val context = react?.currentReactContext
        // react-native-screens takes its theme and header from T3Code+'s activity, which can be in the background.
        val activity = context?.currentActivity as? FragmentActivity
        check(react != null && context != null && activity != null && !activity.isDestroyed) {
            "T3Code+ has no window on the phone. Open it once, then try again; it can stay in the background"
        }
        val displays = requireNotNull(appCtx.getSystemService(DisplayManager::class.java))
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        // One image is on show here, one is being read, and one is free for the next frame.
        val reader = ImageReader.newInstance(metrics.widthPixels, metrics.heightPixels, PixelFormat.RGBA_8888, 3)
        val display = displays.createVirtualDisplay(
            "T3Code+ headless",
            metrics.widthPixels,
            metrics.heightPixels,
            activity.resources.configuration.densityDpi,
            reader.surface,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY,
        )
        val next = Session(metrics.widthPixels, metrics.heightPixels, reader, display)
        reader.setOnImageAvailableListener({
            val image = it.acquireLatestImage() ?: return@setOnImageAvailableListener
            next.frame?.close()
            next.frame = image
            next.firstFrame.complete(Unit)
        }, Handler(Looper.getMainLooper()))
        session = next
        try {
            val root = HeadlessRoot(activity, context, display.display) { if (session === next) close() }
            next.root = root
            root.start(react, path)
        } catch (error: Throwable) {
            close()
            throw error
        }
        return next
    }

    private suspend fun screenshot(current: Session): JSONObject {
        val image = checkNotNull(current.frame) {
            "The headless window has not drawn yet. Android stops drawing it while the phone's screen is off"
        }
        val plane = image.planes[0]
        // A row can be padded, so the bitmap is as wide as the buffer and then cut.
        val padded = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, image.height, Bitmap.Config.ARGB_8888)
        plane.buffer.rewind()
        padded.copyPixelsFromBuffer(plane.buffer)
        val jpeg = withContext(Dispatchers.Default) {
            val picture = Bitmap.createBitmap(padded, 0, 0, current.width, current.height)
            ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }.toByteArray()
        }
        return JSONObject()
            .put("width", current.width)
            .put("height", current.height)
            .put("mimeType", "image/jpeg")
            .put("data", Base64.encodeToString(jpeg, Base64.NO_WRAP))
    }

    private fun point(params: JSONObject, x: String, y: String): Pair<Float, Float> {
        val pair = params.optDouble(x) to params.optDouble(y)
        require(pair.first in 0.0..100.0 && pair.second in 0.0..100.0) { "$x and $y must be from 0 to 100" }
        return pair.first.toFloat() / 100 to pair.second.toFloat() / 100
    }

    /** Touches go straight to this window's views, so they can never land on what the person is using. */
    private suspend fun touch(current: Session, from: Pair<Float, Float>, to: Pair<Float, Float>?): JSONObject {
        val startX = from.first * current.width
        val startY = from.second * current.height
        val at = IntArray(2)
        // As on a phone, an open menu takes every touch, and one outside it closes it.
        val view = checkNotNull(current.root).windows().last {
            it.getLocationOnScreen(at)
            it.takesFocus() || (startX - at[0] in 0f..it.width.toFloat() && startY - at[1] in 0f..it.height.toFloat())
        }
        view.getLocationOnScreen(at)
        val inside = startX - at[0] in 0f..view.width.toFloat() && startY - at[1] in 0f..view.height.toFloat()
        val downAt = SystemClock.uptimeMillis()
        fun send(type: Int, part: Float) {
            val end = to ?: from
            val event = MotionEvent.obtain(
                downAt,
                SystemClock.uptimeMillis(),
                type,
                startX + (end.first - from.first) * part * current.width - at[0],
                startY + (end.second - from.second) * part * current.height - at[1],
                0,
            )
            view.dispatchTouchEvent(event)
            event.recycle()
        }
        if (!inside) {
            send(MotionEvent.ACTION_OUTSIDE, 0f)
            delay(SETTLE_MS)
            return JSONObject().put("performed", true).put("closed", "menu")
        }
        val dialogs = dialogsOnPhone()
        send(MotionEvent.ACTION_DOWN, 0f)
        val steps = if (to == null) 1 else 20
        for (step in 1..steps) {
            delay(16)
            if (to != null) send(MotionEvent.ACTION_MOVE, step / steps.toFloat())
        }
        send(MotionEvent.ACTION_UP, 1f)
        delay(SETTLE_MS)
        val reply = JSONObject().put("performed", true)
        if (dialogsOnPhone() > dialogs) reply.put("note", "This opened a dialog on the phone's own screen. Only the user can answer it there")
        return reply
    }

    /** Android opens an app's dialogs with its activity, so one that is asked for here appears there. */
    private fun dialogsOnPhone() = WindowInspector.getGlobalWindowViews().count {
        it.display?.displayId == Display.DEFAULT_DISPLAY &&
            (it.layoutParams as? WindowManager.LayoutParams)?.type == WindowManager.LayoutParams.TYPE_APPLICATION
    }

    private fun uiTree(current: Session): JSONObject {
        val shown = HeadlessNodes.read(checkNotNull(current.root).windows())
        val rows = JSONArray()
        for (node in shown.take(MAX_NODES)) {
            rows.put(
                JSONObject()
                    .put("text", node.label?.take(MAX_LABEL_CHARS) ?: "")
                    .put("clickable", node.clickable)
                    .put("editable", node.setText != null)
                    .put("xPct", percent(node.bounds.exactCenterX(), current.width))
                    .put("yPct", percent(node.bounds.exactCenterY(), current.height)),
            )
        }
        return JSONObject().put("nodes", rows).put("omitted", shown.size - rows.length())
    }

    private fun percent(pixels: Float, of: Int) = (pixels / of * 1000).roundToInt() / 10.0

    private suspend fun clickText(current: Session, text: String): JSONObject {
        require(text.isNotEmpty()) { "click_text requires \"text\"" }
        // The newest window is on top, so an open menu wins over the same words under it.
        val found = HeadlessNodes.read(checkNotNull(current.root).windows().asReversed())
            .filter { it.label?.contains(text, ignoreCase = true) == true }
        val target = found.maxByOrNull { (if (it.label.equals(text, ignoreCase = true)) 2 else 0) + (if (it.clickable) 1 else 0) }
            ?: return failed("not_found")
        return touch(
            current,
            target.bounds.exactCenterX() / current.width to target.bounds.exactCenterY() / current.height,
            null,
        )
    }

    /** Replaces the text of the field that was tapped last, or of the only field on the screen. */
    private suspend fun typeText(current: Session, text: String): JSONObject {
        val fields = HeadlessNodes.read(checkNotNull(current.root).windows()).filter { it.setText != null }
        val target = fields.firstOrNull { it.focused }
            ?: fields.singleOrNull()
            ?: return failed(if (fields.isEmpty()) "no_editable_field" else "tap_a_field_first")
        val typed = target.setText?.invoke(text) == true
        delay(SETTLE_MS)
        return JSONObject().put("performed", typed)
    }

    private suspend fun back(current: Session): JSONObject {
        checkNotNull(current.root).back()
        delay(SETTLE_MS)
        return JSONObject().put("performed", true)
    }

    private fun failed(reason: String) = JSONObject().put("performed", false).put("reason", reason)

    private fun touchIdle(current: Session) {
        current.idle?.cancel()
        current.idle = BridgeDispatcher.scope.launch {
            delay(IDLE_MS)
            if (session === current) close()
        }
    }

    private fun close() {
        val current = session ?: return
        session = null
        current.idle?.cancel()
        current.root?.stop()
        current.reader.setOnImageAvailableListener(null, null)
        current.display.release()
        current.frame?.close()
        current.frame = null
        current.reader.close()
    }
}

private fun View.takesFocus(): Boolean =
    ((layoutParams as? WindowManager.LayoutParams)?.flags ?: 0) and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE == 0

/** The React root of the headless window. It never becomes React Native's current activity. */
private class HeadlessRoot(
    private val activity: FragmentActivity,
    private val context: ReactContext,
    display: Display,
    private val onHostGone: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val window = Presentation(activity.applicationContext, display)
    private val displayId = display.displayId
    private var surface: ReactSurface? = null
    private var task: Int? = null
    private var attached = false

    /**
     * react-native-screens puts every screen in a fragment of the nearest fragment manager. The
     * activity's own stops with the real window and leaves new screens transparent, so this one
     * stays resumed.
     */
    private val fragments = FragmentController.createController(
        object : FragmentHostCallback<FragmentActivity>(activity, main, 0) {
            override fun onGetHost() = activity
            override fun onGetLayoutInflater(): LayoutInflater = activity.layoutInflater.cloneInContext(activity)
            override fun onFindViewById(id: Int): View? = window.findViewById(id)
            override fun onHasView() = true
        },
    )

    private val whenHostPauses = object : LifecycleEventListener {
        override fun onHostResume() = Unit
        // React Native stops drawing every root when the real window leaves the screen.
        override fun onHostPause() { main.post(::keepDrawing) }
        override fun onHostDestroy() { main.post(onHostGone) }
    }

    fun start(react: ReactHost, path: String) {
        // Never takes focus or the keyboard from the window the person is using.
        window.window?.addFlags(
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
        )
        window.setCancelable(false)
        val root = react.createSurface(activity, "T3HeadlessWindow", Bundle().apply { putString("path", path) })
        surface = root
        fragments.attachHost(null)
        attached = true
        fragments.dispatchCreate()
        fragments.supportFragmentManager.beginTransaction()
            .add(HeadlessWindowFragment().also { it.root = root.view }, "T3HeadlessWindow")
            .commitNow()
        fragments.dispatchActivityCreated()
        fragments.dispatchStart()
        fragments.dispatchResume()
        window.setContentView(requireNotNull(root.view))
        window.show()
        root.start()
        context.addLifecycleEventListener(whenHostPauses)
        // Timers also stop with the real window, unless a headless task runs.
        task = HeadlessJsTaskContext.getInstance(context)
            .startTask(HeadlessJsTaskConfig("T3HeadlessWindow", Arguments.createMap(), 0L, true))
        keepDrawing()
    }

    fun show(path: String) = tell("t3HeadlessWindowOpen", path)

    /** The window itself and the menus it opened, which Android adds as windows of their own; newest last. */
    fun windows(): List<View> = WindowInspector.getGlobalWindowViews().filter { it.isShown && it.display?.displayId == displayId }

    fun back() {
        val menu = windows().last().takeIf { it !== window.window?.decorView && it.takesFocus() }
        if (menu == null) return tell("t3HeadlessWindowBack", null)
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            menu.dispatchKeyEvent(KeyEvent(action, KeyEvent.KEYCODE_BACK))
        }
    }

    private fun tell(event: String, value: String?) {
        context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, value)
    }

    private fun keepDrawing() {
        if (surface != null && context.lifecycleState != LifecycleState.RESUMED) fabric()?.onHostResume()
    }

    private fun fabric() = UIManagerHelper.getUIManager(context, UIManagerType.FABRIC) as? LifecycleEventListener

    fun stop() {
        main.removeCallbacksAndMessages(null)
        context.removeLifecycleEventListener(whenHostPauses)
        surface?.stop()
        surface = null
        if (attached) {
            fragments.dispatchPause()
            fragments.dispatchStop()
            fragments.dispatchDestroy()
        }
        window.dismiss()
        if (context.lifecycleState != LifecycleState.RESUMED) fabric()?.onHostPause()
        task?.let { runCatching { HeadlessJsTaskContext.getInstance(context).finishTask(it) } }
        task = null
    }
}

/** Gives react-native-screens the fragment manager above: it looks for the fragment around its root. */
class HeadlessWindowFragment : Fragment() {
    internal var root: View? = null

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View? = root
}
