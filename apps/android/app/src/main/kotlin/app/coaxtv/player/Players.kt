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
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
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
class Players(private val root: FrameLayout, private val web: View, private val report: Report) {
    private val open = mutableMapOf<Int, Stream>()
    private val above = mutableSetOf<Int>()

    operator fun get(id: Int) = open[id]

    fun open(id: Int, url: String, kind: String, headers: String, main: Boolean) {
        open[id] = Stream(root.context, id, url, kind == "hls", JSONObject(headers), main, report)
    }

    /**
     * Positions are fractions of the page's width, whatever the density. Views
     * change places in the stack but never leave it: detaching one would destroy
     * its surface, and not every decoder survives being given another.
     */
    fun place(id: Int, layout: String, x: Float, y: Float, width: Float, height: Float) {
        val stream = open[id] ?: return
        val view = stream.view
        val over = layout == "over"
        stream.fit(layout == "cover" || width > 0.6f)
        stream.watched = layout == "cover" || layout == "tile"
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
            above.forEach { open[it]?.view?.bringToFront() }
        }
    }

    fun close(id: Int) {
        above.remove(id)
        open.remove(id)?.close()
        report(id, "closed", "")
    }

    fun closeAll() = open.keys.toList().forEach(::close)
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

@OptIn(UnstableApi::class)
class Stream(context: Context, private val id: Int, url: String, private val hls: Boolean, headers: JSONObject, main: Boolean, private val report: Report) : Player.Listener {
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

    init {
        val surface = SurfaceView(context)
        frame.addView(surface, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.addView(frame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT, android.view.Gravity.CENTER))
        view.addView(subtitles, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        frame.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT

        val http = DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(12_000).setReadTimeoutMs(20_000)
        val others = mutableMapOf<String, String>()
        for (name in headers.keys()) {
            if (name.equals("User-Agent", ignoreCase = true)) http.setUserAgent(headers.getString(name)) else others[name] = headers.getString(name)
        }
        http.setDefaultRequestProperties(others)

        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15_000, if (main) 50_000 else 20_000, 800, 2_500)
            // Several channels at once have to share the app's memory.
            .setTargetBufferBytes(if (main) C.LENGTH_UNSET else 16 shl 20)
            .build()
        player = ExoPlayer.Builder(context, DefaultRenderersFactory(context).setEnableDecoderFallback(true)).setLoadControl(load).build()
        player.addListener(this)
        player.setVideoSurfaceView(surface)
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
            else ProgressiveMediaSource.Factory(http, DefaultExtractorsFactory().setTsExtractorFlags(flags)).setLoadErrorHandlingPolicy(Patience(0)).createMediaSource(item),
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
            )
            clock.postDelayed(this, 1000)
        }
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
        (view.parent as? ViewGroup)?.removeView(view)
    }
}
