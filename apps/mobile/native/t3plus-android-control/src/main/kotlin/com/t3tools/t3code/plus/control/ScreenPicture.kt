package com.t3tools.t3code.plus.control

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import expo.modules.t3voicetranscription.R as VoiceR
import expo.modules.t3voicetranscription.isPasswordInputType
import java.util.ArrayDeque
import java.util.concurrent.Executors

/** Android paints protected windows black, so a picture without a single lit pixel shows nothing. */
internal fun isBlackedOut(width: Int, height: Int, pixel: (Int, Int) -> Int): Boolean {
    // The system bars stay visible around a protected app. The step is finer than a line of text.
    for (y in height / 10 until height * 9 / 10 step 6) for (x in width / 10 until width * 9 / 10 step 6) {
        if (pixel(x, y) and 0xffffff != 0) return false
    }
    return true
}

/** One picture of the screen, only when the user asked for it with a tap. */
internal object ScreenPicture {
    // Long enough for the hidden button to leave the screen.
    private const val HIDE_MS = 80L
    private const val MAX_NODES = 30_000
    private const val MAX_SEARCH_MS = 5_000L

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "t3-screen-picture") }

    /**
     * `taken` runs once the button may show again. `save` runs away from the main thread. `done` gets
     * the reason when there is no picture.
     */
    @RequiresApi(Build.VERSION_CODES.R)
    fun take(
        service: BbAccessibilityService,
        taken: () -> Unit,
        save: (Bitmap) -> Boolean,
        done: (Int?) -> Unit,
    ) {
        main.postDelayed({
            try {
                service.takeScreenshot(Display.DEFAULT_DISPLAY, worker, object : AccessibilityService.TakeScreenshotCallback {
                    override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                        main.post(taken)
                        val refusal = try {
                            keep(service, screenshot, save)
                        } catch (_: RuntimeException) {
                            VoiceR.string.t3_picture_failed
                        }
                        main.post { done(refusal) }
                    }

                    override fun onFailure(errorCode: Int) {
                        val protected = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
                            errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW
                        main.post {
                            done(if (protected) VoiceR.string.t3_picture_protected else VoiceR.string.t3_picture_failed)
                        }
                    }
                })
            } catch (_: RuntimeException) {
                done(VoiceR.string.t3_picture_failed)
            }
        }, HIDE_MS)
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun keep(
        service: BbAccessibilityService,
        screenshot: AccessibilityService.ScreenshotResult,
        save: (Bitmap) -> Boolean,
    ): Int? {
        val bitmap = screenshot.hardwareBuffer.use { buffer ->
            Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
        } ?: return VoiceR.string.t3_picture_failed
        try {
            // Until here the picture is only in memory. A screen with a password never becomes a file.
            when (showsPassword(service)) {
                true -> return VoiceR.string.t3_picture_password
                null -> return VoiceR.string.t3_picture_failed
                false -> Unit
            }
            if (isBlackedOut(bitmap.width, bitmap.height, bitmap::getPixel)) return VoiceR.string.t3_picture_protected
            return if (save(bitmap)) null else VoiceR.string.t3_picture_failed
        } finally {
            bitmap.recycle()
        }
    }

    /** Null when an app does not answer, or its screen is too large to be sure. */
    private fun showsPassword(service: BbAccessibilityService): Boolean? {
        val open = ArrayDeque<AccessibilityNodeInfo>()
        for (window in service.windows) {
            if (window.type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) continue
            val root = window.root
            if (root != null) open.addLast(root)
            else if (window.type == AccessibilityWindowInfo.TYPE_APPLICATION) return null
        }
        val until = SystemClock.elapsedRealtime() + MAX_SEARCH_MS
        var seen = 0
        while (open.isNotEmpty()) {
            val node = open.removeLast()
            val password = node.isPassword || (node.isEditable && isPasswordInputType(node.inputType))
            if (password && node.isVisibleToUser) return true
            if (++seen > MAX_NODES || SystemClock.elapsedRealtime() > until) return null
            for (index in 0 until node.childCount) {
                val child = node.getChild(index) ?: continue
                // What the user sees comes first, before long lists outside the screen.
                if (child.isVisibleToUser) open.addLast(child) else open.addFirst(child)
            }
        }
        return false
    }
}
