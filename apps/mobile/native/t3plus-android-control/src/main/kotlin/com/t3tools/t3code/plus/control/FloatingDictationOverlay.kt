package com.t3tools.t3code.plus.control

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.Toast
import com.t3tools.dictation.DictationHost
import com.t3tools.dictation.DictationService
import expo.modules.t3voicetranscription.LiveCallService
import expo.modules.t3voicetranscription.R as VoiceR
import expo.modules.t3voicetranscription.ThreadPictures
import expo.modules.t3voicetranscription.isPasswordInputType
import java.util.UUID

internal fun isSafeEditableInput(
    editable: Boolean,
    password: Boolean,
    inputType: Int,
    nodePackage: String?,
    ownPackage: String,
): Boolean =
    editable &&
        !password &&
        !isPasswordInputType(inputType) &&
        !nodePackage.isNullOrBlank() &&
        nodePackage != ownPackage

internal sealed interface PreviewPlan {
    data class Write(val text: String, val cursor: Int) : PreviewPlan
    data object Unchanged : PreviewPlan
    data object AbortFieldChanged : PreviewPlan
}

internal sealed interface CommitPlan {
    data class Write(val text: String, val cursor: Int, val inserted: String) : CommitPlan
    data object NoOp : CommitPlan
    data object FieldChangedAfterPreview : CommitPlan
}

/** Pure text composition for accessibility-backed dictation without clobbering manual edits. */
internal class AccessibilityDictationDraft(
    initialText: String,
    selectionStart: Int,
    selectionEnd: Int,
) {
    var initialText: String = initialText
        private set
    private var prefix: String = ""
    private var suffix: String = ""
    var initialCursorEnd: Int = 0
        private set
    var hasSelection: Boolean = false
        private set
    var lastWritten: String = initialText
        private set
    private var previousWritten: String? = null
    var wrotePreview: Boolean = false
        private set

    init {
        reanchor(initialText, selectionStart, selectionEnd)
    }

    private fun reanchor(text: String, selectionStart: Int, selectionEnd: Int) {
        initialText = text
        lastWritten = text
        previousWritten = null
        val valid = selectionStart in 0..text.length && selectionEnd in selectionStart..text.length
        if (valid) {
            prefix = text.substring(0, selectionStart)
            suffix = text.substring(selectionEnd)
            initialCursorEnd = selectionEnd
            hasSelection = selectionEnd > selectionStart
        } else {
            prefix = text
            suffix = ""
            initialCursorEnd = text.length
            hasSelection = false
        }
    }

    fun formatInsertion(spoken: String): String {
        if (spoken.isEmpty()) return ""
        val needsSpace = prefix.isNotEmpty() &&
            !prefix.last().isWhitespace() &&
            !spoken.first().isWhitespace() &&
            spoken.first() !in ".,!?;:)]}"
        return if (needsSpace) " $spoken" else spoken
    }

    fun compose(spoken: String): Pair<String, Int> {
        val inserted = formatInsertion(spoken)
        return (prefix + inserted + suffix) to (prefix.length + inserted.length)
    }

    fun canStillWrite(currentFieldText: String): Boolean = currentFieldText == lastWritten

    private fun matchesOwnPreview(currentFieldText: String): Boolean =
        currentFieldText == lastWritten || (wrotePreview && previousWritten != null && currentFieldText == previousWritten)

    fun planPreview(
        currentFieldText: String,
        selectionStart: Int,
        selectionEnd: Int,
        spoken: String,
    ): PreviewPlan {
        if (currentFieldText != lastWritten) {
            if (wrotePreview) {
                // Chrome/WebView and Compose can lag one tick before exposing ACTION_SET_TEXT back.
                return if (previousWritten != null && currentFieldText == previousWritten) {
                    PreviewPlan.Unchanged
                } else {
                    PreviewPlan.AbortFieldChanged
                }
            }
            // Nothing from this dictation was written yet; follow what the user typed or sent.
            reanchor(currentFieldText, selectionStart, selectionEnd)
        } else if (wrotePreview) {
            previousWritten = null
        }
        // Replacing a selection during preview would drop it until commit; wait until stop.
        if (hasSelection) return PreviewPlan.Unchanged
        val (nextText, cursor) = compose(spoken)
        return if (nextText == lastWritten) PreviewPlan.Unchanged else PreviewPlan.Write(nextText, cursor)
    }

    fun planCommit(
        currentFieldText: String,
        selectionStart: Int,
        selectionEnd: Int,
        spoken: String,
    ): CommitPlan {
        if (spoken.isBlank()) {
            return if (wrotePreview && matchesOwnPreview(currentFieldText)) {
                CommitPlan.Write(initialText, initialCursorEnd, "")
            } else {
                CommitPlan.NoOp
            }
        }
        if (!matchesOwnPreview(currentFieldText)) {
            if (wrotePreview) return CommitPlan.FieldChangedAfterPreview
            // Batch dictation (or before first preview): insert at the current cursor without erasing edits.
            reanchor(currentFieldText, selectionStart, selectionEnd)
        }
        val inserted = formatInsertion(spoken)
        val (nextText, cursor) = compose(spoken)
        return CommitPlan.Write(nextText, cursor, inserted)
    }

    fun markWritten(text: String, preview: Boolean) {
        previousWritten = if (preview) lastWritten else null
        lastWritten = text
        if (preview) wrotePreview = true
    }
}

