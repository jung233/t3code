package io.github.jung233.meshdesk.network

import android.net.Uri
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI

/** Chromium resolves private names separately from React Native's HTTP client. */
internal object MeshWebViewAsset {
  private val document = Regex("/api/assets/[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+/[^/]+[.]html?", RegexOption.IGNORE_CASE)
  private val sandbox = Regex("""(?:^|;)\s*sandbox(?:\s|;|$)""", RegexOption.IGNORE_CASE)

  fun load(url: Uri, proxyFor: (URI) -> Proxy?): WebResourceResponse? {
    val host = url.host?.lowercase() ?: return null
    if (!host.endsWith(".t3mesh.invalid") && !host.endsWith(".ts.net")) return null
    if (!document.matches(url.encodedPath ?: return null)) return null
    val target = runCatching { URI(url.buildUpon().fragment(null).build().toString()) }
      .getOrNull() ?: return error(400)
    if (target.userInfo != null || target.host?.lowercase() != host) return error(400)
    val proxy = proxyFor(target) ?: return null
    val endpoint = proxy.address() as? InetSocketAddress ?: return error(503)
    if (proxy.type() != Proxy.Type.HTTP || endpoint.address?.isLoopbackAddress != true || endpoint.port <= 1)
      return error(503)

    var connection: HttpURLConnection? = null
    try {
      val http = target.toURL().openConnection(proxy) as HttpURLConnection
      connection = http
      http.instanceFollowRedirects = false
      http.useCaches = false
      http.connectTimeout = 15_000
      http.readTimeout = 30_000
      http.setRequestProperty("Accept", "text/html")
      val status = http.responseCode
      if (status != 200) return error(if (status in 400..599) status else 502)

      // Keep the signed document at its original URL with the server's opaque-origin sandbox.
      val type = http.contentType?.substringBefore(';')?.trim()
      val policy = http.getHeaderField("Content-Security-Policy") ?: return error(502)
      if (!"text/html".equals(type, ignoreCase = true) || !sandbox.containsMatchIn(policy) ||
        policy.contains("allow-same-origin", ignoreCase = true)) return error(502)
      val headers = mutableMapOf<String, String>()
      for ((name, values) in http.headerFields) {
        if (name == null || values.isNullOrEmpty()) continue
        when (name.lowercase()) {
          "connection", "transfer-encoding", "content-encoding", "content-length", "set-cookie" -> continue
          else -> headers[name] = values.joinToString(", ")
        }
      }
      val body = object : FilterInputStream(http.inputStream) {
        override fun close() {
          try { super.close() } finally { http.disconnect() }
        }
      }
      val response = WebResourceResponse("text/html", "UTF-8", 200, "OK", headers, body)
      connection = null
      return response
    } catch (_: Exception) {
      return error(502)
    } finally {
      connection?.disconnect()
    }
  }

  private fun error(status: Int) = WebResourceResponse(
    "text/plain", "UTF-8", status, "Document unavailable",
    mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0))
  )
}
