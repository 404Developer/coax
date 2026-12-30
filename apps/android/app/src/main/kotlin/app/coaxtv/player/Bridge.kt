package app.coaxtv.player

import android.app.ActivityManager
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.os.Build
import android.webkit.JavascriptInterface

/** What the page can call. Calls arrive on a WebView thread. */
class Bridge(private val activity: MainActivity, private val players: Players, private val pairing: Pairing, private val updater: Updater) {
    private fun ui(work: () -> Unit) = activity.runOnUiThread(work)

    /**
     * How many videos can play at once. Software decoders claim dozens, so past
     * two only what the hardware says counts, and each needs memory for its buffer.
     */
    @JavascriptInterface
    fun decoders(): Int {
        // Emulators report too little to test with.
        if (BuildConfig.DEBUG) activity.intent.getIntExtra("decoders", 0).let { if (it > 0) return it }
        val manager = activity.getSystemService(ActivityManager::class.java)
        if (manager.isLowRamDevice) return 1
        val codecs = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { !it.isEncoder && it.supportedTypes.any { type -> type.equals("video/avc", ignoreCase = true) } }
        fun most(of: List<MediaCodecInfo>) = of.maxOfOrNull { it.getCapabilitiesForType("video/avc").maxSupportedInstances } ?: 1
        val room = manager.largeMemoryClass / 40
        return maxOf(most(codecs).coerceAtMost(2), most(codecs.filter(::hardware)).coerceAtMost(room)).coerceIn(1, 9)
    }

    private fun hardware(codec: MediaCodecInfo) =
        if (Build.VERSION.SDK_INT >= 29) codec.isHardwareAccelerated
        else !codec.name.startsWith("OMX.google.") && !codec.name.startsWith("c2.android.")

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

    /** Closes it, and leaves the last picture up until [drop]. */
    @JavascriptInterface
    fun hold(id: Int) = ui { players.hold(id) }

    @JavascriptInterface
    fun drop(id: Int) = ui { players.drop(id) }

    /** Milliseconds a channel should have in hand after it ran dry. */
    @JavascriptInterface
    fun cushion(id: Int, most: Int) = ui { players[id]?.cushion(most) }

    /** Whether the screen follows the channel's own rate of pictures. */
    @JavascriptInterface
    fun match(on: Boolean) = ui { players.matching = on }

    /** Whether other devices may find this TV, to give it their sources. */
    @JavascriptInterface
    fun pairing(on: Boolean) = ui { activity.listen(on) }

    /** Looks for devices to give this TV's sources to. `pairing(false)` ends that, too. */
    @JavascriptInterface
    fun giving() = ui { activity.listen(true, giving = true) }

    /** What other devices call this TV. */
    @JavascriptInterface
    fun deviceName() = pairing.name

    @JavascriptInterface
    fun pairOpen(caller: Int, address: String, port: Int) = pairing.open(caller, address, port)

    @JavascriptInterface
    fun pairSend(caller: Int, line: String) = pairing.send(caller, line)

    @JavascriptInterface
    fun pairClose(caller: Int) = pairing.close(caller)

    @JavascriptInterface
    fun update(url: String) = ui { updater.install(url) }

    @JavascriptInterface
    fun exit() = ui { activity.finish() }
}
