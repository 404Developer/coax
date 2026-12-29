package app.coaxtv.player

import java.io.IOException
import java.io.InputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * Lets a computer on the same network find this TV and talk to the page, which
 * can't listen for anything itself. Knows nothing of what is said: the page and
 * its core do the pairing.
 *
 * [tell] receives a caller's number, `line` or `close`, and the line.
 */
class Pairing(private val name: String, private val port: Int = PORT, private val tell: (Int, String, String) -> Unit) {
    private val callers = ConcurrentHashMap<Int, Socket>()
    private val next = AtomicInteger(1)
    private val writer = Executors.newSingleThreadExecutor { work -> Thread(work, "pairing-write").apply { isDaemon = true } }
    private var open: Open? = null

    /** One stretch of listening. */
    private class Open(val udp: DatagramSocket, val server: ServerSocket)

    @Synchronized
    fun start() {
        if (open != null) return
        val udp = DatagramSocket(null)
        val server = ServerSocket()
        try {
            udp.reuseAddress = true
            udp.bind(InetSocketAddress(port))
            server.bind(InetSocketAddress(0))
        } catch (_: IOException) {
            // Another program has the port. Typing sources in still works.
            udp.close()
            server.close()
            return
        }
        open = Open(udp, server)
        thread(isDaemon = true, name = "pairing-find") { quietly { answerCalls(udp, server.localPort) } }
        thread(isDaemon = true, name = "pairing-accept") { quietly { while (true) accept(server.accept()) } }
    }

    @Synchronized
    fun stop() {
        open?.udp?.close()
        open?.server?.close()
        open = null
        callers.values.forEach { quietly { it.close() } }
        callers.clear()
    }

    fun send(caller: Int, line: String) = write(caller) { it.getOutputStream().write("$line\n".toByteArray()) }

    /** Anything already sent still arrives. */
    fun close(caller: Int) = write(caller) {
        callers.remove(caller)
        it.close()
    }

    private fun write(caller: Int, work: (Socket) -> Unit) {
        writer.execute { callers[caller]?.let { quietly { work(it) } } }
    }

    private fun answerCalls(udp: DatagramSocket, port: Int) {
        val id = java.lang.Long.toHexString(java.security.SecureRandom().nextLong())
        val answer = """{"coax":"$CALL","id":"$id","name":${quote(name)},"port":$port}""".toByteArray()
        val heard = DatagramPacket(ByteArray(64), 64)
        while (true) {
            heard.length = 64
            udp.receive(heard)
            if (String(heard.data, 0, heard.length) != CALL) continue
            // The caller's network may be gone again; the next call will tell.
            quietly { udp.send(DatagramPacket(answer, answer.size, heard.socketAddress)) }
        }
    }

    private fun accept(socket: Socket) {
        if (callers.size >= MOST_CALLERS) return socket.close()
        val caller = next.getAndIncrement()
        callers[caller] = socket
        thread(isDaemon = true, name = "pairing-$caller") {
            quietly {
                socket.soTimeout = PATIENCE_MS
                val input = socket.getInputStream().buffered()
                while (true) tell(caller, "line", readLine(input) ?: break)
            }
            quietly { socket.close() }
            if (callers.remove(caller) != null) tell(caller, "close", "")
        }
    }

    /** The next line, or null at the end or when it grows too long to be real. */
    private fun readLine(input: InputStream): String? {
        val line = java.io.ByteArrayOutputStream()
        while (line.size() < LONGEST_LINE) {
            when (val byte = input.read()) {
                -1 -> return null
                '\n'.code -> return line.toString("UTF-8")
                else -> line.write(byte)
            }
        }
        return null
    }

    /** Closing a socket is how everything here ends, and it shows as an error. */
    private inline fun quietly(work: () -> Unit) {
        try {
            work()
        } catch (_: IOException) {
        }
    }

    private fun quote(text: String) = text.filter { !it.isISOControl() }.replace("\\", "\\\\").replace("\"", "\\\"").let { "\"$it\"" }

    companion object {
        /** The same as in apps/desktop/src/pair.rs and apps/webos/service/pair.js. */
        const val PORT = 26290
        private const val CALL = "coax-pair-1"
        private const val LONGEST_LINE = 1 shl 20
        private const val MOST_CALLERS = 4
        /** A caller that says nothing, or a code nobody types, for this long is dropped. */
        private const val PATIENCE_MS = 6 * 60 * 1000
    }
}