/**
 * Floating draggable dictation bubble for T3 Plus that stays above any app and above the open
 * system keyboard (Samsung Keyboard, Gboard, etc.) without switching input methods.
 */
internal object FloatingDictationOverlay : DictationHost {
    private const val CLIP_LABEL = "T3 Dictation"
    private const val EXTRA_IS_SENSITIVE_COMPAT = "android.content.extra.IS_SENSITIVE"

    private val main = Handler(Looper.getMainLooper())
    private var service: BbAccessibilityService? = null
    private var bubbleView: BubbleView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var shownDisplayKey: String? = null
    private var ticket: String? = null
    private var recorded = false
    private var panel: Activity? = null
    private var listener: ((String, String) -> Unit)? = null
    private var pendingReceiver: ((String, String) -> Unit)? = null
    private var targetNode: AccessibilityNodeInfo? = null
    private var draft: AccessibilityDictationDraft? = null

    private var backgroundControl: LiveCallService.BackgroundControl? = null
    private var shownPictures: ThreadPictures? = null
    private var picture: ThreadPictures.Picture? = null
    private var takingPicture = false
    private val refreshRunnable = Runnable { refreshVisibility() }
    private val timeoutRunnable = Runnable { unavailable() }

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    fun onServiceConnected(connected: BbAccessibilityService) {
        runOnMain {
            service = connected
            DictationService.registerHost(this)
            LiveCallService.observeBackgroundControl { control ->
                val changed = backgroundControl !== control || shownPictures !== control?.pictures
                if (changed && ticket == null) hideBubble()
                backgroundControl = control
                refreshVisibility()
            }
        }
    }

    fun onServiceDisconnected(disconnected: BbAccessibilityService) {
        runOnMain {
            if (service !== disconnected) return@runOnMain
            LiveCallService.observeBackgroundControl(null)
            backgroundControl = null
            endSession("")
            hideBubble()
            // A picture that was on its way may never answer.
            takingPicture = false
            DictationService.registerHost(null)
            service = null
        }
    }

    fun onPreferenceChanged(context: Context) {
        runOnMain {
            if (!FloatingDictationStore.isEnabled(context) && ticket != null) endSession("")
            refreshVisibility()
        }
    }

    fun onConfigurationChanged(current: BbAccessibilityService) {
        runOnMain {
            if (service !== current) return@runOnMain
            repositionBubbleForDisplay(current)
        }
    }

