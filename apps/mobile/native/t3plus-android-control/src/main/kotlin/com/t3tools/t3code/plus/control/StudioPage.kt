package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebView
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.UIManagerHelper
import com.t3tools.t3code.plus.control.sound.SoundDoor
import com.t3tools.t3code.plus.control.webview.BbWebViewHost

/** The page in the app's studio screen, and its lines to the phone's sound and files. Main thread only. */
internal class StudioPage(private val context: ReactApplicationContext, private val modelsOnly: Boolean = false) {
    private var tag = 0
    private var open: WebView? = null

    /** Only a page that loads after this sees the lines. */
    fun attach(tag: Int) {
        val web = checkNotNull(find(tag)) { "The studio screen has no page" }
        if (web === open) return
        close()
        this.tag = tag
        open = web
        SoundDoor.attach(web, modelsOnly)
        if (modelsOnly) return
        BbWebViewHost.addBridgeListener(web, EntryPages.ORIGIN) { message, _, reply ->
            BbBridgeCoordinator.onBridgeMessage(context.currentActivity ?: context, message, reply)
        }
    }

    fun closeIfGone() {
        if (open != null && find(tag) !== open) close()
    }

    /** A recording goes on without the page, and the next page joins it. */
    fun close() {
        val web = open ?: return
        open = null
        SoundDoor.detach(web)
        if (!modelsOnly) BbWebViewHost.detach(web)
    }

    /** react-native-webview keeps its WebView as the only child of the view that React knows. */
    private fun find(tag: Int): WebView? {
        val view = UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag)
        return (view as? ViewGroup)?.getChildAt(0) as? WebView
    }

    companion object {
        /** Opens Sound in the app's studio screen. */
        fun soundIntent(context: Context): Intent = Intent(Intent.ACTION_VIEW, Uri.parse("t3code://studio/sound"))
            .setClassName(context.packageName, "${context.packageName}.MainActivity")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
