package app.coaxtv.player

import android.app.Activity
import android.app.ActivityManager
import android.media.MediaCodecList
import android.webkit.JavascriptInterface

/** What the page can call. Calls arrive on a WebView thread. */
class Bridge(private val activity: Activity, private val players: Players) {
    private fun ui(work: () -> Unit) = activity.runOnUiThread(work)

    /** How many videos can play at once: two needs hardware that says so. */
    @JavascriptInterface
    fun decoders(): Int {
        val manager = activity.getSystemService(ActivityManager::class.java)
        if (manager.isLowRamDevice) return 1
        val instances = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { !it.isEncoder && it.supportedTypes.any { type -> type.equals("video/avc", ignoreCase = true) } }
            .maxOfOrNull { it.getCapabilitiesForType("video/avc").maxSupportedInstances } ?: 1
        return instances.coerceIn(1, 2)
    }

    @JavascriptInterface
    fun open(id: Int, url: String, kind: String, headers: String, main: Boolean) = ui { players.open(id, url, kind, headers, main) }

    @JavascriptInterface
    fun place(id: Int, layout: String, x: Float, y: Float, width: Float, height: Float) = ui { players.place(id, layout, x, y, width, height) }

    @JavascriptInterface
    fun sound(id: Int, volume: Float, muted: Boolean) = ui { players[id]?.sound(volume, muted) }

    @JavascriptInterface
    fun play(id: Int) = ui { players[id]?.resume() }

    @JavascriptInterface
    fun pause(id: Int) = ui { players[id]?.pause() }

    @JavascriptInterface
    fun seek(id: Int, seconds: Int) = ui { players[id]?.seek(seconds) }

    @JavascriptInterface
    fun live(id: Int) = ui { players[id]?.live() }

    @JavascriptInterface
    fun select(id: Int, kind: String, track: String?) = ui { players[id]?.select(kind, track) }

    @JavascriptInterface
    fun close(id: Int) = ui { players.close(id) }

    @JavascriptInterface
    fun exit() = ui { activity.finish() }
}
