package app.coaxtv.player

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * Lets this TV and other devices on the same network find each other, and
 * carries what the page says, as a page can't do either. Knows nothing of what
 * is said: the page and its core do the pairing.
 *
 * [tell] receives a connection's number, what happened and a line: a `line` from
 * a connection or its `close`, and while giving also `from`, the address of a
 * device that connected, `found`, a device's address and answer, and `problem`
 * without a network.
 */
class Pairing(
    val name: String,
    private val port: Int = PORT,
    private val networks: () -> List<Reach> = ::everyNetwork,
    private val tell: (Int, String, String) -> Unit,
) {
    /** A network this TV is on: its own address there and everyone's. */
    class Reach(val own: InetAddress, val everyone: InetAddress)

    private val callers = ConcurrentHashMap<Int, Socket>()
    private val next = AtomicInteger(1)
    private val writer = Executors.newSingleThreadExecutor { work -> Thread(work, "pairing-write").apply { isDaemon = true } }
    private var open: Open? = null

    /** One stretch of listening. */
    private class Open(val giving: Boolean) {
        val sockets = mutableListOf<Closeable>()
    }

    /** Lets others give sources to this TV or, when [giving], looks for devices to give some to. */
    @Synchronized
    fun start(giving: Boolean = false) {
        if (open?.giving == giving) return
        stop()
        val now = Open(giving)
        if (!wait(now) && !giving) return
        open = now
        if (giving) callOut(now)
    }

    @Synchronized
    fun stop() {
        open?.sockets?.forEach { quietly { it.close() } }
        open = null
        callers.values.forEach { quietly { it.close() } }
        callers.clear()
    }

    /** Connects to a device that was found. The page picks the number. */
    fun open(caller: Int, address: String, port: Int) = writer.execute {
        val socket = Socket()
        quietly { socket.connect(InetSocketAddress(address, port), CONNECT_MS) }
        val wanted = synchronized(this) { (socket.isConnected && open?.giving == true).also { if (it) callers[caller] = socket } }
        if (wanted) return@execute carry(caller, socket)
        quietly { socket.close() }
        tell(caller, "close", "")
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

    /** Waits for others to call and connect. False when another program has the port. */
    private fun wait(now: Open): Boolean {
        val udp = DatagramSocket(null)
        val server = ServerSocket()
        try {
            udp.reuseAddress = !now.giving
            udp.bind(InetSocketAddress(port))
            server.bind(InetSocketAddress(0))
        } catch (_: IOException) {
            udp.close()
            server.close()
            return false
        }
        now.sockets += listOf(udp, server)
        thread(isDaemon = true, name = "pairing-find") { quietly { answerCalls(udp, server.localPort, if (now.giving) WANTING else GIVING) } }
        thread(isDaemon = true, name = "pairing-accept") { quietly { while (true) accept(server.accept(), now.giving) } }
        return true
    }

    private fun answerCalls(udp: DatagramSocket, port: Int, call: String) {
        val id = java.lang.Long.toHexString(java.security.SecureRandom().nextLong())
        val answer = """{"coax":"$call","id":"$id","name":${quote(name)},"port":$port}""".toByteArray()
        val heard = DatagramPacket(ByteArray(64), 64)
        while (true) {
            heard.length = 64
            udp.receive(heard)
            if (String(heard.data, 0, heard.length) != call) continue
            // The caller's network may be gone again; the next call will tell.
            quietly { udp.send(DatagramPacket(answer, answer.size, heard.socketAddress)) }
        }
    }

    /** Calls out on every network once a second, and passes on who answers. */
    private fun callOut(now: Open) {
        val reach = networks()
        if (reach.isEmpty()) return tell(0, "problem", "")
        for (at in reach) quietly {
            val socket = DatagramSocket(InetSocketAddress(at.own, 0)).apply { broadcast = true }
            now.sockets += socket
            thread(isDaemon = true, name = "pairing-call") { quietly { call(socket, at.everyone) } }
        }
    }

    private fun call(socket: DatagramSocket, everyone: InetAddress) {
        val heard = DatagramPacket(ByteArray(1024), 1024)
        var due = 0L
        while (true) {
            val left = due - System.nanoTime() / 1_000_000
            if (left <= 0 || due == 0L) {
                due = System.nanoTime() / 1_000_000 + 1000
                quietly { socket.send(DatagramPacket(GIVING.toByteArray(), GIVING.length, everyone, port)) }
                continue
            }
            socket.soTimeout = left.toInt()
            heard.length = 1024
            try {
                socket.receive(heard)
            } catch (_: SocketTimeoutException) {
                continue
            }
            tell(0, "found", "${heard.address.hostAddress} ${String(heard.data, 0, heard.length)}")
        }
    }

    private fun accept(socket: Socket, giving: Boolean) {
        if (callers.size >= MOST_CALLERS) return socket.close()
        val caller = next.getAndIncrement()
        callers[caller] = socket
        if (giving) tell(caller, "from", socket.inetAddress.hostAddress.orEmpty())
        carry(caller, socket)
    }

    private fun carry(caller: Int, socket: Socket) {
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
        /** The same as in apps/desktop/src/near.rs and apps/webos/service/pair.js. */
        const val PORT = 26290
        /** What a device with sources to give calls out, and what a computer that wants some does. */
        private const val GIVING = "coax-pair-1"
        private const val WANTING = "coax-take-1"
        private const val LONGEST_LINE = 1 shl 20
        private const val MOST_CALLERS = 4
        private const val CONNECT_MS = 5000
        /** A caller that says nothing, or a code nobody types, for this long is dropped. */
        private const val PATIENCE_MS = 6 * 60 * 1000

        fun everyNetwork(): List<Reach> = try {
            NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }.flatMap { network ->
                // Tunnels to a single peer have nobody to call out to.
                network.interfaceAddresses.mapNotNull { at -> at.broadcast?.let { Reach(at.address, it) } }
                    .filter { it.own is Inet4Address && !it.own.isLinkLocalAddress }
            }
        } catch (_: IOException) {
            emptyList()
        }
    }
}
