package io.github.jung233.meshdesk.network

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** Fetch signed HTML on the paired route while keeping the original WebView origin. */
internal object MeshDocumentClient {
  private val document = Regex(
    "/api/assets/[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+/[^/]+[.]html?",
    RegexOption.IGNORE_CASE
  )
  private val sandbox = Regex("""(?:^|;)\s*sandbox(?:\s|;|$)""", RegexOption.IGNORE_CASE)
  private val hopHeaders = setOf(
    "connection", "transfer-encoding", "content-encoding", "content-length", "set-cookie",
    "proxy-authenticate", "proxy-authorization", "keep-alive", "upgrade", "trailer", "te"
  )
  private val client by lazy {
    OkHttpClient.Builder()
      .followRedirects(false)
      .followSslRedirects(false)
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(30, TimeUnit.SECONDS)
      .build()
  }

  class Document(val status: Int, val headers: Map<String, String>, val body: InputStream)

  fun handles(host: String?, path: String?): Boolean {
    val name = host.orEmpty().lowercase()
    return (name.endsWith(".t3mesh.invalid") || name.endsWith(".ts.net")) &&
      document.matches(path.orEmpty())
  }

  fun load(target: URI, proxyFor: (URI) -> Proxy?): Document? {
    val pinned = target.host.orEmpty().endsWith(".t3mesh.invalid", ignoreCase = true)
    val privateOrigin = target.scheme == "http" && (target.port == -1 || target.port == 80)
    return when {
      !handles(target.host, target.rawPath) -> null
      target.rawUserInfo != null -> error(400)
      pinned && !privateOrigin -> error(400)
      !pinned && target.scheme != "https" -> null
      else -> onPairedRoute(target, pinned, proxyFor)
    }
  }

  private fun Proxy.isLocalHttp(): Boolean {
    val endpoint = address() as? InetSocketAddress ?: return false
    return type() == Proxy.Type.HTTP && endpoint.address?.isLoopbackAddress == true &&
      endpoint.port > 1
  }

  private fun onPairedRoute(target: URI, pinned: Boolean, proxyFor: (URI) -> Proxy?): Document? =
    try {
      val proxy = proxyFor(target)
      when {
        proxy == null -> if (pinned) error(503) else null
        !proxy.isLocalHttp() -> error(503)
        else -> fetch(target, proxy)
      }
    } catch (_: Exception) {
      error(502)
    }

  private fun Response.isSandboxedHtml(): Boolean {
    val type = header("Content-Type")?.substringBefore(';')?.trim()
    val policy = header("Content-Security-Policy").orEmpty()
    val encoding = header("Content-Encoding") ?: "identity"
    return "text/html".equals(type, ignoreCase = true) &&
      sandbox.containsMatchIn(policy) &&
      !policy.contains("allow-same-origin", ignoreCase = true) &&
      encoding.equals("identity", ignoreCase = true)
  }

  private fun fetch(target: URI, proxy: Proxy): Document {
    val request = Request.Builder().url(target.toASCIIString())
      .header("Accept", "text/html")
      .header("Cache-Control", "no-cache")
      .build()
    // OkHttp negotiates and decodes gzip before handing the stream to Chromium.
    val reply = client.newBuilder().proxy(proxy).build().newCall(request).execute()
    val body = reply.body
    if (reply.code != 200 || body == null || !reply.isSandboxedHtml()) {
      reply.close()
      return error(if (reply.code in 400..599) reply.code else 502)
    }
    val headers = reply.headers.names().filterNot { it.lowercase() in hopHeaders }
      .associateWith { reply.headers(it).joinToString(", ") }
    // WebView closes the stream when the page finishes or navigation is cancelled.
    return Document(200, headers, body.byteStream())
  }

  // A nonempty error body keeps Chromium from substituting a page with the signed URL.
  fun error(status: Int) = Document(
    status,
    mapOf("Cache-Control" to "no-store"),
    ByteArrayInputStream("Document unavailable".toByteArray())
  )
}
