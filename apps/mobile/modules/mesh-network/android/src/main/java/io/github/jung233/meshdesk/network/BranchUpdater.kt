package io.github.jung233.meshdesk.network

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

class BranchFileProvider : FileProvider()

@Suppress("DEPRECATION")
internal object BranchUpdater {
  private val versionPattern = Regex("""\d+\.\d+\.\d+(?:-nightly\.\d{8}\.\d+)?-raymond-branch-\d+\.\d+""")
  private const val releases = "https://github.com/jung233/t3code/releases/download"
  private const val feeds = "https://raw.githubusercontent.com/jung233/t3code/raymond-updates"
  private const val limit = 512L * 1024 * 1024
  private fun installed(context: Context) =
    context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)

  private fun read(url: String, max: Long, consume: (ByteArray, Int) -> Unit) {
    val conn = URL(url).openConnection() as HttpsURLConnection
    conn.connectTimeout = 12_000
    conn.readTimeout = 30_000
    conn.useCaches = false
    try {
      check(conn.responseCode == 200 && conn.url.protocol == "https")
      conn.inputStream.use { input ->
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          total += count
          check(total <= max)
          consume(buffer, count)
        }
        check(total > 0)
      }
    } finally {
      conn.disconnect()
    }
  }

  private fun manifest(context: Context): JSONObject? {
    val current = installed(context)
    val nightly = current.versionName.orEmpty().contains("-nightly.")
    val track = if (nightly) "nightly" else "latest"
    val bytes = java.io.ByteArrayOutputStream()
    read("$feeds/android-$track.json", 8192L) { buffer, count -> bytes.write(buffer, 0, count) }
    val update = JSONObject(bytes.toString("UTF-8"))
    val version = update.getString("version")
    check(versionPattern.matches(version) && nightly == version.contains("-nightly."))
    check(Regex("[0-9a-f]{64}").matches(update.getString("sha256")))
    check(update.getLong("size") in 1L..limit)
    if (update.getLong("versionCode") <= current.versionCode.toLong()) return null
    return update
  }

  fun checkVersion(context: Context): String = manifest(context)?.getString("version").orEmpty()

  @Synchronized fun install(context: Context, expectedVersion: String): String {
    val update = manifest(context) ?: return "current"
    val version = update.getString("version")
    check(version == expectedVersion)
    val pm = context.packageManager
    if (Build.VERSION.SDK_INT >= 26 && !pm.canRequestPackageInstalls()) {
      val uri = Uri.parse("package:" + context.packageName)
      context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, uri)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      return "permission"
    }
    val folder = File(context.cacheDir, "branch-updates").apply { mkdirs() }
    val apk = File(folder, "update.apk")
    val tmp = File.createTempFile("download", ".part", folder)
    try {
      val digest = MessageDigest.getInstance("SHA-256")
      tmp.outputStream().buffered().use { out ->
        read("$releases/v$version/T3-Code-$version-android-arm64-v8a.apk", update.getLong("size")) { b, n ->
          out.write(b, 0, n)
          digest.update(b, 0, n)
        }
      }
      check(tmp.length() == update.getLong("size"))
      check(digest.digest().joinToString("") { "%02x".format(it) } == update.getString("sha256"))
      check(tmp.renameTo(apk))
      val candidate: PackageInfo = checkNotNull(pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNATURES))
      val current = installed(context)
      check(candidate.packageName == context.packageName && candidate.versionName == version)
      check(candidate.versionCode > current.versionCode && candidate.versionCode.toLong() == update.getLong("versionCode"))
      val signatures = checkNotNull(current.signatures)
      check(signatures.isNotEmpty() && signatures.contentEquals(candidate.signatures))
      val uri = FileProvider.getUriForFile(context, context.packageName + ".branch-updates", apk)
      context.startActivity(Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
      return "installer"
    } finally {
      tmp.delete()
    }
  }
}
