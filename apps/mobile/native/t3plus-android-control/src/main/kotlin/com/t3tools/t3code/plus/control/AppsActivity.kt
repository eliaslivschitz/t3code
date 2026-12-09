package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.LauncherApps
import android.content.pm.ResolveInfo
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.UserHandle
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.GridView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

class AppsActivity : Activity() {
    private class Entry(val label: String, val component: ComponentName, val info: ResolveInfo) { var icon: Drawable? = null }

    private val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    private var apps = emptyList<Entry>()
    private var shown = emptyList<Entry>()
    private lateinit var search: EditText
    private lateinit var adapter: BaseAdapter

    private val packages = object : LauncherApps.Callback() {
        override fun onPackageAdded(pkg: String, user: UserHandle) = reload()
        override fun onPackageRemoved(pkg: String, user: UserHandle) = reload()
        override fun onPackageChanged(pkg: String, user: UserHandle) = reload()
        override fun onPackagesAvailable(pkgs: Array<out String>, user: UserHandle, replacing: Boolean) = reload()
        override fun onPackagesUnavailable(pkgs: Array<out String>, user: UserHandle, replacing: Boolean) = reload()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dp = resources.displayMetrics.density
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#0B0E14"))
        }
        search = EditText(this).apply {
            setHint(R.string.apps_search_hint)
            setSingleLine()
            setTextColor(Color.WHITE)
            setHintTextColor(Color.parseColor("#8B949E"))
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            background = GradientDrawable().apply { cornerRadius = 28 * dp; setColor(Color.parseColor("#1C2230")) }
            setPadding((20 * dp).toInt(), 0, (20 * dp).toInt(), 0)
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable) = applyFilter()
                override fun beforeTextChanged(s: CharSequence, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence, a: Int, b: Int, c: Int) = Unit
            })
            setOnEditorActionListener { v, _, _ ->
                getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(v.windowToken, 0); true
            }
        }
        root.addView(search, LinearLayout.LayoutParams(-1, (56 * dp).toInt()).apply { setMargins((16 * dp).toInt(), (16 * dp).toInt(), (16 * dp).toInt(), (8 * dp).toInt()) })

        val iconPx = (56 * dp).toInt()
        adapter = object : BaseAdapter() {
            override fun getCount() = shown.size
            override fun getItem(i: Int) = shown[i]
            override fun getItemId(i: Int) = i.toLong()
            override fun getView(i: Int, convertView: View?, parent: ViewGroup): View {
                val cell = convertView as LinearLayout? ?: LinearLayout(this@AppsActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER_HORIZONTAL
                    setPadding(0, (8 * dp).toInt(), 0, (8 * dp).toInt())
                    addView(ImageView(context), LinearLayout.LayoutParams(iconPx, iconPx))
                    addView(TextView(context).apply {
                        setTextColor(Color.WHITE); textSize = 12f; gravity = Gravity.CENTER
                        maxLines = 2; ellipsize = TextUtils.TruncateAt.END
                    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = (4 * dp).toInt() })
                }
                val app = shown[i]
                (cell.getChildAt(0) as ImageView).setImageDrawable(app.icon ?: app.info.loadIcon(packageManager).also { app.icon = it })
                (cell.getChildAt(1) as TextView).text = app.label
                cell.contentDescription = app.label
                return cell
            }
        }
        val grid = GridView(this).apply {
            numColumns = 4
            setPadding((8 * dp).toInt(), 0, (8 * dp).toInt(), (8 * dp).toInt())
            clipToPadding = false
            adapter = this@AppsActivity.adapter
            setOnItemClickListener { _, _, i, _ -> open(shown[i]) }
        }
        root.addView(grid, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root.padForSystemBars())

        reload()
        getSystemService(LauncherApps::class.java).registerCallback(packages, Handler(Looper.getMainLooper()))
    }

    override fun onDestroy() {
        getSystemService(LauncherApps::class.java).unregisterCallback(packages)
        super.onDestroy()
    }

    private fun reload() {
        apps = packageManager.queryIntentActivities(launcher, 0)
            .filter { it.activityInfo.packageName != packageName }
            .map { Entry(it.loadLabel(packageManager).toString(), ComponentName(it.activityInfo.packageName, it.activityInfo.name), it) }
        applyFilter()
    }

    private fun applyFilter() {
        val q = search.text.toString().trim()
        shown = apps.filter { q.isEmpty() || it.label.contains(q, ignoreCase = true) }.sortedBy { it.label.lowercase() }
        adapter.notifyDataSetChanged()
    }

    private fun open(app: Entry) {
        try {
            startActivity(Intent(launcher).setComponent(app.component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Toast.makeText(this, getString(R.string.apps_cannot_open, app.label), Toast.LENGTH_SHORT).show()
        }
    }
}
