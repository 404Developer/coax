package app.coaxtv.player

import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Display
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader

/**
 * Hosts the shared interface in a transparent WebView, with native video
 * behind it (full screen, home stage) or above it (guide, cards, dock).
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var players: Players
    private lateinit var pairing: Pairing
    private lateinit var updater: Updater
    private lateinit var hearing: WifiManager.MulticastLock

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = FrameLayout(this).apply { setBackgroundColor(getColor(R.color.ink)) }
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        setContentView(root)

        players = Players(root, web, { id, type, data ->
            web.evaluateJavascript("window.coaxPlayerEvent && coaxPlayerEvent($id, '$type', ${org.json.JSONObject.quote(data)})", null)
        }, ::tune)
        val name = Settings.Global.getString(contentResolver, "device_name") ?: Build.MODEL
        pairing = Pairing(name) { caller, type, line ->
            runOnUiThread { web.evaluateJavascript("window.coaxPairEvent && coaxPairEvent($caller, '$type', ${org.json.JSONObject.quote(line)})", null) }
        }
        updater = Updater(this) { type, value ->
            runOnUiThread { web.evaluateJavascript("window.coaxUpdateEvent && coaxUpdateEvent('$type', '$value')", null) }
        }
        hearing = applicationContext.getSystemService(WifiManager::class.java).createMulticastLock("coax-pairing").apply { setReferenceCounted(false) }
        web.setBackgroundColor(Color.TRANSPARENT)
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // The page is served from a secure origin; logos and programme
            // artwork often are not.
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            textZoom = 100
            // The interface is laid out for a 1920-wide screen at any density.
            useWideViewPort = true
            loadWithOverviewMode = true
            minimumFontSize = 1
            minimumLogicalFontSize = 1
        }
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        web.addJavascriptInterface(Bridge(this, players, pairing, updater), "CoaxNative")

        val assets = WebViewAssetLoader.AssetsPathHandler(this)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                if (url.host != HOST) return null
                if (url.path == "/__net__") return Net.fetch(url.getQueryParameter("u"), url.getQueryParameter("h"))
                return assets.handle("www${url.path}") ?: WebResourceResponse("text/plain", null, 404, "Not Found", emptyMap(), null)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = request.url.host != HOST

            // Usually the system reclaiming memory. Start the interface again.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                players.closeAll()
                recreate()
                return true
            }
        }
        web.isFocusableInTouchMode = true
        web.requestFocus()
        web.loadUrl("https://$HOST/index.html")
    }

    /** Remotes report these keys in ways a page can't see or tell apart. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER || event.keyCode == KeyEvent.KEYCODE_BUTTON_A) {
            return super.dispatchKeyEvent(
                KeyEvent(event.downTime, event.eventTime, event.action, KeyEvent.KEYCODE_ENTER, event.repeatCount, event.metaState, event.deviceId, 28, event.flags, event.source),
            )
        }
        val action = ACTIONS[event.keyCode] ?: return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) web.evaluateJavascript("window.coaxAction && coaxAction('$action')", null)
        return true
    }

    /** Sets the screen to a channel's rate of pictures, or back to the TV's own choice. */
    private fun tune(pictures: Float?) {
        @Suppress("DEPRECATION") val display = windowManager.defaultDisplay ?: return
        fun Display.Mode.plain() = Rate.Mode(modeId, physicalWidth, physicalHeight, refreshRate)
        val wanted = if (pictures == null) 0 else Rate.pick(display.supportedModes.map { it.plain() }, display.mode.plain(), pictures)?.id ?: return
        if (window.attributes.preferredDisplayModeId != wanted) window.attributes = window.attributes.apply { preferredDisplayModeId = wanted }
    }

    /** The page asks for this while it is on screen. */
    fun listen(on: Boolean, giving: Boolean = false) {
        if (on && !isDestroyed) {
            hearing.acquire()
            pairing.start(giving)
        } else {
            pairing.stop()
            if (hearing.isHeld) hearing.release()
        }
    }

    override fun onStart() {
        super.onStart()
        web.onResume()
        web.visibility = View.VISIBLE
    }

    /** Leaving the app gives the account's connections back at once. */
    override fun onStop() {
        players.closeAll()
        listen(false)
        web.visibility = View.INVISIBLE
        web.onPause()
        super.onStop()
    }

    override fun onDestroy() {
        players.closeAll()
        listen(false)
        updater.close()
        web.destroy()
        super.onDestroy()
    }

    private companion object {
        const val HOST = "coax.androidplatform.net"
        val ACTIONS = mapOf(
            KeyEvent.KEYCODE_BACK to "back",
            KeyEvent.KEYCODE_BUTTON_B to "back",
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "playpause",
            KeyEvent.KEYCODE_HEADSETHOOK to "playpause",
            KeyEvent.KEYCODE_MEDIA_PLAY to "play",
            KeyEvent.KEYCODE_MEDIA_PAUSE to "pause",
            KeyEvent.KEYCODE_MEDIA_STOP to "stop",
            KeyEvent.KEYCODE_MEDIA_REWIND to "rewind",
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "forward",
            KeyEvent.KEYCODE_CHANNEL_UP to "chup",
            KeyEvent.KEYCODE_CHANNEL_DOWN to "chdown",
            KeyEvent.KEYCODE_PAGE_UP to "chup",
            KeyEvent.KEYCODE_PAGE_DOWN to "chdown",
            KeyEvent.KEYCODE_LAST_CHANNEL to "last",
            KeyEvent.KEYCODE_GUIDE to "guide",
            KeyEvent.KEYCODE_INFO to "info",
            KeyEvent.KEYCODE_SEARCH to "search",
            KeyEvent.KEYCODE_PROG_RED to "red",
            KeyEvent.KEYCODE_PROG_GREEN to "green",
            KeyEvent.KEYCODE_PROG_YELLOW to "yellow",
            KeyEvent.KEYCODE_PROG_BLUE to "blue",
        )
    }
}
