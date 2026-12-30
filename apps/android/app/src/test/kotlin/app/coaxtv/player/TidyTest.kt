package app.coaxtv.player

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.DataInputStream
import java.io.File
import java.util.Random
import java.util.zip.GZIPInputStream

class TidyTest {
    /** Made by the tests of `crates/coax-core/src/tstidy.rs`, which must give the same answers. */
    @Test
    fun answersAsTheOtherAppsDo() {
        val said = DataInputStream(GZIPInputStream(File("../../../tests/vectors/tidy.gz").inputStream()).buffered())
        fun bytes() = ByteArray(said.readInt()).also(said::readFully)
        val cases = said.readInt()
        assertTrue(cases >= 7)
        repeat(cases) { case ->
            val tidy = Tidy()
            var out = ByteArray(0)
            repeat(said.readInt()) { part ->
                if (part > 0) tidy.rejoin()
                val data = bytes()
                for (from in data.indices step 1000) out += tidy.feed(data.copyOfRange(from, minOf(from + 1000, data.size)))
            }
            assertArrayEquals("case $case", bytes(), out)
            assertEquals("case $case", List(4) { said.readInt() }, listOf(tidy.edges, tidy.jumps, tidy.drifts, tidy.joins))
        }
    }

    @Test
    fun survivesAnything() {
        val random = Random(7)
        val noise = ByteArray(60_000) { if (random.nextInt(16) == 0) 0x47 else random.nextInt().toByte() }
        val tidy = Tidy()
        for (size in listOf(1, 187, 188, 189, 5000)) {
            for (from in noise.indices step size) tidy.feed(noise.copyOfRange(from, minOf(from + size, noise.size)))
            tidy.rejoin()
        }
    }
}
