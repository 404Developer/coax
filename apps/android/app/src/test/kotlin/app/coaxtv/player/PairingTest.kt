package app.coaxtv.player

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Two TVs on one network, which here is this computer alone. */
class PairingTest {
    private val here = InetAddress.getByName("127.0.0.1")
    private val port = DatagramSocket(0).use { it.localPort }
    private val made = mutableListOf<Pairing>()

    private inner class Tv(name: String, networks: List<Pairing.Reach> = listOf(Pairing.Reach(here, here))) {
        val heard = LinkedBlockingQueue<Triple<Int, String, String>>()
        val line = Pairing(name, port, { networks }) { id, type, text -> heard.add(Triple(id, type, text)) }.also { made += it }

        /** The next of this kind. A device answers every call, so others may come between. */
        fun next(type: String): Triple<Int, String, String> {
            while (true) {
                val event = heard.poll(5, TimeUnit.SECONDS)
                assertNotNull("no $type", event)
                if (event!!.second == type) return event
            }
        }
    }

    private fun field(json: String, name: String) = Regex(""""$name":"?([^",}]+)""").find(json)!!.groupValues[1]

    @After
    fun rest() = made.forEach { it.stop() }

    @Test
    fun findsAnotherTvAndTalksToIt() {
        val attic = Tv("Attic \"TV\"").apply { line.start() }
        val den = Tv("Den").apply { line.start(giving = true) }
        val (address, answer) = den.next("found").third.split(" ", limit = 2)
        assertEquals("127.0.0.1", address)
        assertEquals("coax-pair-1", field(answer, "coax"))
        assertTrue(answer, answer.contains("""Attic \"TV\""""))

        den.line.open(-1, address, field(answer, "port").toInt())
        den.line.send(-1, "hello")
        val (caller, _, said) = attic.next("line")
        assertEquals("hello", said)
        attic.line.send(caller, "offer é")
        assertEquals(Triple(-1, "line", "offer é"), den.next("line"))
        // The last words still arrive.
        attic.line.send(caller, "done")
        attic.line.close(caller)
        assertEquals("done", den.next("line").third)
        assertEquals(-1, den.next("close").first)

        den.line.open(-2, address, field(answer, "port").toInt())
        den.line.send(-2, "again")
        val again = attic.next("line").first
        den.line.stop()
        assertEquals(again, attic.next("close").first)
    }

    @Test
    fun letsAComputerCallThatCannotBeCalled() {
        val den = Tv("Den").apply { line.start(giving = true) }
        DatagramSocket(0, here).use { udp ->
            udp.soTimeout = 3000
            for (call in listOf("coax-pair-1", "coax-take-1")) udp.send(DatagramPacket(call.toByteArray(), call.length, here, port))
            val heard = DatagramPacket(ByteArray(1024), 1024)
            udp.receive(heard)
            val answer = String(heard.data, 0, heard.length)
            assertEquals("coax-take-1", field(answer, "coax"))
            Socket(here, field(answer, "port").toInt()).use { pc ->
                pc.getOutputStream().write("take\n".toByteArray())
                val (caller, _, from) = den.next("from")
                assertEquals("127.0.0.1", from)
                assertEquals(Triple(caller, "line", "take"), den.next("line"))
            }
        }
        den.next("close")
    }

    @Test
    fun saysWhenThereIsNobodyToReach() {
        val den = Tv("Den", emptyList()).apply { line.start(giving = true) }
        den.next("problem")
        // Nothing listens there, and connecting is only for a TV that gives.
        den.line.open(-1, "127.0.0.1", DatagramSocket(0).use { it.localPort })
        assertEquals(-1, den.next("close").first)
        den.line.start()
        den.line.open(-2, "127.0.0.1", port)
        assertEquals(-2, den.next("close").first)
    }
}
