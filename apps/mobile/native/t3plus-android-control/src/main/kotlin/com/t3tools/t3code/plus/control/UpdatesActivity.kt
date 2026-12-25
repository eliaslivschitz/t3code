package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.format.DateUtils
import android.text.format.Formatter
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.ViewCompat
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollmentStore
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import com.t3tools.updates.UpdateStart
import expo.modules.updates.UpdatesController
import org.json.JSONObject
import java.io.File

class UpdatesActivity : Activity() {
    private val dark by lazy { resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES }
    private val ink get() = if (dark) 0xFFF5F6FA.toInt() else 0xFF141922.toInt()
    private val muted get() = if (dark) 0xFFB5BCCB.toInt() else 0xFF596376.toInt()
    private val accent get() = if (dark) 0xFF9AC1FF.toInt() else 0xFF215CC1.toInt()
    private val surface get() = if (dark) 0xFF1D2028.toInt() else 0xFFFFFFFF.toInt()
    private lateinit var list: LinearLayout
    private val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key?.startsWith("latest-") == true) render()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
        val root = column().apply {
            setBackgroundColor(if (dark) 0xFF0E1015.toInt() else 0xFFF2F4F8.toInt())
        }
        val header = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(4), dp(12), dp(4))
            addView(Button(context).apply {
                text = if (resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL) "→" else "←"
                textSize = 24f
                setTextColor(ink)
                background = null
                contentDescription = getString(R.string.update_back)
                setOnClickListener { finish() }
            }, dp(52), dp(52))
            addView(label(getString(R.string.plus_update_channel), 21, ink, true))
        }
        root.addView(header)
        list = column().apply { setPadding(dp(16), dp(8), dp(16), dp(24)) }
        val scroll = ScrollView(this).apply {
            addView(list, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER_HORIZONTAL))
            addOnLayoutChangeListener { _, left, _, right, _, _, _, _, _ ->
                val width = minOf(right - left, dp(600))
                if (list.layoutParams.width != width) list.layoutParams = list.layoutParams.apply { this.width = width }
            }
        }
        root.addView(scroll)
        setContentView(root.padForSystemBars())
    }

    override fun onResume() {
        super.onResume()
        UpdateNews.opened(this)
        UpdateNews.preferences(this).registerOnSharedPreferenceChangeListener(listener)
        render()
    }

    override fun onPause() {
        UpdateNews.preferences(this).unregisterOnSharedPreferenceChangeListener(listener)
        super.onPause()
    }

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun label(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setLineSpacing(dp(2).toFloat(), 1f)
    }

    private fun LinearLayout.row(view: View, top: Int = 0) {
        addView(view, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) })
    }

    private fun action(value: String, primary: Boolean = true, onTap: () -> Unit) = Button(this).apply {
        isAllCaps = false
        text = value
        textSize = 16f
        minHeight = dp(48)
        background = rounded(if (primary) accent else 0)
        setTextColor(if (primary) surface else accent)
        setOnClickListener {
            runCatching { onTap() }.onFailure {
                BbLog.w("UpdatesActivity", "Could not open update", it)
                Toast.makeText(context, R.string.update_error, Toast.LENGTH_LONG).show()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun render() {
        list.removeAllViews()
        val door = InstallDoor(this)
        val expo = runCatching { UpdatesController.instance.getConstantsForModule() }.getOrNull()
        val active = expo?.launchedUpdate
        for (target in listOf("plus", "lite")) {
            val lite = target == "lite"
            val pkg = if (lite) LitePairGate.PACKAGE else packageName
            val name = if (lite) "T3 Lite" else "T3Code+"
            val installed = runCatching { packageManager.getPackageInfo(pkg, 0) }.getOrNull()
            val item = UpdateNews.latest(this, target) ?: MailboxEnrollmentStore.getStagedApk(this, target)?.let {
                JSONObject().put("file", it.stagedFileName).put("version", it.versionName).put("code", it.versionCode)
            }
            if (item == null && (lite || UpdateNews.latest(this, "lite") != null)) continue
            val card = column().apply {
                background = rounded(surface)
                setPadding(dp(20), dp(18), dp(20), dp(18))
            }
            list.row(card, if (list.childCount > 0) 16 else 0)
            val apk = item?.has("file") == true
            val applied = when {
                item == null -> false
                apk -> installed != null && installed.longVersionCode >= item.getLong("code")
                else -> !lite && active != null && active.id.toString() == item.optString("updateId")
            }
            val file = item?.optString("file")?.takeIf { apk }?.let {
                if (item.optBoolean("direct")) File(cacheDir, "updates/$it").takeIf(File::isFile)
                else door.stagedApkFile(it)
            }
            val pending = !lite && !apk && expo?.initialContext?.isUpdatePending == true
            val status = when {
                item == null -> R.string.update_empty
                applied -> R.string.update_installed
                apk && file != null -> R.string.update_ready
                apk -> R.string.update_expired
                pending -> R.string.update_available
                else -> R.string.update_downloaded
            }
            card.row(label(getString(status), 14, accent, true))
            card.row(label(name, 25, ink, true), 4)
            val version = item?.optString("version").orEmpty()
            val type = if (apk) "APK  ·  #${item?.optLong("code")}" else "OTA"
            val size = item?.optLong("size")?.takeIf { it > 0 }?.let { Formatter.formatShortFileSize(this, it) }
            if (item != null) card.row(label(listOfNotNull(version.ifBlank { null }, type, size).joinToString("  ·  "), 14, muted), 4)
            val running = if (lite) null else active?.manifest?.optJSONObject("extra")
                ?.optJSONObject("expoClient")?.optString("version")?.takeIf { it.isNotBlank() }
            if (!applied) (running ?: installed?.versionName)?.let {
                card.row(label(getString(R.string.update_current, it), 14, muted), 4)
            }
            if (item == null) continue
            item.optLong("received").takeIf { it > 0 }?.let {
                val date = DateUtils.formatDateTime(this, it, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME)
                card.row(label(getString(R.string.update_received, date), 13, muted), 4)
            }
            if (apk && !applied) {
                if (file != null) card.row(action(getString(R.string.plus_update_install, name)) {
                    check(file.isFile && door.openInstaller(file))
                }, 18)
                card.row(label(getString(if (file == null) R.string.update_missing else R.string.plus_update_guidance), 14, muted), 10)
            } else if (!apk && !applied) {
                if (pending || lite || BbBridgeCoordinator.reactActivity() == null) {
                    card.row(action(if (pending) getString(R.string.update_restart) else getString(R.string.update_open, name)) {
                        val launch = checkNotNull(packageManager.getLaunchIntentForPackage(pkg))
                        startActivity(launch.putExtra(UpdateStart.START_NOW, item.getString("digest")))
                        finish()
                    }, 18)
                    card.row(label(getString(R.string.update_ota), 14, muted), 10)
                }
            }
            card.addNotes(item)
        }
    }

    private fun LinearLayout.addNotes(item: JSONObject) {
        row(View(this@UpdatesActivity).apply { setBackgroundColor(muted); alpha = 0.2f; minimumHeight = dp(1) }, 16)
        row(label(getString(R.string.update_changes), 18, ink, true), 16)
        val changes = item.optJSONArray("changes")
        if (changes == null || changes.length() == 0) {
            row(label(getString(R.string.update_no_changes), 15, muted), 8)
        } else {
            val notes = label("", 16, ink)
            fun lines(count: Int) = (0 until count).joinToString("\n") { "•  " + changes.getString(it).removePrefix("• ") }
            notes.setLineSpacing(dp(7).toFloat(), 1f)
            notes.text = lines(minOf(4, changes.length()))
            row(notes, 12)
            if (changes.length() > 4) {
                val more = getString(R.string.update_more, changes.length())
                var expanded = false
                val toggle = action(more, false) {}
                toggle.setOnClickListener {
                    expanded = !expanded
                    notes.text = lines(if (expanded) changes.length() else 4)
                    toggle.text = if (expanded) getString(R.string.update_less) else more
                }
                row(toggle, 4)
            }
        }
        item.optString("reason").takeIf(String::isNotBlank)?.let {
            row(label(getString(R.string.update_reason), 16, ink, true), 18)
            row(label(it, 14, muted), 6)
        }
    }

    companion object {
        private const val NOTICE = "t3-update-notice"

        fun showNotice(activity: Activity) {
            if (activity is UpdatesActivity || activity.isFinishing || activity.isDestroyed) return
            val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
            content.findViewWithTag<View>(NOTICE)?.let { content.removeView(it) }
            val top = ViewCompat.getRootWindowInsets(content)?.getInsets(WindowInsetsCompat.Type.systemBars())?.top ?: 0
            val notice = LinearLayout(activity).apply {
                tag = NOTICE
                background = rounded(0xFF253550.toInt())
                elevation = dp(8).toFloat()
                gravity = Gravity.CENTER_VERTICAL
                setOnClickListener {
                    content.removeView(this)
                    activity.startActivity(Intent(activity, UpdatesActivity::class.java))
                }
            }
            notice.addView(TextView(activity).apply {
                text = activity.getString(R.string.update_available)
                setTextColor(0xFFFFFFFF.toInt())
                textSize = 16f
                setTypeface(typeface, Typeface.BOLD)
                setPadding(dp(18), dp(14), dp(8), dp(14))
            }, LinearLayout.LayoutParams(0, -2, 1f))
            notice.addView(Button(activity).apply {
                text = "×"
                textSize = 22f
                contentDescription = activity.getString(R.string.update_close)
                background = null
                setTextColor(0xFFFFFFFF.toInt())
                setOnClickListener { content.removeView(notice) }
            }, activity.dp(48), activity.dp(48))
            val available = content.width.takeIf { it > 0 } ?: activity.resources.displayMetrics.widthPixels
            val width = (minOf(available, activity.dp(500)) - activity.dp(28)).coerceAtLeast(1)
            content.addView(notice, FrameLayout.LayoutParams(width, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                topMargin = top + activity.dp(12)
            })
            notice.postDelayed({ content.removeView(notice) }, 10_000)
        }
    }
}

private fun android.content.Context.dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
private fun View.dp(value: Int) = context.dp(value)
private fun View.rounded(color: Int) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(16).toFloat()
}
