package com.t3tools.t3code.plus.control

import android.view.View
import android.view.ViewGroup
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

fun <T : View> T.padForSystemBars(
    top: Boolean = true,
    bottom: Boolean = true,
    animateIme: Boolean = false,
): T {
    val l = paddingLeft
    val t = paddingTop
    val r = paddingRight
    val b = paddingBottom
    (this as? ViewGroup)?.clipToPadding = false
    ViewCompat.setOnApplyWindowInsetsListener(this) { v, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        v.setPadding(
            l + bars.left,
            t + if (top) bars.top else 0,
            r + bars.right,
            b + if (bottom) maxOf(bars.bottom, ime) else 0,
        )
        // A WebView inside would leave the same room a second time.
        if (top && bottom) WindowInsetsCompat.CONSUMED else insets
    }
    if (animateIme && bottom) {
        ViewCompat.setWindowInsetsAnimationCallback(
            this,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>,
                ): WindowInsetsCompat {
                    val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                    setPadding(
                        l + bars.left,
                        t + if (top) bars.top else 0,
                        r + bars.right,
                        b + maxOf(bars.bottom, ime),
                    )
                    return insets
                }
            },
        )
    } else {
        ViewCompat.setWindowInsetsAnimationCallback(this, null)
    }
    ViewCompat.requestApplyInsets(this)
    return this
}
