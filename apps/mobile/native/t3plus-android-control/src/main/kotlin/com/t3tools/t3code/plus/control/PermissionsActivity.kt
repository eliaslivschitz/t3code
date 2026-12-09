package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class PermissionsActivity : Activity() {
    private class Step(
        val title: String,
        val why: String,
        val granted: () -> Boolean,
        val restrictedOnSideload: Boolean = false,
        val ask: () -> Unit,
    )

    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var list: LinearLayout
    private lateinit var steps: List<Step>
    private var index = 0
    private var inSettings = false
    private lateinit var health: HealthReader

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        index = savedInstanceState?.getInt(KEY_INDEX) ?: 0
        health = HealthReader(this)
        steps = runtimeSteps() + specialSteps()
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32) }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor(LocalPages.DEFAULT_THEME_COLOR)); addView(list) }.padForSystemBars())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(KEY_INDEX, index)
    }

    override fun onResume() {
        super.onResume()
        if (inSettings) {
            inSettings = false
            val current = steps.getOrNull(index)
            if (current == null || !current.restrictedOnSideload || current.granted()) {
                index++
            }
        }
        render()
    }

    override fun onDestroy() {
        ActivityPrompts.clearForActivity(this)
        uiScope.cancel()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        ActivityPrompts.onResult(requestCode)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        index++
        render()
    }

    private fun render() {
        while (index < steps.size && steps[index].granted()) index++
        if (index >= steps.size) return finish()
        val step = steps[index]
        list.removeAllViews()
        text(getString(R.string.permissions_progress, index + 1, steps.size), 13f, "#8B949E")
        text(step.title, 18f, "#FFFFFF")
        text(step.why, 13f, "#C9D1D9")
        if (step.restrictedOnSideload) {
            text(
                getString(R.string.permissions_restricted_hint),
                13f,
                "#F0B429",
            )
            button(getString(R.string.permissions_open_app_info)) { openSettings(listOf(SpecialAccess.appInfoIntent(packageName))) }
        }
        button(getString(R.string.permissions_allow)) { step.ask() }
        button(getString(R.string.permissions_skip)) { index++; render() }
        button(getString(R.string.permissions_skip_all)) { finish() }
    }

    private fun runtimeSteps() = Permissions.runtimeGroups(Build.VERSION.SDK_INT).map { g ->
        Step(getString(g.title), getString(g.why), { Permissions.pending(listOf(g), ::isGranted).isEmpty() }) {
            if (g.perms.all(HealthTypes::isHealth) && health.unavailable() == null) {
                uiScope.launch {
                    runCatching { health.ask(this@PermissionsActivity, g.perms.toSet()) }
                        .onFailure { BbLog.w("Permissions", "Health Connect prompt failed", it) }
                    index++
                    render()
                }
            } else {
                requestPermissions(g.perms.toTypedArray(), 1)
            }
        }
    }

    private fun isGranted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    private fun specialSteps() = SpecialAccess.all(Build.VERSION.SDK_INT).map { item ->
        Step(item.title, item.why, { item.granted(this) }, restrictedOnSideload = item.restrictedOnSideload) {
            openSettings(item.intents(this))
        }
    }

    private fun openSettings(intents: List<Intent>) {
        inSettings = true
        for (i in intents + Intent(Settings.ACTION_SETTINGS)) {
            try {
                startActivity(i)
                return
            } catch (e: ActivityNotFoundException) {
                BbLog.w("Permissions", "No Settings page for ${i.action}", e)
            }
        }
        inSettings = false
    }

    private fun text(t: String, size: Float, color: String) =
        list.addView(TextView(this).apply { text = t; textSize = size; setTextColor(Color.parseColor(color)); setPadding(0, 24, 0, 4) })

    private fun button(label: String, onClick: () -> Unit) {
        list.addView(Button(this).apply { text = label; setOnClickListener { onClick() } })
    }

    private companion object {
        const val KEY_INDEX = "index"
    }
}
