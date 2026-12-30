package app.coaxtv.player

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import java.io.IOException
import java.io.InterruptedIOException

/** What happened to a stream on its way, for the information panel. */
class Notes {
    @Volatile var joins = 0
    @Volatile var repairs = 0
    /** Longest time the source sent nothing, in milliseconds. */
    @Volatile var quiet = 0L
}

/**
 * A live transport stream, put right on its way to the player. When the source
 * breaks off it is joined again, one connection at a time, so that a short
 * break goes unseen. A source that refuses isn't asked again: the interface
 * decides about that. The desktop apps' proxy.rs does the same.
 */
@OptIn(UnstableApi::class)
class LiveSource(private val from: DataSource.Factory, private val notes: Notes) : BaseDataSource(true) {
    private var source: DataSource? = null
    private lateinit var spec: DataSpec
    private var tidy: Tidy? = null
    private var known = false
    private val raw = ByteArray(32 * 1024)
    private var ready = ByteArray(0)
    private var at = 0
    private var tries = 0
    private var since = 0L
    /** Whether the start was reported. An end without one is an error of its own, which would hide the source's answer. */
    private var opened = false

    override fun open(spec: DataSpec): Long {
        this.spec = spec
        transferInitializing(spec)
        connect()
        opened = true
        transferStarted(spec)
        return C.LENGTH_UNSET.toLong()
    }

    private fun connect() {
        val new = from.createDataSource()
        source = new
        new.open(spec)
        since = System.nanoTime()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        while (at == ready.size) {
            ready = receive() ?: return C.RESULT_END_OF_INPUT
            at = 0
        }
        val count = minOf(length, ready.size - at)
        System.arraycopy(ready, at, buffer, offset, count)
        at += count
        bytesTransferred(count)
        return count
    }

    /** The next piece, which can be empty, or null at the end. */
    private fun receive(): ByteArray? {
        val asked = System.nanoTime()
        val count = try {
            source!!.read(raw, 0, raw.size)
        } catch (error: IOException) {
            if (!rejoin(error)) throw error
            return ByteArray(0)
        }
        if (count == C.RESULT_END_OF_INPUT) return if (rejoin(null)) ByteArray(0) else null
        if (known) notes.quiet = maxOf(notes.quiet, (System.nanoTime() - asked) / 1_000_000)
        if (!known) {
            // Enough to tell a transport stream from anything else.
            ready = ready.copyOf(ready.size + count).also { System.arraycopy(raw, 0, it, ready.size, count) }
            if (ready.size < HEAD) return receive()
            known = true
            if (Tidy.fits(ready)) tidy = Tidy()
            return tidy?.feed(ready) ?: ready
        }
        val tidy = tidy ?: return raw.copyOf(count)
        return tidy.feed(raw, count).also { note(tidy) }
    }

    private fun note(tidy: Tidy) {
        notes.joins = tidy.joins
        notes.repairs = tidy.edges + tidy.jumps + tidy.drifts
    }

    private fun rejoin(cause: IOException?): Boolean {
        val tidy = tidy ?: return false
        // Closing the player interrupts whatever is being waited for.
        if (cause is InterruptedIOException && Thread.currentThread().isInterrupted) return false
        if (System.nanoTime() - since > SETTLED) tries = 0
        while (true) {
            leave()
            val pause = REJOIN.getOrNull(tries++) ?: return false
            try {
                Thread.sleep(pause)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                throw InterruptedIOException()
            }
            try {
                connect()
                tidy.rejoin()
                note(tidy)
                return true
            } catch (error: HttpDataSource.InvalidResponseCodeException) {
                if (error.responseCode < 500 && error.responseCode != 404) throw error
            } catch (error: IOException) {
                if (Thread.currentThread().isInterrupted) throw error
            }
        }
    }

    private fun leave() {
        try {
            source?.close()
        } catch (_: IOException) {
            // It is gone either way.
        }
        source = null
    }

    override fun getUri(): Uri? = source?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = source?.responseHeaders ?: emptyMap()

    override fun close() {
        leave()
        if (!opened) return
        opened = false
        transferEnded()
    }

    private companion object {
        const val HEAD = Tidy.PACKET * 4
        val REJOIN = longArrayOf(1000, 2000, 4000)
        /** Good data for this long, in nanoseconds, makes the next break a new one. */
        const val SETTLED = 15_000_000_000L
    }
}
