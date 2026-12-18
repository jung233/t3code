package io.github.jung233.meshdesk.network

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import mesh.Mesh
import org.json.JSONArray
import org.json.JSONObject

// Install before React Native and Expo construct their OkHttp connection pools.
class MeshInitProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    context?.applicationContext?.let { MeshRoute.initialize(it) }
    return true
  }
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}

private object MeshRoute {
  private lateinit var context: Context
  private val prefs get() = context.getSharedPreferences("meshdesk.network", Context.MODE_PRIVATE)
  private val directory get() = File(context.noBackupFilesDir, "meshdesk-network")
  @Volatile private var enabled = false
  @Volatile private var hosts: Set<String> = emptySet()
  @Volatile private var started = false
  @Volatile private var failure: String? = null
  private val worker = Executors.newSingleThreadScheduledExecutor()
  private var suspendTask: ScheduledFuture<*>? = null

  fun initialize(app: Context) {
    context = app
    enabled = prefs.getBoolean("enabled", false)
    hosts = prefs.getStringSet("hosts", emptySet())?.toSet() ?: emptySet()
    val previous = ProxySelector.getDefault()
    ProxySelector.setDefault(object : ProxySelector() {
      override fun select(uri: URI): List<Proxy> {
        val host = uri.host?.lowercase()
        if (enabled && host != null && host in hosts) {
          val tls = (uri.scheme == "https" || uri.scheme == "wss") && (uri.port == -1 || uri.port == 443)
          val port = if (tls && started) JSONObject(Mesh.status()).optInt("port") else 0
          return listOf(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", if (port in 1..65535) port else 1)))
        }
        return previous?.select(uri) ?: listOf(Proxy.NO_PROXY)
      }
      override fun connectFailed(uri: URI, sa: SocketAddress, ioe: IOException) {
        if (uri.host?.lowercase() !in hosts) previous?.connectFailed(uri, sa, ioe)
      }
    })
    if (enabled) foreground()
  }

  @Synchronized private fun start() {
    if (!enabled) return
    try {
      Mesh.start(directory.absolutePath, JSONArray(hosts.sorted()).toString())
      started = true
      failure = null
    } catch (e: Exception) {
      failure = "Check the private network or retry sign-in."
    }
  }

  @Synchronized private fun stop() {
    if (started) {
      started = false
      Mesh.stop()
    }
  }

  @Synchronized fun configure(on: Boolean, requested: List<String>): String {
    val next = requested.map { it.lowercase() }.toSet()
    require(next.size <= 128 && next.all { it.length <= 253 && Regex("([a-z0-9-]+[.]){2,}ts[.]net").matches(it) })
    if (!on || !next.containsAll(hosts)) stop()
    hosts = next
    enabled = on
    prefs.edit().putBoolean("enabled", on).putStringSet("hosts", next).apply()
    failure = null
    if (on) start()
    return status()
  }

  @Synchronized fun foreground() {
    suspendTask?.cancel(false)
    if (enabled) worker.execute { start() }
  }

  @Synchronized fun background() {
    suspendTask?.cancel(false)
    if (enabled) suspendTask = worker.schedule({
      synchronized(this) {
        if (started && JSONObject(Mesh.status()).optString("phase") == "online") stop()
      }
    }, 90, TimeUnit.SECONDS)
  }

  @Synchronized fun status(): String {
    val json = if (started) JSONObject(Mesh.status()) else JSONObject().put("phase", if (enabled) "starting" else "off")
    failure?.let { json.put("phase", "error").put("error", it) }
    return json.put("enabled", enabled).put("hosts", JSONArray(hosts.sorted())).toString()
  }

  @Synchronized fun logout() {
    enabled = false
    hosts = emptySet()
    prefs.edit().clear().apply()
    if (started) Mesh.logout()
    started = false
    failure = null
    directory.deleteRecursively()
  }
}

class MeshNetworkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MeshNetwork")
    AsyncFunction("status") { MeshRoute.status() }
    AsyncFunction("configure") { on: Boolean, hosts: List<String> -> MeshRoute.configure(on, hosts) }
    AsyncFunction("logout") { MeshRoute.logout() }
    OnActivityEntersForeground { MeshRoute.foreground() }
    OnActivityEntersBackground { MeshRoute.background() }
  }
}
