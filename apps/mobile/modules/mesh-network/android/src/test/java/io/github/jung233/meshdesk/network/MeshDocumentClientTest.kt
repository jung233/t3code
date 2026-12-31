package io.github.jung233.meshdesk.network

import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URI
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MeshDocumentClientTest {
  private val host = "7" + "t".repeat(51) + ".n" + "a".repeat(24) + ".t3mesh.invalid"
  private val target = URI("http://$host/api/assets/workspace.signature/report.html?revision=2")
  private val policy = "sandbox allow-scripts allow-forms allow-popups allow-downloads"

  private fun MockWebServer.proxy() =
    Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port))

  private fun html() = MockResponse()
    .setHeader("Content-Type", "text/html; charset=utf-8")
    .setHeader("Content-Security-Policy", policy)

  @Test fun streamsDecodedHtmlAndKeepsTheSandbox() {
    val page = "<!doctype html><meta charset=utf-8><svg>图</svg>"
    val compressed = Buffer().apply {
      GZIPOutputStream(outputStream()).use { it.write(page.toByteArray()) }
    }
    MockWebServer().use { server ->
      server.start()
      server.enqueue(
        html().setHeader("Content-Encoding", "gzip")
          .setHeader("Set-Cookie", "ignored=1").setBody(compressed)
      )
      val response = requireNotNull(MeshDocumentClient.load(target) { server.proxy() })
      assertEquals(200, response.status)
      assertEquals(page, response.body.bufferedReader().use { it.readText() })
      assertEquals(policy, response.headers["Content-Security-Policy"])
      assertFalse(
        response.headers.keys.any {
          it.lowercase() in setOf("content-encoding", "content-length", "set-cookie")
        }
      )
      val request = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
      assertEquals("GET $target HTTP/1.1", request.requestLine)
      assertEquals("gzip", request.getHeader("Accept-Encoding"))
      assertNull(request.getHeader("Cookie"))
      assertNull(request.getHeader("Authorization"))
    }
  }

  @Test fun usesTheCurrentLoopbackRouteAndRejectsUnsafeResponses() {
    MockWebServer().use { server ->
      server.start()
      val responses = listOf(
        MockResponse().setResponseCode(503) to 503,
        MockResponse().setResponseCode(302).setHeader("Location", "https://example.org/") to 502,
        html().removeHeader("Content-Security-Policy") to 502,
        html().setHeader("Content-Security-Policy", "sandbox allow-same-origin") to 502,
        html().setHeader("Content-Type", "text/plain") to 502,
        html().setHeader("Content-Encoding", "br") to 502,
        html().setBody("ready") to 200,
      )
      for ((reply, expected) in responses) {
        server.enqueue(reply)
        val response = requireNotNull(MeshDocumentClient.load(target) { server.proxy() })
        val body = response.body.bufferedReader().use { it.readText() }
        assertEquals(expected, response.status)
        if (expected == 200) {
          assertEquals("ready", body)
        } else {
          assertEquals("no-store", response.headers["Cache-Control"])
          assertTrue(body.isNotBlank())
          assertFalse(body.contains(target.rawPath))
        }
      }
      assertEquals(responses.size, server.requestCount)
    }
  }

  @Test fun retriesOnTheNewPairedRouteAfterReconnection() {
    val offline = requireNotNull(MeshDocumentClient.load(target) { error("reconnecting") })
    assertEquals(502, offline.status)
    offline.body.close()
    MockWebServer().use { first ->
      MockWebServer().use { second ->
        first.start()
        second.start()
        first.enqueue(MockResponse().setResponseCode(403))
        second.enqueue(html().setBody("restored"))
        var route = first.proxy()
        val denied = requireNotNull(MeshDocumentClient.load(target) { route })
        assertEquals(403, denied.status)
        denied.body.close()
        route = second.proxy()
        val restored = requireNotNull(MeshDocumentClient.load(target) { route })
        assertEquals("restored", restored.body.bufferedReader().use { it.readText() })
        assertEquals(1, first.requestCount)
        assertEquals(1, second.requestCount)
      }
    }
  }

  @Test fun keepsPrivateDocumentsOnThePairedRoute() {
    val foreign = Proxy(Proxy.Type.HTTP, InetSocketAddress("192.0.2.1", 8080))
    for (proxy in listOf(null, Proxy.NO_PROXY, foreign)) {
      val response = requireNotNull(MeshDocumentClient.load(target) { proxy })
      assertEquals(503, response.status)
      response.body.close()
    }
    assertNull(
      MeshDocumentClient.load(URI("https://example.org" + target.rawPath)) {
        error("external")
      }
    )
    assertNull(MeshDocumentClient.load(target.resolve("logo.svg")) { error("image") })
    assertNull(MeshDocumentClient.load(target.resolve("/api/session")) { error("session") })
    assertNull(
      MeshDocumentClient.load(URI("https://computer.example.ts.net" + target.rawPath)) {
        null
      }
    )
  }
}
