package app.coaxtv.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RateTest {
    private val modes = listOf(60f, 59.94f, 50f, 30f, 29.97f, 25f, 24f, 23.976f, 120f, 100f).mapIndexed { i, rate -> Rate.Mode(i + 1, 3840, 2160, rate) } +
        Rate.Mode(20, 1920, 1080, 50f)
    private fun from(rate: Float) = modes.first { it.rate == rate }
    private fun pick(pictures: Float, at: Float = 60f) = Rate.pick(modes, from(at), pictures)?.rate

    @Test
    fun followsTheChannel() {
        assertEquals(50f, pick(50f))
        assertEquals(50f, pick(25f))
        // Five screens to a picture, and the menus stay smooth. Without 120 Hz, one to one.
        assertEquals(120f, pick(23.976f))
        assertEquals(23.976f, Rate.pick(modes.filter { it.rate < 100 }, from(60f), 23.976f)?.rate)
        assertEquals(60f, pick(30f, at = 50f))
        assertEquals(59.94f, pick(59.94f, at = 50f))
        assertEquals(59.94f, pick(29.97f, at = 50f))
    }

    @Test
    fun leavesTheScreenAloneWhereItCan() {
        // One picture in a thousand isn't worth a black screen.
        assertNull(pick(59.94f))
        assertNull(pick(29.97f))
        assertNull(pick(25f, at = 50f))
        assertNull(pick(25f, at = 100f))
        // Nothing fits, or the rate makes no sense.
        assertNull(Rate.pick(modes.filter { it.rate == 60f }, from(60f), 25f))
        assertNull(pick(15f))
        assertNull(pick(90000f))
        // Never at another size.
        assertNull(Rate.pick(listOf(from(60f), modes.last()), from(60f), 50f))
    }

    @Test
    fun measuresFromWhenPicturesAreDue() {
        fun due(rate: Double, count: Int = 48) = LongArray(count) { (it * 1_000_000 / rate).toLong() }
        for (rate in listOf(23.976, 25.0, 29.97, 50.0, 59.94)) assertEquals(rate.toFloat(), Rate.measure(due(rate))!!, 0.01f)
        // A clock that jumps once changes nothing.
        assertEquals(25f, Rate.measure(due(25.0).also { for (i in 20 until it.size) it[i] += 7_000_000 })!!, 0.01f)
        assertNull(Rate.measure(due(25.0, 10)))
        assertNull(Rate.measure(LongArray(48)))
        assertNull(Rate.measure(LongArray(48) { it * it * 1000L }))
    }
}
