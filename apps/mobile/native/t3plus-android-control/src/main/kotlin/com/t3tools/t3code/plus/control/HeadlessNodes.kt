package com.t3tools.t3code.plus.control

import android.graphics.Rect
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import kotlin.math.roundToInt

/** Something on a headless window that an agent can name, read or touch. Bounds are in the display's pixels. */
internal class HeadlessNode(
    val label: String?,
    val bounds: Rect,
    val clickable: Boolean,
    val focused: Boolean,
    val setText: ((String) -> Boolean)?,
)

/**
 * Reads what a headless window shows from its views, as TalkBack would name it. The accessibility
 * service cannot: it does not see windows on a private display. Password fields are left out.
 */
internal object HeadlessNodes {
    fun read(windows: List<View>): List<HeadlessNode> = buildList {
        for (window in windows) {
            val at = IntArray(2)
            window.getLocationOnScreen(at)
            visit(window, at, null, this)
        }
    }

    /** [within] is the label of the button around this view, which already says what its own text says. */
    private fun visit(view: View, at: IntArray, within: String?, into: MutableList<HeadlessNode>) {
        if (view.visibility != View.VISIBLE || view.alpha == 0f) return
        if (view.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS) return
        var button = within
        val bounds = Rect()
        if (view.getGlobalVisibleRect(bounds) && view.importantForAccessibility != View.IMPORTANT_FOR_ACCESSIBILITY_NO) {
            bounds.offset(at[0], at[1])
            val info = view.createAccessibilityNodeInfo()
            if (info.isPassword) return
            val label = label(info.text, info.contentDescription)
            val node = HeadlessNode(
                label,
                bounds,
                info.isClickable,
                view.isFocused,
                if (info.isEditable) { text -> setText(view, text) } else null,
            )
            if (node.says(within)) into += node
            if (node.clickable && label != null) button = label
        }
        if (view is RootForTest) {
            for (node in view.semanticsOwner.getAllSemanticsNodes(mergingEnabled = true)) compose(node, at)?.let(into::add)
        }
        if (view is ViewGroup) for (index in 0 until view.childCount) visit(view.getChildAt(index), at, button, into)
    }

    private fun HeadlessNode.says(within: String?) = clickable || setText != null ||
        (label != null && within?.contains(label, ignoreCase = true) != true)

    private fun label(vararg candidates: CharSequence?) =
        candidates.firstNotNullOfOrNull { it?.toString()?.trim()?.ifEmpty { null } }

    private fun setText(view: View, text: String) = view.performAccessibilityAction(
        AccessibilityNodeInfo.ACTION_SET_TEXT,
        Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) },
    )

    private fun compose(node: SemanticsNode, at: IntArray): HeadlessNode? {
        val config = node.config
        if (SemanticsProperties.Password in config || SemanticsProperties.HideFromAccessibility in config) return null
        val area = node.boundsInWindow
        if (area.isEmpty) return null
        val setText = config.getOrNull(SemanticsActions.SetText)?.action
        val found = HeadlessNode(
            label(
                config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString(", "),
                config.getOrNull(SemanticsProperties.EditableText)?.text,
                config.getOrNull(SemanticsProperties.Text)?.joinToString(", ") { it.text },
            ),
            Rect(area.left.roundToInt(), area.top.roundToInt(), area.right.roundToInt(), area.bottom.roundToInt())
                .apply { offset(at[0], at[1]) },
            SemanticsActions.OnClick in config,
            config.getOrNull(SemanticsProperties.Focused) == true,
            setText?.let { set -> { text -> set(AnnotatedString(text)) } },
        )
        return found.takeIf { it.says(null) }
    }
}
