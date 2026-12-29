package app.coaxtv.player

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Downloads a newer Coax and hands it to Android, which only accepts it with
 * the same signature. Android asks the viewer first, except that from version
 * 12 on it may let an app that installed itself before go ahead.
 */
class Updater(private val activity: Activity, private val tell: (type: String, value: String) -> Unit) {
    private var busy = false
    private val heard = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val ask = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    runCatching { activity.startActivity(ask) }.onFailure { end("failed") }
                }
                // Android replaces the app next, so nobody is left to tell.
                PackageInstaller.STATUS_SUCCESS -> {}
                PackageInstaller.STATUS_FAILURE_ABORTED -> end("declined")
                else -> end("failed")
            }
        }
    }

    init {
        val filter = IntentFilter(DONE)
        if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(heard, filter, Context.RECEIVER_NOT_EXPORTED)
        else @Suppress("UnspecifiedRegisterReceiverFlag") activity.registerReceiver(heard, filter)
    }

    fun install(address: String) {
        if (busy) return
        busy = true
        thread { runCatching { fetch(address) }.onFailure { end("failed") } }
    }

    private fun end(how: String) {
        busy = false
        tell(how, "")
    }

    private fun fetch(address: String) {
        require(address.startsWith(HOME)) { "Not one of Coax's own releases" }
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        check(connection.responseCode == 200) { "Status ${connection.responseCode}" }
        val size = connection.contentLengthLong
        val installer = activity.packageManager.packageInstaller
        val wish = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        wish.setAppPackageName(activity.packageName)
        if (Build.VERSION.SDK_INT >= 31) wish.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(wish)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("coax.apk", 0, size).use { out ->
                    connection.inputStream.use { input ->
                        val piece = ByteArray(64 * 1024)
                        var done = 0L
                        var told = 0L
                        while (true) {
                            val count = input.read(piece)
                            if (count < 0) break
                            out.write(piece, 0, count)
                            done += count
                            if (size > 0 && (done - told) * 50 > size) {
                                told = done
                                tell("part", (done.toDouble() / size).toString())
                            }
                        }
                        check(size <= 0 || done == size) { "Cut off" }
                    }
                    session.fsync(out)
                }
                // Android fills in the result, so this one has to be mutable.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                session.commit(PendingIntent.getBroadcast(activity, id, Intent(DONE).setPackage(activity.packageName), flags).intentSender)
            }
        } catch (problem: Exception) {
            runCatching { installer.abandonSession(id) }
            throw problem
        }
    }

    fun close() = activity.unregisterReceiver(heard)

    private companion object {
        const val DONE = "app.coaxtv.player.UPDATE"
        const val HOME = "https://github.com/404Developer/coax/releases/"
    }
}
