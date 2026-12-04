package org.plentysoftware.connect.app

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import org.fossify.commons.helpers.ensureBackgroundThread
import org.plentysoftware.ui.PlentyChoice
import org.plentysoftware.ui.PlentyDialogs
import org.plentysoftware.ui.choose

/**
 * Two-step sign-in (Plenty Connect 0.13): when you sign in to the server's web page with your passphrase, the page
 * shows a number and this app asks "Is this you?" with three numbers to pick from. The right one signs the page in;
 * another one, or No, blocks it. A phone can't be woken for it, so the app asks whenever it's open, checking every
 * few seconds while you look at it. Servers before 0.13 don't have it, and are left alone.
 */
object TwoStep {
    private const val EVERY_MS = 3_000L
    private val main = Handler(Looper.getMainLooper())
    private var current: Activity? = null
    private var checking = false
    private var unsupported = false
    private val asked = HashSet<String>()
    private val skipped = HashSet<String>()

    private val tick = object : Runnable {
        override fun run() {
            val a = current ?: return
            check(a)
            main.postDelayed(this, EVERY_MS)
        }
    }

    fun resumed(activity: Activity) {
        // closed without an answer last time: ask again now the app is open again (the page may still be waiting)
        asked.removeAll(skipped)
        skipped.clear()
        current = activity
        main.removeCallbacks(tick)
        main.post(tick)
    }

    fun paused(activity: Activity) {
        if (current === activity) {
            current = null
            main.removeCallbacks(tick)
        }
    }

    private fun check(activity: Activity) {
        if (checking || unsupported || !Api.client(activity).isJoined) return
        checking = true
        ensureBackgroundThread {
            val waiting = try {
                (Api.client(activity).call("GET", "/api/v1/two-step", null) as? kotlinx.serialization.json.JsonObject).list("waiting")
            } catch (e: Exception) {
                // an older server: no two-step there, so stop asking until the app is opened again
                if (e.message?.contains("Nothing here", ignoreCase = true) == true) unsupported = true
                emptyList()
            }
            main.post {
                checking = false
                val next = waiting.firstOrNull { it.str("id") !in asked } ?: return@post
                if (current === activity && !activity.isFinishing && !activity.isDestroyed) ask(activity, next)
            }
        }
    }

    private fun ask(activity: Activity, w: kotlinx.serialization.json.JsonObject) {
        val id = w.str("id") ?: return
        asked.add(id)
        val browser = w.str("browser") ?: activity.getString(R.string.cn_ts_a_browser)
        val where = if (w.bool("home")) activity.getString(R.string.cn_ts_from_home, browser)
        else activity.getString(R.string.cn_ts_from_away, browser, w.str("address") ?: "?")
        val numbers = (w["choices"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content } ?: emptyList()
        val choices = numbers.map { n -> PlentyChoice(n, activity.getString(R.string.cn_ts_pick_info)) { answer(activity, id, Api.obj("number" to n.toInt())) } } +
            PlentyChoice(activity.getString(R.string.cn_ts_no), activity.getString(R.string.cn_ts_no_info), danger = true) { answer(activity, id, Api.obj("no" to true)) }
        PlentyDialogs.choose(activity, activity.getString(R.string.cn_ts_title), "$where\n\n${activity.getString(R.string.cn_ts_body)}", choices)
            // closed without an answer: asked again the next time the app is opened
            ?.setOnCancelListener { skipped.add(id) }
    }

    private fun answer(activity: Activity, id: String, body: kotlinx.serialization.json.JsonObject) {
        Api.call(activity, "POST", "/api/v1/two-step/$id", body) { out, problem ->
            val text = when {
                out != null && out.bool("signedIn") -> activity.getString(R.string.cn_ts_yes_done)
                out != null -> activity.getString(R.string.cn_ts_no_done)
                else -> problem ?: activity.getString(R.string.cn_failed, "?")
            }
            Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
        }
    }

    /** Opened again: a server updated since can ask now. */
    fun reset() {
        unsupported = false
    }
}
