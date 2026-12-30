package app.coaxtv.player

import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.DefaultAllocator
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.SubtitleView
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

private val MISSING = setOf(404, 410, 416)
private val MOVIE = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build()

typealias Report = (id: Int, type: String, data: String) -> Unit

/** The channels on screen and at most one preview, placed where the page says. */
class Players(private val root: FrameLayout, private val web: View, private val report: Report, private val tune: (Float?) -> Unit) {
    private val open = mutableMapOf<Int, Stream>()
    private val above = mutableSetOf<Int>()
    /** Last pictures of channels that are being fetched again. */
    private val held = mutableMapOf<Int, View>()
    private val clock = Handler(Looper.getMainLooper())

    /** Whether the screen follows the rate of the channel that fills it. */
    var matching = false
        set(value) { field = value; follow() }

    /** Changing the screen blanks it, so it only goes back once nothing has filled it for a while. */
    private fun follow() {
        clock.removeCallbacksAndMessages(null)
        val filling = open.values.find { it.fills }
        val rate = filling?.rate
        if (matching && filling != null) { if (rate != null) tune(rate) } else clock.postDelayed({ tune(null) }, if (matching) 5000 else 0)
    }

    operator fun get(id: Int) = open[id]

    fun open(id: Int, url: String, kind: String, headers: String, main: Boolean) {
        open[id] = Stream(root.context, id, url, kind == "hls", JSONObject(headers), main, report, ::follow)
    }

    /**
     * Positions are fractions of the page's width, whatever the density. Views
     * change places in the stack but never leave it: detaching one would destroy
     * its surface, and not every decoder survives being given another.
     */
    fun place(id: Int, layout: String, x: Float, y: Float, width: Float, height: Float) {
        val stream = open[id]
        val view = stream?.view ?: held[id] ?: return
        val over = layout == "over"
        stream?.fit(layout == "cover" || width > 0.6f)
        stream?.watched = layout == "cover" || layout == "tile"
        if (stream != null && stream.fills != (layout == "cover")) {
            stream.fills = layout == "cover"
            follow()
        }
        val unit = root.width.toFloat()
        val place = if (layout == "cover") {
            FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)
        } else {
            FrameLayout.LayoutParams(Math.round(width * unit), Math.round(height * unit)).apply {
                leftMargin = Math.round(x * unit)
                topMargin = Math.round(y * unit)
            }
        }
        if (view.parent == null) root.addView(view, if (over) root.childCount else 0, place) else view.layoutParams = place
        if (over && above.add(id)) {
            view.bringToFront()
        } else if (!over && above.remove(id)) {
            web.bringToFront()
            above.forEach { (open[it]?.view ?: held[it])?.bringToFront() }
        }
    }

    fun close(id: Int) {
        above.remove(id)
        open.remove(id)?.run { close(); drop() }
        follow()
        report(id, "closed", "")
    }

    /** Closes the channel, but leaves its last picture on screen. */
    fun hold(id: Int) {
        open.remove(id)?.let { it.close(); held[id] = it.view }
        report(id, "closed", "")
    }

    fun drop(id: Int) {
        above.remove(id)
        held.remove(id)?.let(root::removeView)
        follow()
    }

    fun closeAll() {
        open.keys.toList().forEach(::close)
        held.keys.toList().forEach(::drop)
    }
}

/**
 * Never repeats a refused request: that is how an account over its limit gets
 * locked. Reconnecting is the interface's decision, which counts connections.
 * A missing piece of a playlist is normal at the live edge and worth another try.
 */
@OptIn(UnstableApi::class)
private class Patience(private val tries: Int) : DefaultLoadErrorHandlingPolicy(tries) {
    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val refused = generateSequence<Throwable>(info.exception) { it.cause }.any { it is HttpDataSource.InvalidResponseCodeException && it.responseCode in 400..499 && it.responseCode !in MISSING }
        return if (refused || info.errorCount > tries) C.TIME_UNSET else super.getRetryDelayMsFor(info)
    }
}

