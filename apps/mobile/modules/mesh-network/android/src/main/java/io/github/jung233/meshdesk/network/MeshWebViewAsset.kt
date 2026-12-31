package io.github.jung233.meshdesk.network

import android.net.Uri
import android.webkit.WebResourceResponse
import java.net.Proxy
import java.net.URI

/** Chromium resolves private names separately from React Native's HTTP client. */
internal object MeshWebViewAsset {
  fun load(url: Uri, proxyFor: (URI) -> Proxy?): WebResourceResponse? {
    if (!MeshDocumentClient.handles(url.host, url.encodedPath)) return null
    val target = runCatching { URI(url.buildUpon().fragment(null).build().toString()) }.getOrNull()
    val result = if (target == null || !url.host.equals(target.host, ignoreCase = true)) {
      MeshDocumentClient.error(400)
    } else {
      MeshDocumentClient.load(target, proxyFor)
    }
    return result?.let { document ->
      val ok = document.status == 200
      WebResourceResponse(
        if (ok) "text/html" else "text/plain",
        "UTF-8",
        document.status,
        if (ok) "OK" else "Document unavailable",
        document.headers,
        document.body
      )
    }
  }
}
