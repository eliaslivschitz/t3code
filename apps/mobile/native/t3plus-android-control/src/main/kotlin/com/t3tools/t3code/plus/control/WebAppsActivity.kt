package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

class WebAppsActivity : Activity() {
    private data class LoadedCard(
        val app: LocalPages.WebApp,
        val source: String,
        val files: Int,
        val pinned: Boolean,
        val icon: Bitmap,
    )

    private lateinit var list: LinearLayout
    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var renderJob: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(36, 36, 36, 36)
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor("#0B0E14")); addView(list) }.padForSystemBars())
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    override fun onDestroy() {
        renderJob?.cancel()
        uiScope.cancel()
        super.onDestroy()
    }

    private fun render() {
        renderJob?.cancel()
        renderJob = uiScope.launch {
            val cards = withContext(Dispatchers.IO) {
                val entries = LocalPages.listAll(this@WebAppsActivity)
                buildList {
                    for (i in 0 until entries.length()) {
                        val item = entries.getJSONObject(i)
                        val app = LocalPages.WebApp.fromJson(item) ?: continue
                        val source = item.optString("source")
                        val files = item.optInt("files", 0)
                        val pinned = item.optBoolean("pinned", false)
                        val icon = LocalPages.resolveIconBitmap(this@WebAppsActivity, app)
                        add(LoadedCard(app, source, files, pinned, icon))
                    }
                }
            }
            if (isFinishing || isDestroyed) return@launch

            list.removeAllViews()
            val dp = resources.displayMetrics.density
            list.addView(TextView(this@WebAppsActivity).apply {
                text = getString(R.string.webapps_title)
                setTextColor(Color.WHITE)
                textSize = 22f
                setPadding(0, 0, 0, (4 * dp).toInt())
            })
            list.addView(TextView(this@WebAppsActivity).apply {
                text = getString(R.string.webapps_intro)
                setTextColor(Color.parseColor("#8B949E"))
                textSize = 13f
                setPadding(0, 0, 0, (12 * dp).toInt())
            })
            list.addView(TextView(this@WebAppsActivity).apply {
                text = getString(R.string.webapps_local_folder, LocalPages.externalRoot().absolutePath)
                setTextColor(Color.parseColor("#8B949E"))
                textSize = 12f
                setTextIsSelectable(true)
                setPadding(0, 0, 0, (16 * dp).toInt())
            })

            val actionBar = LinearLayout(this@WebAppsActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
            }
            actionBar.addView(Button(this@WebAppsActivity).apply {
                setText(R.string.webapps_add_local_button)
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply { rightMargin = (6 * dp).toInt() }
                setOnClickListener { showAddDialog() }
            })
            actionBar.addView(Button(this@WebAppsActivity).apply {
                setText(R.string.webapps_live_preview_button)
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                setOnClickListener { showLivePreviewDialog() }
            })
            list.addView(actionBar)

            for (card in cards) {
                list.addView(buildCard(card, dp))
            }
        }
    }

    private fun buildCard(entry: LoadedCard, dp: Float): LinearLayout {
        val app = entry.app
        val source = entry.source
        val files = entry.files
        val pinned = entry.pinned
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = 14 * dp
                setColor(Color.parseColor("#161B22"))
                setStroke((1 * dp).toInt(), Color.parseColor("#30363D"))
            }
            setPadding((16 * dp).toInt(), (14 * dp).toInt(), (16 * dp).toInt(), (12 * dp).toInt())
            layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = (12 * dp).toInt() }
        }

        val header = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val iconSize = (44 * dp).toInt()
        header.addView(ImageView(this).apply {
            setImageBitmap(entry.icon)
            layoutParams = LinearLayout.LayoutParams(iconSize, iconSize).apply { rightMargin = (12 * dp).toInt() }
        })
        val info = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        }
        info.addView(TextView(this).apply {
            text = if (pinned) getString(R.string.webapps_pinned, app.title) else app.title
            setTextColor(Color.WHITE)
            textSize = 16f
        })
        val sourceLabel = when (source) {
            "local" -> getString(R.string.webapps_source_local)
            "web" -> getString(R.string.webapps_source_web)
            "bundled" -> getString(R.string.webapps_source_bundled)
            else -> source
        }
        val detail = if (files > 0) {
            "${app.page}  •  $sourceLabel (${resources.getQuantityString(R.plurals.webapps_file_count, files, files)})"
        } else {
            "${app.page}  •  $sourceLabel"
        }
        info.addView(TextView(this).apply {
            text = detail
            setTextColor(Color.parseColor("#8B949E"))
            textSize = 12f
        })
        header.addView(info)
        card.addView(header)

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = (10 * dp).toInt() }
        }
        actions.addView(Button(this).apply {
            text = getString(R.string.webapps_open)
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply { rightMargin = (6 * dp).toInt() }
            setOnClickListener {
                LocalPages.saveWebApp(this@WebAppsActivity, app)
                WebAppShortcuts.refreshDynamicShortcuts(this@WebAppsActivity)
                startActivity(WebAppActivity.appIntent(this@WebAppsActivity, app.id))
            }
        })
        actions.addView(Button(this).apply {
            text = getString(R.string.webapps_pin)
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
            setOnClickListener {
                LocalPages.saveWebApp(this@WebAppsActivity, app)
                val (supported, requested) = WebAppShortcuts.requestPin(this@WebAppsActivity, app)
                val msg = when {
                    !supported -> getString(R.string.webapp_pin_unsupported)
                    requested -> getString(R.string.webapp_pin_requested, app.title)
                    else -> getString(R.string.webapps_pin_failed)
                }
                Toast.makeText(this@WebAppsActivity, msg, Toast.LENGTH_SHORT).show()
                render()
            }
        })
        if (source == "local" || source == "web") {
            actions.addView(Button(this).apply {
                text = getString(R.string.webapps_delete)
                layoutParams = LinearLayout.LayoutParams(-2, -2).apply { leftMargin = (6 * dp).toInt() }
                setOnClickListener { confirmDelete(app, source) }
            })
        }
        card.addView(actions)
        return card
    }

    private fun confirmDelete(app: LocalPages.WebApp, source: String) {
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.webapps_remove_title, app.title))
            .setMessage(
                if (source == "local") getString(R.string.webapps_remove_local, app.id)
                else getString(R.string.webapps_remove_remote, app.title),
            )
            .setPositiveButton(R.string.webapps_delete) { _, _ ->
                if (source == "local") LocalPages.deletePath(this, app.id)
                LocalPages.removeWebApp(this, app.id)
                WebAppShortcuts.refreshDynamicShortcuts(this)
                render()
            }
            .setNegativeButton(R.string.webapps_cancel, null)
            .show()
    }

    private fun showAddDialog() {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 8)
        }
        val titleInput = EditText(this).apply { setHint(R.string.webapps_local_title_hint) }
        val pageInput = EditText(this).apply { setHint(R.string.webapps_local_page_hint) }
        val fullCheck = CheckBox(this).apply { setText(R.string.webapps_fullscreen) }
        wrap.addView(titleInput)
        wrap.addView(pageInput)
        wrap.addView(fullCheck)

        AlertDialog.Builder(this)
            .setTitle(R.string.webapps_add_local)
            .setView(wrap)
            .setPositiveButton(R.string.webapps_save) { _, _ ->
                val title = titleInput.text.toString().trim()
                val rawPage = pageInput.text.toString().trim()
                val serverUrl = BbBridgeCoordinator.getActiveServerUrl(this)
                val parsed = runCatching { EntryPages.parse(rawPage, serverUrl) }.getOrNull()
                if (title.isEmpty() || parsed == null) {
                    Toast.makeText(this, R.string.webapps_local_invalid, Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val slugBase = title.lowercase(Locale.ROOT)
                    .replace(Regex("[^a-z0-9]+"), "-")
                    .trim('-')
                    .ifEmpty { "app" }
                    .take(40)
                var id = slugBase
                var n = 2
                val existing = LocalPages.loadRegistry(this)
                while (id in existing) {
                    id = "$slugBase-$n"
                    n++
                }
                LocalPages.saveWebApp(
                    this,
                    LocalPages.WebApp(
                        id = id,
                        title = title,
                        page = parsed.spec,
                        fullScreen = fullCheck.isChecked,
                    ),
                )
                WebAppShortcuts.refreshDynamicShortcuts(this)
                render()
            }
            .setNegativeButton(R.string.webapps_cancel, null)
            .show()
    }

    private fun showLivePreviewDialog() {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 8)
        }
        val titleInput = EditText(this).apply { setHint(R.string.webapps_preview_title_hint) }
        val urlInput = EditText(this).apply { setHint(R.string.webapps_url_hint) }
        val awakeCheck = CheckBox(this).apply { setText(R.string.webapps_keep_awake); isChecked = true }
        val saveCheck = CheckBox(this).apply { setText(R.string.webapps_save_to_list) }
        wrap.addView(titleInput)
        wrap.addView(urlInput)
        wrap.addView(awakeCheck)
        wrap.addView(saveCheck)

        AlertDialog.Builder(this)
            .setTitle(R.string.webapps_live_preview)
            .setView(wrap)
            .setPositiveButton(R.string.webapps_open) { _, _ ->
                val rawUrl = urlInput.text.toString().trim()
                if ((!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) ||
                    AndroidBridge.originRule(rawUrl) == null
                ) {
                    Toast.makeText(this, R.string.webapps_url_invalid, Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val title = titleInput.text.toString().trim().ifEmpty { "Live Preview" }
                val id = if (saveCheck.isChecked) {
                    val base = title.lowercase(Locale.ROOT)
                        .replace(Regex("[^a-z0-9]+"), "-")
                        .trim('-')
                        .ifEmpty { "preview" }
                        .take(40)
                    var next = base
                    var n = 2
                    val existing = LocalPages.loadRegistry(this)
                    while (next in existing) {
                        next = "$base-$n"
                        n++
                    }
                    LocalPages.saveWebApp(this, LocalPages.WebApp(id = next, title = title, page = rawUrl))
                    WebAppShortcuts.refreshDynamicShortcuts(this)
                    next
                } else {
                    WebAppActivity.LIVE_PREVIEW_ID
                }
                startActivity(
                    WebAppActivity.launchIntent(
                        context = this,
                        launch = WebAppLaunches.Launch(
                            appId = id,
                            page = rawUrl,
                            title = title,
                            themeColor = null,
                            fullScreen = false,
                            splitOpen = false,
                            keepAwake = awakeCheck.isChecked,
                            companion = false,
                            previewMode = true,
                        ),
                    ),
                )
            }
            .setNegativeButton(R.string.webapps_cancel, null)
            .show()
    }
}