    fun onAccessibilityEvent(current: BbAccessibilityService, event: AccessibilityEvent) {
        when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_FOCUSED,
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
            AccessibilityEvent.TYPE_WINDOWS_CHANGED,
            -> {
                if (service !== current) return
                main.removeCallbacks(refreshRunnable)
                main.postDelayed(refreshRunnable, 60L)
            }
        }
    }

    override fun ownsTicket(ticket: String?): Boolean =
        ticket != null && this.ticket == ticket

    override fun show(activity: Activity, hostAvailable: Boolean) {
        // Must run synchronously inside DictationActivity.onCreate before the window is added.
        runOnMain {
            val id = ticket
            if (id == null || activity.intent.getStringExtra("ticket") != id) {
                activity.finish()
                return@runOnMain
            }
            if (!hostAvailable) {
                activity.finish()
                unavailable()
                return@runOnMain
            }
            panel = activity
            activity.window.addFlags(
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            )
            activity.window.setGravity(Gravity.TOP or Gravity.START)
            activity.window.attributes = activity.window.attributes.apply {
                width = 1
                height = 1
                x = 0
                y = 0
                dimAmount = 0f
                alpha = 0f
            }
            connect(pendingReceiver)
        }
    }

    override fun close(activity: Activity) {
        runOnMain {
            if (panel === activity) endSession("")
        }
    }

    override fun listen(next: ((String, String) -> Unit)?, ticket: String?) {
        runOnMain {
            if (ticket == null) pendingReceiver = next
            if (this.ticket == null || (ticket != null && this.ticket != ticket)) return@runOnMain
            if (next != null) connect(next)
            else if (listener != null) endSession("")
        }
    }

    override fun update(id: String, phase: String, value: String) {
        runOnMain {
            if (ticket != id) return@runOnMain
            main.removeCallbacks(timeoutRunnable)
            when (phase) {
                "idle" -> endSession(value)
                "draft" -> {
                    if (applyPreview(value)) {
                        main.postDelayed(timeoutRunnable, 600_000L)
                    }
                }
                "error" -> {
                    val ctx = service
                    if (value.isBlank()) {
                        unavailable()
                    } else {
                        if (ctx != null) Toast.makeText(ctx, value, Toast.LENGTH_LONG).show()
                        endSession("")
                    }
                }
                else -> {
                    if (phase == "recording") recorded = true
                    bubbleView?.recording(active = phase == "recording", description = value)
                    main.postDelayed(timeoutRunnable, if (phase == "recording") 600_000L else 90_000L)
                }
            }
        }
    }

    override val dictating: Boolean get() = ticket != null

    override fun canStartFromAssist(): Boolean {
        val current = service ?: return false
        return ticket == null && backgroundControl == null && FloatingDictationStore.isEnabled(current) &&
            bubbleView != null
    }

    override fun startFromAssist(): Boolean {
        val current = service ?: return false
        if (ticket != null) return true
        if (!canStartFromAssist()) return false
        runOnMain { launch(current) }
        return true
    }

    /** Like the stop button. Before the first word there is nothing to finish, and after it nothing to cancel. */
    override fun stopFromAssist() {
        runOnMain {
            if (ticket == null) return@runOnMain
            val button = bubbleView?.primary
            if (button?.isEnabled == true) button.performClick() else if (!recorded) endSession("")
        }
    }

    private fun connect(next: ((String, String) -> Unit)?) {
        val id = ticket ?: return
        if (panel == null || listener != null) return
        listener = next ?: return
        listener?.invoke(id, "start")
    }

    private fun refreshVisibility() {
        val current = service ?: return
        if (ticket != null) {
            ensureBubble(current)
            repositionBubbleForDisplay(current)
            return
        }
        if (shouldShowBubble(current)) {
            ensureBubble(current)
            repositionBubbleForDisplay(current)
        } else {
            hideBubble()
        }
    }

    private fun shouldShowBubble(current: BbAccessibilityService): Boolean {
        if (isLocked(current)) return false
        if (backgroundControl != null) return FloatingDictationStore.hasThreadButton(current)
        return FloatingDictationStore.isEnabled(current) && findFocusedEditableNode(current) != null
    }

    private fun isLocked(context: Context): Boolean {
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        return keyguard?.isDeviceLocked == true || keyguard?.isKeyguardLocked == true
    }

    /** Only accepts the actively focused editable non-password field in the active app window. */
    private fun findFocusedEditableNode(current: BbAccessibilityService): AccessibilityNodeInfo? {
        val ownPackage = current.packageName
        val root = current.rootInActiveWindow ?: return null
        if (root.packageName?.toString() == ownPackage) return null
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
        val ok = isSafeEditableInput(
            editable = focused.isEditable,
            password = focused.isPassword,
            inputType = focused.inputType,
            nodePackage = focused.packageName?.toString(),
            ownPackage = ownPackage,
        )
        return if (ok) focused else null
    }

    private fun displayKeyOf(context: Context): String {
        val metrics = context.resources.displayMetrics
        return "${metrics.widthPixels}x${metrics.heightPixels}"
    }

    private fun resolvedPosition(context: Context, key: String): Pair<Int, Int> {
        val metrics = context.resources.displayMetrics
        val saved = FloatingDictationStore.loadPosition(context, key)
        val defaultX = (metrics.widthPixels - dp(context, 72)).coerceAtLeast(0)
        val defaultY = (metrics.heightPixels * 0.46f).toInt().coerceAtLeast(dp(context, 80))
        val maxX = (metrics.widthPixels - dp(context, 56)).coerceAtLeast(0)
        val maxY = (metrics.heightPixels - dp(context, 72)).coerceAtLeast(dp(context, 32))
        val x = (saved?.first ?: defaultX).coerceIn(0, maxX)
        val y = (saved?.second ?: defaultY).coerceIn(dp(context, 32), maxY)
        return x to y
    }

    private fun repositionBubbleForDisplay(current: BbAccessibilityService) {
        val view = bubbleView ?: return
        val params = layoutParams ?: return
        val key = displayKeyOf(current)
        if (key == shownDisplayKey) return
        val wm = current.getSystemService(WindowManager::class.java) ?: return
        val (x, y) = resolvedPosition(current, key)
        params.x = x
        params.y = y
        shownDisplayKey = key
        runCatching { wm.updateViewLayout(view, params) }
    }

    private fun ensureBubble(current: BbAccessibilityService) {
        if (bubbleView != null) return
        val wm = current.getSystemService(WindowManager::class.java) ?: return
        val control = backgroundControl?.takeIf { ticket == null }
        val pictures = control?.pictures?.takeIf { Build.VERSION.SDK_INT >= Build.VERSION_CODES.R }
        val view = BubbleView(current).apply {
            if (control == null) ready() else {
                recording(active = true, description = control.label)
                primary.contentDescription = control.label
                if (pictures == null) secondary.visibility = View.GONE else camera()
            }
            primary.setOnClickListener {
                if (control != null) {
                    if (backgroundControl === control) control.stop()
                } else if (ticket == null) {
                    launch(current)
                } else if (primary.isEnabled) {
                    recording(active = false, description = current.getString(VoiceR.string.t3_dictation))
                    ticket?.let { id -> listener?.invoke(id, "stop") }
                }
            }
            secondary.setOnClickListener {
                if (ticket != null) endSession("")
                else if (pictures != null) takePicture(current, pictures, System.currentTimeMillis(), held = false)
            }
        }
        val key = displayKeyOf(current)
        val (x, y) = resolvedPosition(current, key)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            this.x = x
            this.y = y
        }
        attachDrag(current, wm, view, view.primary, params)
        if (pictures != null) {
            attachDrag(
                current, wm, view, view.secondary, params,
                onHold = { since -> takePicture(current, pictures, since, held = true) },
                onHoldEnd = {
                    picture?.release(System.currentTimeMillis())
                    picture = null
                },
            )
        }
        runCatching {
            wm.addView(view, params)
            bubbleView = view
            shownPictures = control?.pictures
            layoutParams = params
            shownDisplayKey = key
        }
    }

    private fun takePicture(
        current: BbAccessibilityService,
        pictures: ThreadPictures,
        atMillis: Long,
        held: Boolean,
    ) {
        val view = bubbleView ?: return
        if (takingPicture || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        if (!pictures.hasRoom) return tell(current, VoiceR.string.t3_picture_full)
        if (isLocked(current)) return
        val next = pictures.begin(atMillis, held)
        if (held) picture = next
        takingPicture = true
        // Its window stays, because removing it would end the touch that holds the button.
        view.alpha = 0f
        ScreenPicture.take(
            current,
            taken = { view.alpha = 1f },
            save = { bitmap -> !isLocked(current) && next.save(bitmap) },
        ) { refusal ->
            view.alpha = 1f
            takingPicture = false
            if (refusal == null) view.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
            else tell(current, refusal)
        }
    }

    private fun tell(context: Context, message: Int) =
        Toast.makeText(context, message, Toast.LENGTH_LONG).show()

    private fun hideBubble() {
        val view = bubbleView ?: return
        bubbleView = null
        shownPictures = null
        picture?.release(System.currentTimeMillis())
        picture = null
        layoutParams = null
        shownDisplayKey = null
        val wm = service?.getSystemService(WindowManager::class.java) ?: return
        runCatching { wm.removeViewImmediate(view) }
    }

    private fun attachDrag(
        context: Context,
        wm: WindowManager,
        container: View,
        handle: View,
        params: WindowManager.LayoutParams,
        onHold: ((Long) -> Unit)? = null,
        onHoldEnd: () -> Unit = {},
    ) {
        var downAtMillis = 0L
        var holding = false
        val startHold = Runnable {
            holding = true
            handle.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            onHold?.invoke(downAtMillis)
        }
        val endHold = {
            main.removeCallbacks(startHold)
            if (holding) onHoldEnd()
        }
        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var dragging = false
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        handle.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    dragging = false
                    holding = false
                    downAtMillis = System.currentTimeMillis()
                    if (onHold != null) {
                        main.postDelayed(startHold, ViewConfiguration.getLongPressTimeout().toLong())
                    }
                    view.isPressed = true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (!dragging && !holding && dx * dx + dy * dy > slop * slop) {
                        dragging = true
                        main.removeCallbacks(startHold)
                        view.isPressed = false
                    }
                    if (dragging) {
                        val metrics = context.resources.displayMetrics
                        val maxX = (metrics.widthPixels - container.width.coerceAtLeast(dp(context, 56))).coerceAtLeast(0)
                        val maxY = (metrics.heightPixels - container.height.coerceAtLeast(dp(context, 56))).coerceAtLeast(0)
                        params.x = (startX + dx.toInt()).coerceIn(0, maxX)
                        params.y = (startY + dy.toInt()).coerceIn(dp(context, 24), maxY.coerceAtLeast(dp(context, 24)))
                        runCatching { wm.updateViewLayout(container, params) }
                    }
                }
                MotionEvent.ACTION_CANCEL -> {
                    view.isPressed = false
                    endHold()
                }
                MotionEvent.ACTION_UP -> {
                    view.isPressed = false
                    endHold()
                    if (holding) Unit
                    else if (dragging) {
                        val key = displayKeyOf(context)
                        shownDisplayKey = key
                        FloatingDictationStore.savePosition(context, key, params.x, params.y)
                    } else {
                        view.performClick()
                    }
                }
            }
            true
        }
    }

    private fun launch(current: BbAccessibilityService) {
        if (ticket != null || backgroundControl != null) return
        if (current.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            unavailable()
            return
        }
        val target = findFocusedEditableNode(current)
        if (target == null) {
            Toast.makeText(current, R.string.floating_dictation_no_field, Toast.LENGTH_SHORT).show()
            return
        }
        val existingText = if (target.isShowingHintText) "" else target.text?.toString().orEmpty()
        targetNode = target
        draft = AccessibilityDictationDraft(
            initialText = existingText,
            selectionStart = target.textSelectionStart,
            selectionEnd = target.textSelectionEnd,
        )
        val id = UUID.randomUUID().toString()
        ticket = id
        recorded = false
        bubbleView?.recording(active = false, description = current.getString(VoiceR.string.t3_dictation))
        main.postDelayed(timeoutRunnable, 15_000L)
        try {
            current.startActivity(DictationService.activityIntent(current, id))
        } catch (_: SecurityException) {
            unavailable()
        }
    }

    private fun applyPreview(spoken: String): Boolean {
        val current = service ?: return false
        val node = targetNode ?: return false
        val sessionDraft = draft ?: return false
        if (!node.refresh() || !isSafeEditableInput(
                node.isEditable,
                node.isPassword,
                node.inputType,
                node.packageName?.toString(),
                current.packageName,
            )
        ) {
            endSession("")
            return false
        }
        val currentText = if (node.isShowingHintText) "" else node.text?.toString().orEmpty()
        when (val plan = sessionDraft.planPreview(currentText, node.textSelectionStart, node.textSelectionEnd, spoken)) {
            is PreviewPlan.AbortFieldChanged -> {
                // Stop visibly so the user's manual edit is preserved and the mic doesn't keep recording into nowhere.
                Toast.makeText(current, R.string.floating_dictation_field_changed, Toast.LENGTH_SHORT).show()
                draft = null
                endSession("")
                return false
            }
            is PreviewPlan.Unchanged -> return true
            is PreviewPlan.Write -> {
                if (setText(node, plan.text, plan.cursor)) {
                    sessionDraft.markWritten(plan.text, preview = true)
                }
                return true
            }
        }
    }

    private fun commitOrRestore(spoken: String) {
        val current = service ?: return
        val node = targetNode ?: return
        val sessionDraft = draft ?: return
        if (!node.refresh() || !isSafeEditableInput(
                node.isEditable,
                node.isPassword,
                node.inputType,
                node.packageName?.toString(),
                current.packageName,
            )
        ) {
            if (spoken.isNotBlank()) {
                Toast.makeText(current, R.string.floating_dictation_insert_failed, Toast.LENGTH_LONG).show()
            }
            return
        }
        val currentText = if (node.isShowingHintText) "" else node.text?.toString().orEmpty()
        when (val plan = sessionDraft.planCommit(currentText, node.textSelectionStart, node.textSelectionEnd, spoken)) {
            is CommitPlan.NoOp -> return
            is CommitPlan.FieldChangedAfterPreview -> {
                Toast.makeText(current, R.string.floating_dictation_field_changed, Toast.LENGTH_SHORT).show()
                return
            }
            is CommitPlan.Write -> {
                // ACTION_SET_TEXT writes plain text; rich spans in native rich editors cannot be preserved via Accessibility.
                if (setText(node, plan.text, plan.cursor)) {
                    sessionDraft.markWritten(plan.text, preview = false)
                    return
                }
                if (spoken.isBlank()) return
                pasteFallback(current, node, plan.inserted)
            }
        }
    }

    private fun pasteFallback(ctx: Context, node: AccessibilityNodeInfo, inserted: String) {
        val clipboard = ctx.getSystemService(ClipboardManager::class.java)
        if (clipboard == null || inserted.isEmpty()) {
            Toast.makeText(ctx, R.string.floating_dictation_insert_failed, Toast.LENGTH_LONG).show()
            return
        }
        val clip = ClipData.newPlainText(CLIP_LABEL, inserted).apply {
            description.extras = PersistableBundle().apply {
                val key = if (Build.VERSION.SDK_INT >= 33) {
                    ClipDescription.EXTRA_IS_SENSITIVE
                } else {
                    EXTRA_IS_SENSITIVE_COMPAT
                }
                putBoolean(key, true)
            }
        }
        clipboard.setPrimaryClip(clip)
        val pasted = node.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        if (pasted) {
            main.postDelayed({ clearOwnedClip(clipboard) }, 300L)
        } else {
            clearOwnedClip(clipboard)
            Toast.makeText(ctx, R.string.floating_dictation_insert_failed, Toast.LENGTH_LONG).show()
        }
    }

    private fun clearOwnedClip(clipboard: ClipboardManager) {
        // Android 10+ hides primaryClipDescription from background apps, so clear directly without reading it.
        runCatching { clipboard.clearPrimaryClip() }
    }

    private fun setText(node: AccessibilityNodeInfo, text: String, cursor: Int): Boolean {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        if (ok) {
            val clamped = cursor.coerceIn(0, text.length)
            val sel = Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, clamped)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, clamped)
            }
            node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
        }
        return ok
    }

    private fun unavailable() {
        service?.let { Toast.makeText(it, VoiceR.string.t3_dictation_unavailable, Toast.LENGTH_LONG).show() }
        endSession("")
    }

    private fun endSession(result: String) {
        main.removeCallbacks(timeoutRunnable)
        val id = ticket
        ticket = null
        if (draft != null) commitOrRestore(result)
        targetNode = null
        draft = null
        if (id != null && result.isBlank()) listener?.invoke(id, "cancel")
        listener = null
        panel?.finish()
        panel = null
        if (backgroundControl != null) hideBubble() else bubbleView?.ready()
        main.removeCallbacks(refreshRunnable)
        main.postDelayed(refreshRunnable, 120L)
    }

    private fun dp(context: Context, value: Int): Int =
        (value * context.resources.displayMetrics.density + 0.5f).toInt()

    private class BubbleView(context: Context) : LinearLayout(context) {
        val secondary = ImageButton(context)
        val primary = ImageButton(context)

        init {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            clipToPadding = false
            val pad = dp(context, 4)
            setPadding(pad, pad, pad, pad)
            val secondarySize = dp(context, 44)
            val primarySize = dp(context, 52)
            secondary.setPadding(0, 0, 0, 0)
            primary.setPadding(0, 0, 0, 0)
            secondary.background = InsetDrawable(circle(context, 0xff403c50, 0xff211e30), dp(context, 4))
            secondary.elevation = dp(context, 3).toFloat()
            primary.elevation = dp(context, 6).toFloat()
            addView(secondary, secondarySize, secondarySize)
            addView(primary, primarySize, primarySize)
        }

        private fun circle(context: Context, top: Long, bottom: Long): RippleDrawable {
            val face = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(top.toInt(), bottom.toInt()),
            ).apply {
                shape = GradientDrawable.OVAL
                setStroke(dp(context, 1), 0x66ffffff)
            }
            return RippleDrawable(ColorStateList.valueOf(0x40ffffff), face, null)
        }

        fun ready() {
            secondary.visibility = View.GONE
            primary.isEnabled = true
            primary.background = circle(context, 0xff8064df, 0xff48308d)
            primary.setImageResource(VoiceR.drawable.t3_dictation_mic)
            primary.contentDescription = context.getString(VoiceR.string.t3_dictation)
        }

        fun camera() {
            secondary.setImageResource(VoiceR.drawable.t3_dictation_camera)
            secondary.contentDescription = context.getString(VoiceR.string.t3_picture_take)
        }

        fun recording(active: Boolean, description: String) {
            secondary.visibility = View.VISIBLE
            secondary.setImageResource(VoiceR.drawable.t3_dictation_cancel)
            secondary.contentDescription = context.getString(android.R.string.cancel)
            primary.isEnabled = active
            primary.background = if (active) {
                circle(context, 0xfff45468, 0xffad184b)
            } else {
                circle(context, 0xff544575, 0xff30274a)
            }
            primary.setImageResource(
                if (active) VoiceR.drawable.t3_dictation_stop else VoiceR.drawable.t3_dictation_wait,
            )
            primary.contentDescription = if (active) {
                context.getString(VoiceR.string.t3_dictation_stop)
            } else {
                description
            }
            primary.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
    }
}
