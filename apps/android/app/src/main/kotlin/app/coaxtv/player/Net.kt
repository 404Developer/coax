package app.coaxtv.player

import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Downloads playlists and guides for the page, which can't read other origins
 * or set a user agent. Data streams straight through and is never held whole.
 */
object Net {
    fun fetch(address: String?, headers: String?): WebResourceResponse = try {
        // Only the engine's downloads carry headers; pictures don't.
        open(requireNotNull(address), JSONObject(headers ?: "{}"), compressed = headers != null)
    } catch (_: Exception) {
        // The address stays out of logs: it may contain credentials.
        reply(502, ByteArrayInputStream(ByteArray(0)))
    }

    private fun open(address: String, headers: JSONObject, compressed: Boolean): WebResourceResponse {
        var url = URL(address)
        repeat(8) {
            if (url.protocol != "http" && url.protocol != "https") throw IOException("Unsupported link")
            val connection = url.openConnection() as HttpURLConnection
            // HttpURLConnection won't follow HTTPS to HTTP by itself.
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 12_000
            connection.readTimeout = 30_000
            // Asking explicitly keeps the reply compressed; the core unpacks it.
            // The page would be handed the packed bytes of a picture, though.
            connection.setRequestProperty("Accept-Encoding", if (compressed) "gzip" else "identity")
            for (name in headers.keys()) connection.setRequestProperty(name, headers.getString(name))
            val status = connection.responseCode
            val next = connection.getHeaderField("Location")
            if (status in 300..399 && next != null) {
                connection.disconnect()
                url = URL(url, next)
                return@repeat
            }
            val body = if (status in 200..299) connection.inputStream else connection.errorStream
            // Pictures need their type, SVG above all.
            val kind = connection.contentType?.substringBefore(';')?.trim()?.takeIf { it.startsWith("image/") }
            return reply(status, Closing(body ?: ByteArrayInputStream(ByteArray(0)), connection), kind)
        }
        throw IOException("Too many redirects")
    }

    private fun reply(status: Int, body: InputStream, kind: String? = null): WebResourceResponse {
        val reason = if (status in 200..299) "OK" else "Failed"
        return WebResourceResponse(kind ?: "application/octet-stream", null, if (status in 300..399) 502 else status, reason, mapOf("Cache-Control" to if (kind == null) "no-store" else "max-age=86400"), body)
    }

    private class Closing(private val inner: InputStream, private val connection: HttpURLConnection) : InputStream() {
        override fun read() = inner.read()
        override fun read(buffer: ByteArray, offset: Int, length: Int) = inner.read(buffer, offset, length)
        override fun available() = inner.available()
        override fun close() = connection.disconnect()
    }
}
