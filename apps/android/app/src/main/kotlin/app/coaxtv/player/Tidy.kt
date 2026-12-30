package app.coaxtv.player

/**
 * Puts right what a provider's own repackaging does to a transport stream:
 * lost packet edges, clocks that jump, and sound and picture whose clocks have
 * drifted apart. Also makes one stream of a source that broke off and was
 * joined again.
 *
 * This is `crates/coax-core/src/tstidy.rs`, line by line, so that the app needs
 * no native code. The reasons are explained there. Both have to give the
 * answers in `tests/vectors/tidy.gz`.
 */
class Tidy {
    var edges = 0; private set
    var jumps = 0; private set
    var drifts = 0; private set
    var joins = 0; private set

    private class Track(val pid: Int, val picture: Boolean, var clock: Long, var shift: Long, var lag: Long, var guessed: Boolean) {
        val first = clock + shift
        var fresh = false
        val seen = ArrayList<LongArray>()
        val at get() = clock + shift

        fun steady(others: Long): Long? {
            seen.add(longArrayOf(at, others))
            val (from, beside) = seen[0]
            if (at - from < SECOND) return null
            val trails = seen.map { it[1] - it[0] }.sorted()
            seen.clear()
            val held = trails.last() - trails.first() < SECOND / 2 && others - beside > SECOND / 2
            return if (held && trails.size >= 3) trails[trails.size / 2] else null
        }
    }

    private var rest = ByteArray(0)
    private val tracks = ArrayList<Track>()
    private var head = 0L
    /** Packets left out on the way to a whole picture, or -1 when not looking for one. */
    private var search = -1

    fun rejoin() {
        rest = ByteArray(0)
        joins++
        for (track in tracks) {
            track.fresh = true
            track.seen.clear()
        }
        search = if (tracks.any { it.picture }) 0 else -1
    }

    fun feed(data: ByteArray, size: Int = data.size): ByteArray {
        val all = rest.copyOf(rest.size + size)
        System.arraycopy(data, 0, all, rest.size, size)
        val out = ByteArray(all.size)
        var made = 0
        var at = 0
        // Null where there is nothing yet.
        fun mark(i: Int) = if (i < all.size) all[i] == MARK else null
        while (at + PACKET <= all.size) {
            if (mark(at) != true || (mark(at + PACKET) == false && mark(at + 2 * PACKET) != true)) {
                if (at > 0 && mark(at + PACKET) == true && mark(at + 2 * PACKET) == true) {
                    all[at] = MARK
                } else {
                    val end = maxOf(0, all.size - 2 * PACKET)
                    val edge = (at + 1 until end).firstOrNull { i -> all[i] == MARK && all[i + PACKET] == MARK && all[i + 2 * PACKET] == MARK }
                    if (edge == null) {
                        at = maxOf(at, end)
                        break
                    }
                    if (search < 0) edges++
                    at = edge
                }
            }
            if (search >= 0) {
                if (search < SEARCH && !whole(all, at)) {
                    search++
                    at += PACKET
                    continue
                }
                search = -1
            }
            System.arraycopy(all, at, out, made, PACKET)
            retime(out, made)
            made += PACKET
            at += PACKET
        }
        rest = all.copyOfRange(at, all.size)
        return out.copyOf(made)
    }

    private fun retime(b: ByteArray, p: Int) {
        val pid = (b.at(p + 1) and 0x1f shl 8) or b.at(p + 2)
        val extra = if (b.at(p + 3) and 0x20 != 0) 1 + b.at(p + 4) else 0
        val body = 4 + extra
        val starts = b.at(p + 1) and 0x40 != 0 && b.at(p + 3) and 0x10 != 0
        if (starts && body + 14 <= PACKET && b.opens(p + body) && timed(b.at(p + body + 3))) {
            val flags = b.at(p + body + 7) shr 6
            val shown = body + 9
            val decoded = body + 14
            val both = flags == 3 && decoded + 5 <= PACKET
            if (flags >= 2) {
                val shift = place(pid, b.at(p + body + 3) and 0xf0 == 0xe0, stamp(b, p + if (both) decoded else shown))
                if (shift != 0L) {
                    restamp(b, p + shown, shift)
                    if (both) restamp(b, p + decoded, shift)
                }
            }
        }
        if (extra >= 7 && b.at(p + 5) and 0x10 != 0) {
            val shift = (tracks.find { it.pid == pid } ?: tracks.firstOrNull())?.shift ?: 0
            if (shift != 0L) {
                val c = p + 6
                val was = (b.at(c).toLong() shl 25) or (b.at(c + 1).toLong() shl 17) or (b.at(c + 2).toLong() shl 9) or (b.at(c + 3).toLong() shl 1) or (b.at(c + 4) shr 7).toLong()
                val base = Math.floorMod(was + shift, WRAP)
                b[c] = (base shr 25).toByte()
                b[c + 1] = (base shr 17).toByte()
                b[c + 2] = (base shr 9).toByte()
                b[c + 3] = (base shr 1).toByte()
                b[c + 4] = (b.at(c + 4) and 0x7f or ((base and 1).toInt() shl 7)).toByte()
            }
        }
    }

