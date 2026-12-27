package io.github.jung233.meshdesk.network

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.net.Network
import android.net.LinkProperties
import android.net.ConnectivityManager
import android.webkit.WebResourceResponse
import com.reactnativecommunity.webview.RNCWebViewClient
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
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
  private val probes = ThreadPoolExecutor(
    4, 4, 20, TimeUnit.SECONDS, LinkedBlockingQueue<Runnable>()
  ).apply { allowCoreThreadTimeOut(true) }
  private var suspendTask: ScheduledFuture<*>? = null
  @Volatile private var active = true
  private var lastRecovery = -60_000L
  private val connectivity get() = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private var watching = false
  private val changes = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = refresh()
    override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = refresh()
    override fun onLost(network: Network) = refresh()
    private fun refresh() {
      worker.execute {
        synchronized(this@MeshRoute) {
          if (enabled && started) runCatching { interfaces() }
        }
      }
    }
  }

  private fun interfaces() {
    val properties = connectivity.activeNetwork?.let { connectivity.getLinkProperties(it) }
    val rows = JSONArray()
    val networks = NetworkInterface.getNetworkInterfaces()
    while (networks != null && networks.hasMoreElements()) {
      val iface = networks.nextElement()
      runCatching {
        if (iface.isUp) {
          val addresses = JSONArray()
          for (address in iface.interfaceAddresses) {
            val ip = address.address.hostAddress?.substringBefore('%') ?: continue
            addresses.put(ip + "/" + address.networkPrefixLength)
          }
          rows.put(JSONObject().put("name", iface.name).put("index", iface.index)
            .put("mtu", iface.mtu).put("loopback", iface.isLoopback).put("addresses", addresses))
        }
      }
    }
    val gateway = properties?.routes?.firstOrNull { it.isDefaultRoute }?.gateway?.hostAddress
    Mesh.setInterfaces(rows.toString(), properties?.interfaceName.orEmpty(), gateway.orEmpty())
  }

  private fun stopWatching() {
    if (watching) runCatching { connectivity.unregisterNetworkCallback(changes) }
    watching = false
  }

  fun initialize(app: Context) {
    context = app
    enabled = prefs.getBoolean("enabled", false)
    hosts = prefs.getStringSet("hosts", emptySet())?.toSet() ?: emptySet()
    val previous = ProxySelector.getDefault()
    ProxySelector.setDefault(object : ProxySelector(), RNCWebViewClient.DocumentRouter {
      private fun privateProxy(uri: URI): Proxy? {
        val host = uri.host?.lowercase()
        val privateRoute = host?.endsWith(".t3mesh.invalid") == true
        val allowed = hosts
        if (privateRoute || (enabled && host?.endsWith(".ts.net") == true)) {
          val target = if (uri.port == -1 || uri.port == 443) host else "$host:${uri.port}"
          val tls = !privateRoute && (uri.scheme == "https" || uri.scheme == "wss") && target in allowed
          val local = privateRoute && (uri.scheme == "http" || uri.scheme == "ws") && (uri.port == -1 || uri.port == 80)
          val port = if (enabled && (tls || (local && host in allowed)) && started) JSONObject(Mesh.status()).optInt("port") else 0
          return Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", if (port in 1..65535) port else 1))
        }
        return null
      }

      override fun select(uri: URI): List<Proxy> =
        privateProxy(uri)?.let { listOf(it) } ?: previous?.select(uri) ?: listOf(Proxy.NO_PROXY)

      override fun loadDocument(uri: Uri): WebResourceResponse? =
        MeshWebViewAsset.load(uri, ::privateProxy)

      override fun connectFailed(uri: URI, sa: SocketAddress, ioe: IOException) {
        if (hosts.none { it.substringBefore(':') == uri.host?.lowercase() }) previous?.connectFailed(uri, sa, ioe)
      }
    })
    if (enabled) foreground()
  }

  @Synchronized private fun start() {
    if (!enabled) return
    try {
      go.Seq.setContext(context)
      interfaces()
      Mesh.start(directory.absolutePath, JSONArray(hosts.sorted()).toString(), NodeKey.open(directory))
      started = true
      if (!watching) {
        watching = runCatching { connectivity.registerDefaultNetworkCallback(changes) }.isSuccess
      }
      failure = null
    } catch (e: Exception) {
      failure = "Check the private network or retry sign-in."
    }
  }

  @Synchronized private fun stop() {
    stopWatching()
    if (started) {
      started = false
      Mesh.stop()
    }
  }

  @Synchronized fun configure(on: Boolean, requested: List<String>): String {
    val next = requested.map { it.lowercase() }.toSet()
    require(next.size <= 128 && next.all { value ->
      val name = value.substringBefore(':')
      val port = value.substringAfter(':', "443").toIntOrNull() ?: 0
      (name.length <= 253 && port in 1..65535 &&
        value == (if (port == 443) name else "$name:$port") &&
        Regex("([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.]){2,}ts[.]net").matches(name)) ||
        Regex("[a-z2-7]{52}[.]n[0-9a-f]{24}[.]t3mesh[.]invalid").matches(value)
    })
    if (!on || !next.containsAll(hosts)) stop()
    hosts = next
    enabled = on
    prefs.edit().putBoolean("enabled", on).putStringSet("hosts", next).apply()
    failure = null
    if (on) start()
    return status()
  }

  @Synchronized fun foreground() {
    active = true
    suspendTask?.cancel(false)
    if (enabled) worker.execute {
      synchronized(this) {
        if (active && enabled) {
          if (!started || JSONObject(Mesh.status()).optString("phase") == "error") start()
          else runCatching { interfaces() }
        }
      }
    }
  }

  @Synchronized fun recover(expectedPort: Int): String {
    val now = android.os.SystemClock.elapsedRealtime()
    val before = JSONObject(status())
    if (active && enabled && connectivity.activeNetwork != null &&
        before.optInt("port") == expectedPort && before.optString("phase") != "login" &&
        now - lastRecovery >= 45_000L) {
      lastRecovery = now
      stop()
      start()
    }
    return status()
  }

  fun isEnabled(): Boolean = enabled

  fun probe(host: String, promise: Promise) {
    // Keep Tailscale I/O off Expo's module queue and the node lifecycle lock.
    probes.execute {
      val result = when {
        !enabled -> if (host.endsWith(".t3mesh.invalid")) "denied" else "bypass"
        host !in hosts -> "denied"
        !active -> "paused"
        !started -> "waiting"
        else -> runCatching { Mesh.probe(host) }.getOrDefault("waiting")
      }
      promise.resolve(result)
    }
  }

  @Synchronized fun background() {
    active = false
    suspendTask?.cancel(false)
    if (enabled) suspendTask = worker.schedule({
      synchronized(this) {
        if (!active && started && JSONObject(Mesh.status()).optString("phase") != "login") stop()
      }
    }, 90, TimeUnit.SECONDS)
  }

  @Synchronized fun status(): String {
    val json = if (started) JSONObject(Mesh.status()) else JSONObject().put("phase", if (enabled) "starting" else "off")
    failure?.let { json.put("phase", "error").put("error", it) }
    return json.put("enabled", enabled).put("hosts", JSONArray(hosts.sorted())).toString()
  }

  @Synchronized fun logout() {
    stopWatching()
    enabled = false
    hosts = emptySet()
    prefs.edit().clear().apply()
    if (started) Mesh.logout()
    started = false
    failure = null
    directory.deleteRecursively()
    NodeKey.forget()
  }
}

class MeshNetworkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MeshNetwork")
    AsyncFunction("checkBranchUpdate") {
      BranchUpdater.checkVersion(requireNotNull(appContext.reactContext))
    }
    AsyncFunction("installBranchUpdate") { version: String ->
      BranchUpdater.install(requireNotNull(appContext.reactContext), version)
    }
    AsyncFunction("status") { MeshRoute.status() }
    AsyncFunction("refreshLan") { host: String -> Mesh.refreshLan(host) }
    AsyncFunction("routeInfo") { host: String -> Mesh.routeInfo(host) }
    AsyncFunction("allowLan") { host: String, ip: String -> Mesh.allowLAN(host, ip) }
    Function("isEnabled") { MeshRoute.isEnabled() }
    AsyncFunction("probe") { host: String, promise: Promise -> MeshRoute.probe(host, promise) }
    AsyncFunction("recover") { port: Int -> MeshRoute.recover(port) }
    AsyncFunction("configure") { on: Boolean, hosts: List<String> -> MeshRoute.configure(on, hosts) }
    AsyncFunction("logout") { MeshRoute.logout() }
    OnActivityEntersForeground { MeshRoute.foreground() }
    OnActivityEntersBackground { MeshRoute.background() }
  }
}
