package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.BidiFormatter
import android.text.TextUtils
import android.text.format.DateUtils
import android.text.format.Formatter
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.mailbox.BuildMonitor
import com.t3tools.t3code.plus.control.mailbox.BuildMonitorAvailability
import com.t3tools.t3code.plus.control.mailbox.BuildMonitorSnapshot
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollmentStore
import com.t3tools.t3code.plus.control.mailbox.RemoteAndroidBuild
import com.t3tools.t3code.plus.control.mailbox.RemoteBuildJob
import com.t3tools.t3code.plus.control.mailbox.RemoteHeavyQueueStatus
import com.t3tools.t3code.plus.control.mailbox.UpdateMailboxExecutor
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import com.t3tools.updates.UpdateStart
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

class UpdatesActivity : Activity() {
    private val dark by lazy { resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES }
    private val ink get() = if (dark) 0xFFF5F6FA.toInt() else 0xFF141922.toInt()
    private val muted get() = if (dark) 0xFFB5BCCB.toInt() else 0xFF596376.toInt()
    private val accent get() = if (dark) 0xFF9AC1FF.toInt() else 0xFF215CC1.toInt()
    private val surface get() = if (dark) 0xFF1D2028.toInt() else 0xFFFFFFFF.toInt()
    private val amber get() = if (dark) 0xFFFBBF24.toInt() else 0xFFB45309.toInt()
    private val amberBg get() = if (dark) 0xFF2D2514.toInt() else 0xFFFEF3C7.toInt()
    private val danger get() = if (dark) 0xFFF87171.toInt() else 0xFFB91C1C.toInt()
    private val dangerBg get() = if (dark) 0xFF2E1719.toInt() else 0xFFFEE2E2.toInt()
    private val success get() = if (dark) 0xFF4ADE80.toInt() else 0xFF15803D.toInt()
    private val trackBg get() = if (dark) 0xFF2C313E.toInt() else 0xFFE2E6EE.toInt()
    private val logBg get() = if (dark) 0xFF13161C.toInt() else 0xFFF5F7FB.toInt()

    private val activityScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var pollJob: Job? = null
    private var refreshJob: Job? = null
    private var tickerJob: Job? = null
    private var drainJob: Job? = null
    private var isResumedState = false

    private lateinit var list: LinearLayout
    private lateinit var refreshButton: Button

    private var monitorSnapshot: BuildMonitorSnapshot? = null
    private var drainingMailbox = false
    private var logExpanded = false
    private val notesExpanded = mutableSetOf<String>()
    private var elapsedLabel: TextView? = null
    private var logFreshnessLabel: TextView? = null
    private var lastRenderKey: String? = null