    private fun place(pid: Int, picture: Boolean, time: Long): Long {
        val head = head
        fun beside(t: Track) = t.clock + ahead(time, t.clock) + t.shift
        val track = tracks.find { it.pid == pid }
        if (track == null) {
            val other = tracks.firstOrNull()
            val shift = when {
                other == null -> 0
                beside(other) >= other.first - APART && beside(other) <= head + APART -> beside(other) - time
                else -> {
                    drifts++
                    (if (picture) head + BESIDE else head - BESIDE) - time
                }
            }
            val new = Track(pid, picture, time, shift, if (picture) -BESIDE else BESIDE, drifts > 0)
            this.head = if (tracks.isEmpty()) new.at else maxOf(head, new.at)
            if (new.guessed) tracks.forEach { it.guessed = true }
            tracks.add(new)
            return shift
        }

        val step = ahead(time, track.clock)
        val clock = track.clock + step
        val same = clock + track.shift
        var shift = track.shift
        val fresh = track.fresh
        track.fresh = false
        val others = tracks.filter { it !== track }
        if (!fresh && step > -SECOND / 2 && step < JUMP) {
            track.clock = clock
            val trails = others.maxOfOrNull { it.at }?.let { track.steady(it) }
            if (trails != null) {
                val off = trails - track.lag
                if (trails > APART || (track.guessed && !picture && Math.abs(off) > NEAR)) {
                    shift += off
                    track.guessed = true
                    if (trails > APART) drifts++
                } else {
                    if (drifts == 0) track.lag = trails
                    track.guessed = false
                }
            }
        } else if (fresh || Math.abs(same - head) >= JUMP) {
            val heard = others.filter { !it.fresh }
            val follow = heard.map { beside(it) }.find { Math.abs(it - head) < APART }
            val to = when {
                follow != null -> follow
                fresh && heard.isNotEmpty() -> head - track.lag
                fresh && same > head && same - head < SECOND / 4 -> same
                else -> {
                    if (!fresh) jumps++
                    (if (!fresh && head - track.at < JUMP) track.at else head) + STEP
                }
            }
            shift = to - clock
            if (follow == null) track.guessed = true
            track.seen.clear()
        }
        track.clock = clock
        track.shift = shift
        this.head = maxOf(head, track.at)
        return shift
    }

    companion object {
        const val PACKET = 188
        private const val MARK: Byte = 0x47
        private const val SECOND = 90_000L
        private const val WRAP = 1L shl 33
        private const val STEP = SECOND / 30
        private const val JUMP = SECOND * 3 / 2
        private const val APART = SECOND * 3
        private const val BESIDE = SECOND / 5
        private const val NEAR = SECOND / 25
        private const val SEARCH = 22_000

        /** Whether this looks like a transport stream at all. */
        fun fits(data: ByteArray) = (0 until PACKET).any { i -> i + 2 * PACKET < data.size && (0..2).all { data[i + it * PACKET] == MARK } }

        private fun ByteArray.at(i: Int) = this[i].toInt() and 0xff

        /** Whether a new piece of sound or picture starts here. */
        private fun ByteArray.opens(i: Int) = this[i].toInt() == 0 && this[i + 1].toInt() == 0 && this[i + 2].toInt() == 1

        private fun ahead(a: Long, b: Long): Long {
            val gap = Math.floorMod(a - b, WRAP)
            return if (gap >= WRAP / 2) gap - WRAP else gap
        }

        private fun timed(id: Int) = id != 0xbc && id != 0xbe && id != 0xbf && id !in 0xf0..0xf2 && id != 0xf8 && id != 0xff

        private fun whole(b: ByteArray, p: Int): Boolean {
            val extra = if (b.at(p + 3) and 0x20 != 0) 1 + b.at(p + 4) else 0
            val body = 4 + extra
            if (b.at(p + 1) and 0x40 == 0 || b.at(p + 3) and 0x10 == 0 || body + 9 > PACKET || !b.opens(p + body) || b.at(p + body + 3) and 0xf0 != 0xe0) return false
            return (extra > 1 && b.at(p + 5) and 0x40 != 0) ||
                (p + body + 9..p + PACKET - 4).any { i -> b.opens(i) && b.at(i + 3).let { it and 0x9f == 7 || it == 0xb3 || it == 0x40 } }
        }

        private fun stamp(b: ByteArray, i: Int) =
            ((b.at(i) shr 1 and 7).toLong() shl 30) or (b.at(i + 1).toLong() shl 22) or ((b.at(i + 2) shr 1).toLong() shl 15) or (b.at(i + 3).toLong() shl 7) or (b.at(i + 4) shr 1).toLong()

        private fun restamp(b: ByteArray, i: Int, shift: Long) {
            val time = Math.floorMod(stamp(b, i) + shift, WRAP)
            b[i] = (b.at(i) and 0xf1 or ((time shr 30).toInt() and 7 shl 1)).toByte()
            b[i + 1] = (time shr 22).toByte()
            b[i + 2] = (b.at(i + 2) and 1 or ((time shr 15).toInt() and 0x7f shl 1)).toByte()
            b[i + 3] = (time shr 7).toByte()
            b[i + 4] = (b.at(i + 4) and 1 or ((time and 0x7f).toInt() shl 1)).toByte()
        }
    }
}
