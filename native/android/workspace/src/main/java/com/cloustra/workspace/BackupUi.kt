package com.cloustra.workspace

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import kotlin.math.roundToInt

internal enum class BackupTone(val foreground: Int, val background: Int) {
    PINE(R.color.workspace_positive, R.color.workspace_positive_soft),
    BLUE(R.color.workspace_accent, R.color.workspace_selection),
    GOLD(R.color.workspace_attention, R.color.workspace_attention_soft),
    VIOLET(R.color.workspace_violet, R.color.workspace_violet_soft),
    ROSE(R.color.workspace_danger, R.color.workspace_danger_soft),
    SLATE(R.color.workspace_muted, R.color.workspace_inset)
}

internal val MigrationApp.tone get() = if (this == MigrationApp.WECHAT) BackupTone.PINE else BackupTone.BLUE
internal val MigrationApp.icon get() = if (this == MigrationApp.WECHAT) R.drawable.backup_wechat else R.drawable.backup_qq

/** Native surfaces shared by the backup overview and its restore flow. Dimensions here are dp or sp. */
internal class BackupUi(private val activity: Activity, private val colors: Context = activity) {
    private fun themeColor(attribute: Int): Int {
        val value = android.util.TypedValue()
        check(colors.theme.resolveAttribute(attribute, value, true))
        return value.data
    }

    val ink = colors.getColor(R.color.workspace_ink)
    val muted = colors.getColor(R.color.workspace_muted)
    val accent = themeColor(android.R.attr.colorAccent)
    val solid = themeColor(R.attr.workspaceSolid)
    val selection = themeColor(R.attr.workspaceSelection)
    val positive = colors.getColor(R.color.workspace_positive)
    val warning = colors.getColor(R.color.workspace_attention)
    val paper = colors.getColor(R.color.workspace_canvas)
    val line = colors.getColor(R.color.workspace_line)
    val surface = colors.getColor(R.color.workspace_surface)
    fun toneSurface(tone: BackupTone) = if (tone == BackupTone.BLUE) selection else colors.getColor(tone.background)
    private val density get() = activity.resources.displayMetrics.density
    fun dp(value: Int) = (value * density).roundToInt()