    private val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (UpdateNews.changed(key)) render(force = true)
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
        refreshButton = Button(this).apply {
            text = "↻"
            textSize = 22f
            setTextColor(ink)
            background = null
            contentDescription = getString(R.string.update_refresh)
            setOnClickListener { refreshNow() }
        }
        val header = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(4), dp(4), dp(4))
            addView(Button(context).apply {
                text = if (resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL) "→" else "←"
                textSize = 24f
                setTextColor(ink)
                background = null
                contentDescription = getString(R.string.update_back)
                setOnClickListener { finish() }
            }, dp(52), dp(52))
            addView(
                label(getString(R.string.plus_update_channel), 21, ink, true),
                LinearLayout.LayoutParams(0, -2, 1f),
            )
            addView(refreshButton, dp(48), dp(48))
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
        isResumedState = true
        UpdateNews.opened(this)
        UpdateNews.preferences(this).registerOnSharedPreferenceChangeListener(listener)
        val hasEnrollments = MailboxEnrollmentStore.listEnrollments(applicationContext).any { !it.authRevoked }
        refreshButton.visibility = if (hasEnrollments) View.VISIBLE else View.GONE
        render(force = true)
        if (hasEnrollments) {
            startMonitoring()
        }
    }

    override fun onPause() {
        isResumedState = false
        pollJob?.cancel()
        pollJob = null
        refreshJob?.cancel()
        refreshJob = null
        tickerJob?.cancel()
        tickerJob = null
        UpdateNews.preferences(this).unregisterOnSharedPreferenceChangeListener(listener)
        super.onPause()
    }

    override fun onDestroy() {
        activityScope.cancel()
        super.onDestroy()
    }

    internal fun applyBuildSnapshot(snapshot: BuildMonitorSnapshot) {
        monitorSnapshot = snapshot
        if (snapshot.hasPendingMailboxJobs && MailboxEnrollmentStore.isEnabled(applicationContext)) {
            triggerMailboxDrain()
        }
        render(force = false)
    }

    private fun startMonitoring(skipInitial: Boolean = false) {
        pollJob?.cancel()
        pollJob = activityScope.launch {
            if (skipInitial) {
                val active = monitorSnapshot?.build?.state in ACTIVE_BUILD_STATES || drainingMailbox
                delay(if (active) ACTIVE_POLL_MS else IDLE_POLL_MS)
            }
            var first = !skipInitial
            while (isActive) {
                val snapshot = BuildMonitor.poll(applicationContext, scanAll = first)
                first = false
                applyBuildSnapshot(snapshot)
                val active = snapshot.build?.state in ACTIVE_BUILD_STATES || drainingMailbox
                delay(if (active) ACTIVE_POLL_MS else IDLE_POLL_MS)
            }
        }
        if (tickerJob?.isActive != true) {
            tickerJob = activityScope.launch {
                while (isActive) {
                    delay(1_000L)
                    updateLiveTimers()
                }
            }
        }
    }

    private fun refreshNow() {
        refreshButton.isEnabled = false
        refreshButton.alpha = 0.45f
        pollJob?.cancel()
        refreshJob?.cancel()
        refreshJob = activityScope.launch {
            try {
                val snapshot = BuildMonitor.poll(applicationContext, scanAll = true)
                applyBuildSnapshot(snapshot)
                if (MailboxEnrollmentStore.isEnabled(applicationContext)) {
                    triggerMailboxDrain()
                }
            } finally {
                refreshButton.isEnabled = true
                refreshButton.alpha = 1f
                if (isResumedState && !isFinishing && !isDestroyed) {
                    startMonitoring(skipInitial = true)
                }
            }
        }
    }

    private fun triggerMailboxDrain() {
        if (drainJob?.isActive == true) return
        drainingMailbox = true
        render(force = false)
        drainJob = activityScope.launch {
            try {
                val summary = UpdateMailboxExecutor.drainAll(applicationContext)
                if (summary.processedJobs > 0) {
                    val snapshot = BuildMonitor.poll(applicationContext, scanAll = false)
                    monitorSnapshot = snapshot
                }
            } finally {
                drainingMailbox = false
                render(force = true)
            }
        }
    }

    private fun updateLiveTimers() {
        val build = monitorSnapshot?.build ?: return
        if (build.state !in ACTIVE_BUILD_STATES) return
        val now = System.currentTimeMillis()
        elapsedLabel?.text = formatDuration((now - build.startedAt).coerceAtLeast(0L))
        build.logUpdatedAt?.let { updatedAt ->
            logFreshnessLabel?.text = formatLogFreshness(now, updatedAt)
        }
    }

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    // A Latin name that ends in a sign, such as T3Code+, shows the sign on the wrong side inside Hebrew text.
    private fun isolated(value: String) = BidiFormatter
        .getInstance(resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL)
        .unicodeWrap(value)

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

    private fun divider() = View(this).apply {
        setBackgroundColor(muted)
        alpha = 0.2f
        minimumHeight = dp(1)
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

    private fun render(force: Boolean) {
        val updates = UpdateReview.read(this)
        val snapshot = monitorSnapshot
        val build = snapshot?.build
        val key = buildString {
            append(build?.toString() ?: "none")
            append('|').append(snapshot?.availability?.name ?: "none")
            append('|').append(snapshot?.hasPendingMailboxJobs ?: false)
            append('|').append(drainingMailbox)
            append('|').append(logExpanded)
            append('|').append(notesExpanded.sorted().joinToString(","))
            for (u in updates) {
                append('|').append(u.pkg).append(':').append(u.status).append(':').append(u.item.toString())
            }
        }
        if (!force && key == lastRenderKey) {
            updateLiveTimers()
            return
        }
        lastRenderKey = key
        elapsedLabel = null
        logFreshnessLabel = null
        list.removeAllViews()

        if (build != null) {
            renderBuildMonitorCard(build)
        } else if (drainingMailbox || snapshot?.hasPendingMailboxJobs == true) {
            val statusCard = column().apply {
                background = rounded(surface)
                setPadding(dp(20), dp(16), dp(20), dp(16))
            }
            val messageRes = if (drainingMailbox) R.string.build_downloading_now else R.string.build_pending_updates
            statusCard.row(label(getString(messageRes), 15, accent, true))
            if (snapshot?.availability == BuildMonitorAvailability.UNSUPPORTED) {
                statusCard.row(label(getString(R.string.build_monitor_unsupported), 13, muted), 6)
            }
            list.row(statusCard)
        }

        val door = InstallDoor(this)
        if (updates.isEmpty() && build == null) {
            if (!drainingMailbox && snapshot?.hasPendingMailboxJobs != true) {
                if (snapshot?.availability == BuildMonitorAvailability.UNREACHABLE) {
                    list.row(label(getString(R.string.build_monitor_unreachable), 15, muted))
                } else {
                    list.row(label(getString(R.string.update_empty), 16, muted))
                    if (snapshot?.availability == BuildMonitorAvailability.UNSUPPORTED) {
                        list.row(label(getString(R.string.build_monitor_unsupported), 13, muted), 8)
                    }
                }
            }
            return
        }
        for (update in updates) {
            val item = update.item
            val name = update.name
            val file = update.file
            val apk = item.has("file")
            val card = column().apply {
                background = rounded(surface)
                setPadding(dp(20), dp(18), dp(20), dp(18))
            }
            list.row(card, if (list.childCount > 0) 16 else 0)
            card.row(label(getString(update.status.label), 14, accent, true))
            card.row(label(name, 25, ink, true), 4)
            val version = item.optString("version")
            val type = if (apk) "APK  ·  #${item.optLong("code")}" else "OTA"
            val size = item.optLong("size").takeIf { it > 0 }?.let { Formatter.formatShortFileSize(this, it) }
            card.row(label(listOfNotNull(version.ifBlank { null }, type, size).joinToString("  ·  "), 14, muted), 4)
            if (!update.applied) update.currentVersion?.let {
                card.row(label(getString(R.string.update_current, it), 14, muted), 4)
            }
            item.optLong("received").takeIf { it > 0 }?.let {
                val date = DateUtils.formatDateTime(this, it, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME)
                card.row(label(getString(R.string.update_received, date), 13, muted), 4)
            }
            if (apk && !update.applied) {
                if (file != null) card.row(action(getString(R.string.plus_update_install, name)) {
                    check(file.isFile && door.openInstaller(file))
                }, 18)
                card.row(label(getString(if (file == null) R.string.update_missing else R.string.plus_update_guidance), 14, muted), 10)
            } else if (!apk && update.available) {
                val title = if (update.status == UpdateStatus.Restart) getString(R.string.update_restart)
                    else getString(R.string.update_open, name)
                card.row(action(title) {
                    val launch = checkNotNull(packageManager.getLaunchIntentForPackage(update.pkg))
                    startActivity(launch.putExtra(UpdateStart.START_NOW, item.getString("digest")))
                    finish()
                }, 18)
                card.row(label(getString(R.string.update_ota), 14, muted), 10)
            }
            card.addNotes(update.pkg, item)
        }
        if (build == null && !drainingMailbox && snapshot?.hasPendingMailboxJobs != true) {
            when (snapshot?.availability) {
                BuildMonitorAvailability.UNSUPPORTED ->
                    list.row(label(getString(R.string.build_monitor_unsupported), 13, muted), 16)
                BuildMonitorAvailability.UNREACHABLE ->
                    list.row(label(getString(R.string.build_monitor_unreachable), 13, muted), 16)
                else -> Unit
            }
        }
    }

    private fun renderBuildMonitorCard(build: RemoteAndroidBuild) {
        val now = System.currentTimeMillis()
        val waitingInQueue = build.state == "building" && build.heavyQueue?.state == "waiting"
        val isFailed = build.state == "failed"
        val isDelivering = build.state == "delivering"

        val statusColor = when {
            isFailed -> danger
            waitingInQueue -> amber
            else -> accent
        }
        val statusText = when {
            isFailed -> getString(R.string.build_status_failed)
            isDelivering -> getString(R.string.build_status_delivering)
            waitingInQueue -> getString(R.string.build_status_queued)
            else -> getString(R.string.build_status_building)
        }
        val statusWithAttempt = if (build.attempt > 1) {
            "$statusText  ·  ${getString(R.string.build_attempt, build.attempt)}"
        } else {
            statusText
        }

        val card = column().apply {
            tag = BUILD_CARD_TAG
            background = rounded(surface)
            setPadding(dp(20), dp(18), dp(20), dp(18))
        }
        list.row(card, if (list.childCount > 0) 16 else 0)

        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        topRow.addView(
            label("●  $statusWithAttempt", 14, statusColor, true),
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) },
        )
        val timingView = label(
            if (isFailed) {
                DateUtils.formatDateTime(this, build.updatedAt, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME)
            } else {
                formatDuration((now - build.startedAt).coerceAtLeast(0L))
            },
            13,
            muted,
            !isFailed,
        ).apply {
            if (!isFailed) {
                typeface = Typeface.MONOSPACE
                elapsedLabel = this
            }
        }
        topRow.addView(timingView, LinearLayout.LayoutParams(-2, -2))
        card.row(topRow)

        card.row(label(buildHeadline(build), 21, ink, true), 6)

        val commitLine = listOfNotNull(
            build.shortSha.takeIf(String::isNotBlank),
            build.commitSubject?.takeIf(String::isNotBlank),
        ).joinToString("  ·  ")
        if (commitLine.isNotEmpty()) {
            card.row(
                label(commitLine, 13, muted).apply {
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                },
                4,
            )
        }

        if (!isFailed) {
            val stepIndex = stageStepIndex(build)
            val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            for (i in 0 until TOTAL_STEPS) {
                val color = when {
                    i < stepIndex -> accent
                    i == stepIndex -> if (waitingInQueue) amber else accent
                    else -> trackBg
                }
                val seg = View(this).apply {
                    background = rounded(color, 4)
                    alpha = if (i == stepIndex) 1f else if (i < stepIndex) 0.55f else 1f
                }
                bar.addView(
                    seg,
                    LinearLayout.LayoutParams(0, dp(5), 1f).apply {
                        if (i < TOTAL_STEPS - 1) marginEnd = dp(6)
                    },
                )
            }
            card.row(bar, 14)
            card.row(
                label(
                    getString(R.string.build_step_counter, stepIndex + 1, TOTAL_STEPS, stepShortLabel(stepIndex)),
                    12,
                    muted,
                ),
                6,
            )
        }

        val heavyQueue = build.heavyQueue
        if (waitingInQueue && heavyQueue != null) {
            card.row(renderHeavyQueueBox(heavyQueue, now), 12)
        }

        val error = build.error
        if (isFailed && error != null) {
            val errBox = column().apply {
                background = rounded(dangerBg, 12)
                setPadding(dp(14), dp(12), dp(14), dp(12))
            }
            if (error.stage.isNotBlank()) {
                errBox.row(label(getString(R.string.build_error_stage, error.stage), 13, danger, true))
            }
            errBox.row(label(error.message, 13, ink), if (error.stage.isNotBlank()) 4 else 0)
            card.row(errBox, 12)
        }

        if (build.jobs.isNotEmpty()) {
            card.row(divider(), 14)
            for ((index, job) in build.jobs.withIndex()) {
                card.row(renderBuildJobRow(job), if (index == 0) 12 else 10)
            }
        }

        if (drainingMailbox) {
            card.row(label(getString(R.string.build_downloading_now), 13, accent, true), 12)
        }

        if (build.currentTask != null || build.logTail.isNotEmpty()) {
            card.row(divider(), 14)
            build.currentTask?.let { task ->
                card.row(
                    label(task, 13, ink).apply {
                        typeface = Typeface.MONOSPACE
                        textDirection = View.TEXT_DIRECTION_LTR
                        maxLines = 2
                        ellipsize = TextUtils.TruncateAt.END
                    },
                    12,
                )
            }
            build.logUpdatedAt?.let { updatedAt ->
                val freshness = label(formatLogFreshness(now, updatedAt), 12, muted).also {
                    logFreshnessLabel = it
                }
                card.row(freshness, if (build.currentTask != null) 4 else 12)
            }
            if (build.logTail.isNotEmpty()) {
                val toggle = action(
                    getString(if (logExpanded) R.string.build_log_hide else R.string.build_log_show),
                    primary = false,
                ) {
                    logExpanded = !logExpanded
                    render(force = true)
                }
                card.row(toggle, 4)
                if (logExpanded) {
                    val logBox = column().apply {
                        background = rounded(logBg, 12)
                        setPadding(dp(12), dp(10), dp(12), dp(10))
                    }
                    logBox.row(
                        label(build.logTail.joinToString("\n"), 11, ink).apply {
                            typeface = Typeface.MONOSPACE
                            textDirection = View.TEXT_DIRECTION_LTR
                            setLineSpacing(dp(3).toFloat(), 1f)
                        },
                    )
                    card.row(logBox, 4)
                }
            }
        }
    }

    private fun renderHeavyQueueBox(queue: RemoteHeavyQueueStatus, now: Long): View {
        val box = column().apply {
            background = rounded(amberBg, 12)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        box.row(label(getString(R.string.build_queue_title), 13, amber, true))
        val details = buildList {
            if (queue.waitingForMemory) {
                add(getString(R.string.build_queue_memory))
            } else if (queue.running.isNotEmpty()) {
                val summary = queue.running.joinToString(", ") { job ->
                    if (job.minutes > 0) "${job.kind} (${job.minutes}m)" else job.kind
                }
                add(getString(R.string.build_queue_running, summary))
            }
            if (queue.aheadCount > 0) {
                add(getString(R.string.build_queue_ahead, queue.aheadCount))
            }
            val waitedMs = (now - queue.since).coerceAtLeast(0L)
            if (waitedMs >= 5_000L) {
                add(getString(R.string.build_queue_waited, formatDuration(waitedMs)))
            }
        }
        if (details.isNotEmpty()) {
            box.row(label(details.joinToString("  ·  "), 13, ink), 4)
        }
        return box
    }

    private fun renderBuildJobRow(job: RemoteBuildJob): View {
        val container = column()
        val line = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val appName = variantDisplayName(job.variant)
        val kindText = when (job.action) {
            "apk" -> if (job.versionCode != null) "APK #${job.versionCode}" else "APK"
            "ota" -> "OTA"
            "skip" -> getString(R.string.build_job_no_change)
            else -> job.action.uppercase()
        }
        line.addView(
            label("$appName  ·  $kindText", 15, ink, true).apply {
                // The name is Latin, so the default alignment puts it against the badge in Hebrew.
                textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) },
        )
        val (badgeText, badgeColor) = jobStatusBadge(job)
        line.addView(label(badgeText, 13, badgeColor, true), LinearLayout.LayoutParams(-2, -2))
        container.row(line)
        job.reason?.takeIf(String::isNotBlank)?.let { reason ->
            container.row(
                label(reason, 13, muted).apply {
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                },
                2,
            )
        }
        return container
    }

    private fun jobStatusBadge(job: RemoteBuildJob): Pair<String, Int> {
        when (job.deliveryState) {
            "installed" -> return getString(R.string.build_job_delivery_installed) to success
            "staged", "imported" -> return getString(R.string.build_job_delivery_staged) to success
            "downloading" -> return getString(R.string.build_job_delivery_downloading) to accent
            "offered" -> return getString(R.string.build_job_delivery_offered) to accent
            "verifying" -> return getString(R.string.build_job_delivery_verifying) to accent
            "failed", "held" -> return getString(R.string.build_job_failed) to danger
        }
        return when (job.status) {
            "waiting-turn" -> getString(R.string.build_job_waiting_turn) to amber
            "building" -> getString(R.string.build_job_building) to accent
            "verifying" -> getString(R.string.build_job_verifying) to accent
            "published" -> getString(R.string.build_job_published) to success
            "skipped" -> getString(R.string.build_job_skipped) to muted
            "failed" -> getString(R.string.build_job_failed) to danger
            else -> getString(R.string.build_job_queued) to muted
        }
    }

    private fun variantDisplayName(variant: String): String =
        if (variant == "lite") "T3 Lite" else "T3Code+"

    private fun buildHeadline(build: RemoteAndroidBuild): String {
        if (build.state == "failed") return getString(R.string.build_headline_failed)
        if (build.state == "delivering") return getString(R.string.build_headline_delivering)
        if (build.heavyQueue?.state == "waiting") return getString(R.string.build_headline_heavy_queue)
        return when (build.stage) {
            "starting", "lock", "worktree" -> getString(R.string.build_headline_checkout)
            "install" -> getString(R.string.build_headline_install)
            "planner" -> getString(R.string.build_headline_planner)
            "delivering" -> getString(R.string.build_headline_delivering)
            else -> {
                val active = build.jobs.firstOrNull { it.variant == build.activeVariant }
                    ?: build.jobs.firstOrNull { it.status == "building" || it.status == "verifying" }
                if (active != null) {
                    val name = isolated(variantDisplayName(active.variant))
                    when {
                        active.status == "verifying" -> getString(R.string.build_headline_verifying, name)
                        active.action == "ota" -> getString(R.string.build_headline_ota, name)
                        else -> getString(R.string.build_headline_apk, name)
                    }
                } else {
                    getString(R.string.build_headline_building)
                }
            }
        }
    }

    private fun stageStepIndex(build: RemoteAndroidBuild): Int {
        if (build.state == "delivering") return 4
        return when (build.stage) {
            "starting", "lock", "worktree" -> 0
            "install" -> 1
            "planner" -> 2
            "delivering", "done" -> 4
            else -> 3
        }
    }

    private fun stepShortLabel(index: Int): String = when (index) {
        0 -> getString(R.string.build_step_checkout)
        1 -> getString(R.string.build_step_install)
        2 -> getString(R.string.build_step_plan)
        3 -> getString(R.string.build_step_build)
        else -> getString(R.string.build_step_deliver)
    }

    private fun formatDuration(ms: Long): String {
        val totalSeconds = (ms / 1000L).coerceAtLeast(0L)
        val hours = totalSeconds / 3600L
        val minutes = (totalSeconds % 3600L) / 60L
        val seconds = totalSeconds % 60L
        return when {
            hours > 0L -> getString(R.string.build_duration_hour, hours, minutes)
            minutes > 0L -> getString(R.string.build_duration_min, minutes, seconds)
            else -> getString(R.string.build_duration_sec, seconds)
        }
    }

    private fun formatLogFreshness(nowMs: Long, updatedAtMs: Long): String {
        val delta = (nowMs - updatedAtMs).coerceAtLeast(0L)
        return if (delta < 3_000L) {
            getString(R.string.build_log_updated_just_now)
        } else {
            getString(R.string.build_log_updated_ago, formatDuration(delta))
        }
    }

    private fun LinearLayout.addNotes(pkg: String, item: JSONObject) {
        row(divider(), 16)
        row(label(getString(R.string.update_changes), 18, ink, true), 16)
        val changes = item.optJSONArray("changes")
        if (changes == null || changes.length() == 0) {
            row(label(getString(R.string.update_no_changes), 15, muted), 8)
        } else {
            val notes = label("", 16, ink)
            fun lines(count: Int) = (0 until count).joinToString("\n") { "•  " + changes.getString(it).removePrefix("• ") }
            notes.setLineSpacing(dp(7).toFloat(), 1f)
            val expandedInitially = pkg in notesExpanded
            notes.text = lines(if (expandedInitially) changes.length() else minOf(4, changes.length()))
            row(notes, 12)
            if (changes.length() > 4) {
                val more = getString(R.string.update_more, changes.length())
                val toggle = action(if (expandedInitially) getString(R.string.update_less) else more, false) {}
                toggle.setOnClickListener {
                    val nowExpanded = if (pkg in notesExpanded) {
                        notesExpanded.remove(pkg)
                        false
                    } else {
                        notesExpanded.add(pkg)
                        true
                    }
                    notes.text = lines(if (nowExpanded) changes.length() else 4)
                    toggle.text = if (nowExpanded) getString(R.string.update_less) else more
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
        internal const val BUILD_CARD_TAG = "t3-build-monitor-card"
        private const val TOTAL_STEPS = 5
        private const val ACTIVE_POLL_MS = 3_000L
        private const val IDLE_POLL_MS = 15_000L
        private val ACTIVE_BUILD_STATES = setOf("building", "delivering")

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
            val width = (minOf(available, activity.dp(360)) - activity.dp(28)).coerceAtLeast(1)
            content.addView(notice, FrameLayout.LayoutParams(width, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                // Keep the app bar's back and navigation controls reachable during an update.
                topMargin = top + activity.dp(60)
            })
            val timeout = activity.getSystemService(AccessibilityManager::class.java)
                ?.getRecommendedTimeoutMillis(4_000, AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS)
                ?: 4_000
            notice.postDelayed({ content.removeView(notice) }, timeout.toLong())
        }
    }
}

private fun android.content.Context.dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
private fun View.dp(value: Int) = context.dp(value)
private fun View.rounded(color: Int, radiusDp: Int = 16) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radiusDp).toFloat()
}