/** Starts fast, and after running dry waits for as much as this channel has shown to need. */
@OptIn(UnstableApi::class)
private class Thrift(most: Int, bytes: Int) :
    DefaultLoadControl(DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE), 15_000, 15_000, most, most, 800, 800, 2_500, 2_500, bytes, false, false, 0, false) {
    @Volatile var cushion = 0L

    override fun shouldStartPlayback(at: LoadControl.Parameters): Boolean {
        val short = at.rebuffering && at.bufferedDurationUs < cushion * 1000 && SystemClock.elapsedRealtime() - at.lastRebufferRealtimeMs < 10_000
        return !short && super.shouldStartPlayback(at)
    }
}

@OptIn(UnstableApi::class)
class Stream(
    context: Context, private val id: Int, url: String, private val hls: Boolean, headers: JSONObject, main: Boolean,
    private val report: Report, private val measured: () -> Unit,
) : Player.Listener {
    val view = FrameLayout(context).apply { setBackgroundColor(Color.BLACK) }
    private val frame = AspectRatioFrameLayout(context)
    private val subtitles = SubtitleView(context).apply { setUserDefaultStyle(); setUserDefaultTextSize() }
    private val player: ExoPlayer
    private val clock = Handler(Looper.getMainLooper())
    private var started = false
    private var startedAt = 0L
    private var startedFrom = 0L
    private var frames = 0
    private var stuckFor = 0
    private val load = Thrift(if (main) 50_000 else 20_000, if (main) C.LENGTH_UNSET else 16 shl 20)
    private val notes = Notes()

    /** Whether it is the one picture on the whole screen. */
    var fills = false
    /** Pictures a second, once enough have been seen. */
    @Volatile var rate: Float? = null
        private set
    private val due = LongArray(48)
    private var counted = 0

    init {
        val surface = SurfaceView(context)
        frame.addView(surface, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.addView(frame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, android.view.Gravity.CENTER))
        view.addView(subtitles, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        frame.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT

        val http = DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(12_000).setReadTimeoutMs(12_000)
        val others = mutableMapOf<String, String>()
        for (name in headers.keys()) {
            if (name.equals("User-Agent", ignoreCase = true)) http.setUserAgent(headers.getString(name)) else others[name] = headers.getString(name)
        }
        http.setDefaultRequestProperties(others)

        player = ExoPlayer.Builder(context, DefaultRenderersFactory(context).setEnableDecoderFallback(true)).setLoadControl(load).build()
        player.addListener(this)
        player.setVideoSurfaceView(surface)
        // On the player's own thread, for every picture.
        player.setVideoFrameMetadataListener { time, _, _, _ ->
            if (counted < due.size) {
                due[counted++] = time
                if (counted == due.size) Rate.measure(due)?.let { rate = it; clock.post(measured) } ?: run { counted = 0 }
            }
        }
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setPreferredAudioLanguage(Locale.getDefault().language)
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, !main)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .apply { if (!main) setMaxVideoSize(1280, 720) }
            .build()
        val item = MediaItem.fromUri(url)
        // The container is recognised from its bytes: sources mislabel streams.
        // FLAG_DETECT_ACCESS_UNITS must stay off: where frames are already marked,
        // it hands them over in halves, and some decoders stop after a few.
        val flags = DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES
        player.setMediaSource(
            if (hls) HlsMediaSource.Factory(http).setLoadErrorHandlingPolicy(Patience(3)).createMediaSource(item)
            else ProgressiveMediaSource.Factory(DataSource.Factory { LiveSource(http, notes) }, DefaultExtractorsFactory().setTsExtractorFlags(flags)).setLoadErrorHandlingPolicy(Patience(0)).createMediaSource(item),
        )
        player.volume = 0f
        player.playWhenReady = true
        player.prepare()
    }

    private fun send(type: String, vararg data: Pair<String, Any?>) = report(id, type, JSONObject(data.toMap()).toString())

    /** Decoders can hang: data keeps coming, but no picture. Seconds in a row. */
    private fun watch(): Int {
        val counters = player.videoDecoderCounters
        counters?.ensureUpdated()
        val shown = counters?.let { it.renderedOutputBufferCount + it.skippedOutputBufferCount + it.droppedBufferCount } ?: 0
        val waiting = player.playWhenReady && player.playbackState == Player.STATE_BUFFERING && player.totalBufferedDuration > 4000
        val frozen = player.isPlaying && player.currentTracks.isTypeSelected(C.TRACK_TYPE_VIDEO) && shown == frames
        frames = shown
        stuckFor = if (waiting || frozen) stuckFor + 1 else 0
        return stuckFor
    }

    private val tick = object : Runnable {
        override fun run() {
            if (watch() >= 10) return send("failed", "kind" to "server", "message" to "The picture stopped.")
            val live = if (hls) player.currentLiveOffset.takeIf { it != C.TIME_UNSET && player.duration != C.TIME_UNSET }?.let { player.duration - player.currentPosition } ?: 0
            else SystemClock.elapsedRealtime() - startedAt - (player.currentPosition - startedFrom)
            send(
                "state",
                "paused" to !player.playWhenReady,
                "buffering" to (player.playbackState == Player.STATE_BUFFERING),
                "behind" to (live / 1000).coerceAtLeast(0).let { if (it < 4) 0 else it },
                // A raw transport stream can be paused, but not rewound.
                "rewindable" to if (hls && player.isCurrentMediaItemSeekable) player.currentPosition / 1000 else 0,
                "stats" to stats(),
            )
            clock.postDelayed(this, 1000)
        }
    }

    private fun stats() = JSONObject().apply {
        val counters = player.videoDecoderCounters
        val dropped = counters?.droppedBufferCount ?: 0
        put("width", player.videoFormat?.width ?: 0)
        put("height", player.videoFormat?.height ?: 0)
        put("pictures", (counters?.renderedOutputBufferCount ?: 0) + dropped)
        put("dropped", dropped)
        put("ahead", player.totalBufferedDuration / 1000.0)
        put("formats", listOfNotNull(name(player.videoFormat, "video"), name(player.audioFormat, "sound")).joinToString(", "))
        put("joins", notes.joins)
        put("repairs", notes.repairs)
        put("quiet", notes.quiet / 1000.0)
        view.display?.let { put("screen", it.refreshRate.toDouble()) }
    }

    private fun name(format: Format?, what: String): String? {
        val type = format?.sampleMimeType?.substringAfter('/') ?: return null
        return "${NAMES[type] ?: type.uppercase()} $what"
    }

    private fun begin() {
        if (started) return
        started = true
        startedAt = SystemClock.elapsedRealtime()
        startedFrom = player.currentPosition
        send("playing")
        clock.postDelayed(tick, 500)
    }

    override fun onRenderedFirstFrame() = begin()

    override fun onPlaybackStateChanged(state: Int) {
        // Radio channels never render a frame.
        if (state == Player.STATE_READY && !player.currentTracks.isTypeSelected(C.TRACK_TYPE_VIDEO)) begin()
        if (state == Player.STATE_BUFFERING && started) send("dry")
        if (state == Player.STATE_ENDED) send("failed", "kind" to "server", "message" to "The stream ended.")
    }

    override fun onIsPlayingChanged(playing: Boolean) {
        view.keepScreenOn = playing && player.volume > 0
    }

    override fun onVideoSizeChanged(size: VideoSize) {
        if (size.height > 0) frame.setAspectRatio(size.width * size.pixelWidthHeightRatio / size.height)
    }

    override fun onCues(cues: CueGroup) = subtitles.setCues(cues.cues)

    override fun onTracksChanged(tracks: Tracks) {
        fun list(type: Int) = JSONArray().apply {
            tracks.groups.filter { it.type == type }.forEachIndexed { index, group ->
                if (!group.isSupported) return@forEachIndexed
                val format = group.getTrackFormat(0)
                val name = format.label ?: format.language?.takeIf { it != "und" }?.let { Locale.forLanguageTag(it).displayLanguage } ?: "Track ${index + 1}"
                put(JSONObject().put("id", index.toString()).put("label", name).put("active", group.isSelected))
            }
        }
        val video = tracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }
        val audio = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (video.isNotEmpty() && video.none { it.isSupported }) {
            return send("failed", "kind" to "format", "message" to "This device can't play the channel's video format.")
        }
        send(
            "state",
            "audio" to list(C.TRACK_TYPE_AUDIO),
            "subtitles" to list(C.TRACK_TYPE_TEXT),
            "soundOnly" to (video.isEmpty() && audio.isNotEmpty()),
            "silent" to (audio.isNotEmpty() && audio.none { it.isSupported }),
        )
    }

    override fun onPlayerError(error: PlaybackException) {
        var cause: Throwable? = error
        while (cause != null) {
            if (cause is HttpDataSource.InvalidResponseCodeException) {
                return send("failed", "status" to cause.responseCode, "body" to String(cause.responseBody.copyOf(minOf(cause.responseBody.size, 400))))
            }
            cause = cause.cause
        }
        when (error.errorCode) {
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED -> send("failed", "status" to 0)
            in 2000..2999 -> send("failed", "kind" to "server", "message" to "The stream was interrupted.")
            // Damaged data after a good start is worth reconnecting for.
            in 3000..4999 ->
                if (started) send("failed", "kind" to "server", "message" to "The stream was interrupted.")
                else send("failed", "kind" to "format", "message" to "This device can't play the channel's video format.")
            else -> send("failed", "kind" to "server", "message" to "The channel stopped.")
        }
    }

    fun sound(volume: Float, muted: Boolean) {
        val level = if (muted) 0f else volume
        val off = C.TRACK_TYPE_AUDIO in player.trackSelectionParameters.disabledTrackTypes
        // A silent picture doesn't need its sound decoded, and many TVs pass on
        // only one Dolby stream at a time.
        val idle = level == 0f && player.currentTracks.isTypeSelected(C.TRACK_TYPE_VIDEO)
        if (if (level > 0) off else idle && !off) {
            player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, !off).build()
        }
        // Only what is heard holds the TV's audio: a second holder would pause the first.
        player.setAudioAttributes(MOVIE, level > 0)
        player.volume = level
        heard = level > 0
    }

    /** The TV stays awake for anything watched or heard, muted or not. */
    private var heard = false
        set(value) { field = value; view.keepScreenOn = value || watched }
    var watched = false
        set(value) { field = value; view.keepScreenOn = value || heard }

    private var large = main

    /** Small pictures don't need the largest version of a channel. */
    fun fit(large: Boolean) {
        if (large == this.large) return
        this.large = large
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .apply { if (large) clearVideoSizeConstraints() else setMaxVideoSize(1280, 720) }.build()
    }

    /** Milliseconds to have in hand before going on, the next time it runs dry. */
    fun cushion(most: Int) { load.cushion = most.toLong() }

    fun resume() = player.play()

    fun pause() = player.pause()

    fun seek(seconds: Int) {
        if (hls) player.seekTo((player.currentPosition + seconds * 1000).coerceAtLeast(0))
    }

    fun live() {
        if (hls) {
            player.seekToDefaultPosition()
        } else {
            // Only a new connection gets back to the present.
            player.stop()
            player.seekToDefaultPosition()
            player.prepare()
            started = false
            clock.removeCallbacks(tick)
        }
        player.play()
    }

    fun select(kind: String, track: String?) {
        val type = if (kind == "audio") C.TRACK_TYPE_AUDIO else C.TRACK_TYPE_TEXT
        val group = track?.toIntOrNull()?.let { player.currentTracks.groups.filter { g -> g.type == type }.getOrNull(it) }
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(type)
            .setTrackTypeDisabled(type, track == null)
            .apply { if (group != null) addOverride(TrackSelectionOverride(group.mediaTrackGroup, 0)) }
            .build()
    }

    fun close() {
        clock.removeCallbacksAndMessages(null)
        player.removeListener(this)
        player.release()
    }

    fun drop() { (view.parent as? ViewGroup)?.removeView(view) }

    private companion object {
        val NAMES = mapOf(
            "avc" to "H.264", "hevc" to "HEVC", "mpeg2" to "MPEG-2", "mp4a-latm" to "AAC", "ac3" to "Dolby Digital",
            "eac3" to "Dolby Digital Plus", "eac3-joc" to "Dolby Atmos", "mpeg-L2" to "MP2", "mpeg" to "MP3", "opus" to "Opus",
        )
    }
}