    fun shape(color: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    fun horizontal() = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
    fun pad(view: View, left: Int, top: Int, right: Int, bottom: Int) =
        view.setPadding(dp(left), dp(top), dp(right), dp(bottom))
    fun add(parent: LinearLayout, child: View, top: Int = 0) {
        parent.addView(child, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) })
    }
    fun flex(parent: LinearLayout, child: View, left: Int = 0) {
        parent.addView(child, LinearLayout.LayoutParams(0, -2, 1f).apply { leftMargin = dp(left) })
    }

    fun label(value: String, size: Int, color: Int = ink, bold: Boolean = false) = TextView(activity).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        includeFontPadding = false
        setLineSpacing(dp(2).toFloat(), 1f)
    }

    fun icon(drawable: Int, color: Int? = null) = ImageView(activity).apply {
        setImageResource(drawable)
        if (color != null) imageTintList = ColorStateList.valueOf(color)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun tileIcon(drawable: Int, tone: BackupTone, size: Int = 36) = FrameLayout(activity).apply {
        background = shape(toneSurface(tone), 11)
        addView(icon(drawable, if (tone == BackupTone.BLUE) accent else colors.getColor(tone.foreground)), FrameLayout.LayoutParams(dp(size - 14), dp(size - 14), Gravity.CENTER))
    }

    fun press(view: View, description: String, action: () -> Unit) {
        view.isFocusable = true
        view.contentDescription = description
        view.setOnClickListener { action() }
        view.foreground = RippleDrawable(ColorStateList.valueOf((accent and 0x00ffffff) or 0x26000000), null, shape(surface, 12))
        view.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = "android.widget.Button"
            }
        }
    }

    private fun tool(drawable: Int, name: String, action: () -> Unit) = FrameLayout(activity).apply {
        addView(icon(drawable, ink), FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER))
        press(this, name, action)
    }

    @Suppress("DEPRECATION")
    fun page(title: String, backLabel: String, toolIcon: Int? = null, toolLabel: String = "", action: (() -> Unit)? = null): LinearLayout {
        activity.title = title
        activity.window.apply {
            statusBarColor = paper
            navigationBarColor = paper
            // Icon appearance follows the day/night Activity theme.
        }
        val root = column().apply { fitsSystemWindows = true; setBackgroundColor(paper) }
        val nav = horizontal()
        pad(nav, 4, 1, 4, 1)
        nav.addView(tool(R.drawable.backup_back, backLabel, activity::finish), dp(48), dp(48))
        flex(nav, label(title, 19, bold = true).apply { gravity = Gravity.CENTER })
        nav.addView(if (toolIcon != null && action != null) tool(toolIcon, toolLabel, action) else View(activity), dp(48), dp(48))
        add(root, nav)
        val scroll = ScrollView(activity).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        val wrapper = FrameLayout(activity)
        val body = column()
        pad(body, 16, 8, 16, 28)
        val width = minOf(activity.resources.displayMetrics.widthPixels, dp(620))
        wrapper.addView(body, FrameLayout.LayoutParams(width, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL))
        scroll.addView(wrapper)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        activity.setContentView(root)
        return body
    }

    fun section(parent: LinearLayout, title: String) {
        add(parent, label(title, 18, bold = true).apply { pad(this, 2, 0, 0, 10) }, 22)
    }

    fun panel() = column().apply { background = shape(surface, 17, line) }

    fun divider(parent: LinearLayout, indent: Int = 16) {
        parent.addView(View(activity).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, dp(1)).apply {
            leftMargin = dp(indent)
            rightMargin = dp(16)
        })
    }

    fun row(group: LinearLayout, title: String, drawable: Int, tone: BackupTone, detail: String = "",
            state: String = "", stateColor: Int = muted, action: () -> Unit) {
        if (group.childCount > 0) divider(group, 63)
        val row = horizontal()
        row.minimumHeight = dp(58)
        pad(row, 14, 10, 12, 10)
        row.addView(tileIcon(drawable, tone), dp(36), dp(36))
        val words = column()
        add(words, label(title, 16, bold = true))
        if (detail.isNotBlank()) add(words, label(detail, 13, muted), 4)
        flex(row, words, 12)
        if (state.isNotBlank()) row.addView(label(state, 13, stateColor).apply { pad(this, 6, 0, 3, 0) })
        row.addView(icon(R.drawable.backup_next, muted), dp(15), dp(16))
        press(row, listOf(title, detail, state).filter(String::isNotBlank).joinToString("，"), action)
        add(group, row)
    }

    fun button(title: String, primary: Boolean = false, action: () -> Unit) = label(title, 16, if (primary) Color.WHITE else accent, true).apply {
        gravity = Gravity.CENTER
        minHeight = dp(48)
        pad(this, 12, 8, 12, 8)
        background = shape(if (primary) solid else selection, 13)
        press(this, title, action)
        contentDescription = null
        setTextColor(ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
            intArrayOf(if (primary) Color.LTGRAY else muted, if (primary) Color.WHITE else accent)))
    }

    fun toggle(title: String, checked: Boolean) = Switch(activity).apply {
        text = title
        textSize = 15f
        setTextColor(ink)
        showText = false
        minHeight = dp(48)
        switchPadding = dp(12)
        isChecked = checked
    }

    fun sheet(title: String, description: String = "", populate: (Dialog, LinearLayout) -> Unit): Dialog {
        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val body = column()
        val radius = dp(24).toFloat()
        body.background = GradientDrawable().apply {
            setColor(surface)
            cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
        }
        pad(body, 20, 8, 20, 20)
        val handle = View(activity).apply { background = shape(line, 3); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        body.addView(handle, LinearLayout.LayoutParams(dp(36), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL; bottomMargin = dp(8) })
        val head = horizontal()
        flex(head, label(title, 23, bold = true))
        head.addView(tool(R.drawable.backup_close, mobileText("关闭", "Close"), dialog::dismiss), dp(48), dp(48))
        add(body, head)
        if (description.isNotBlank()) add(body, label(description, 14, muted).apply { pad(this, 0, 0, 0, 8) })
        val scroll = ScrollView(activity).apply { isVerticalScrollBarEnabled = false }
        val contents = column()
        scroll.addView(contents)
        add(body, scroll)
        populate(dialog, contents)
        dialog.setContentView(body)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM)
            setLayout(minOf(activity.resources.displayMetrics.widthPixels, dp(580)), ViewGroup.LayoutParams.WRAP_CONTENT)
            navigationBarColor = surface
            @Suppress("DEPRECATION")
            decorView.systemUiVisibility = if (activity.resources.getBoolean(R.bool.workspace_light_bars)) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0
        }
        dialog.show()
        return dialog
    }
}
