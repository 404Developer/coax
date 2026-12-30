package app.coaxtv.player

import kotlin.math.abs
import kotlin.math.roundToInt

/** Finds the screen setting on which a channel's pictures all stay up equally long. */
object Rate {
    data class Mode(val id: Int, val width: Int, val height: Int, val rate: Float)

    /** Off by less, a picture stays up too long once in half a minute at worst. */
    private const val CLOSE = 0.0015f

    /** The mode to change to, or null when the screen is right as it is. */
    fun pick(modes: List<Mode>, current: Mode, pictures: Float): Mode? {
        if (pictures !in 20f..61f) return null
        fun off(mode: Mode): Float {
            val times = (mode.rate / pictures).roundToInt().coerceAtLeast(1)
            return abs(mode.rate / (pictures * times) - 1)
        }
        if (off(current) < CLOSE) return null
        // Menus are smoother at 50 or more. Anything above 60 costs for nothing.
        return modes.filter { it.width == current.width && it.height == current.height && off(it) < CLOSE }
            .minByOrNull { (if (it.rate < 47) 100 else 0) + (if (it.rate > 61) 50 else 0) + off(it) }
    }

    /** Pictures a second, from when a run of them is due in microseconds. */
    fun measure(times: LongArray): Float? {
        val steps = times.sorted().zipWithNext { a, b -> b - a }
        if (steps.size < 20) return null
        val usual = steps.sorted()[steps.size / 2]
        // A gap or a jump says nothing about the rate.
        val even = steps.filter { abs(it - usual) <= usual / 4 }
        if (usual <= 0 || even.size < steps.size * 0.8) return null
        return 1_000_000f / (even.sum().toFloat() / even.size)
    }
}
