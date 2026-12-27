package io.github.jung233.meshdesk.network

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object NodeKey {
  private const val alias = "t3code.233.private-network"
  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  fun open(dir: File): String {
    val storage = store()
    val key = storage.getKey(alias, null) as? SecretKey ?: run {
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build())
      generator.generateKey()
    }
    dir.mkdirs()
    val file = AtomicFile(File(dir, "network.key"))
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    val data = if (file.baseFile.exists()) {
      val raw = file.readFully()
      require(raw.size == 60)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, raw, 0, 12))
      cipher.doFinal(raw, 12, raw.size - 12)
    } else {
      val fresh = ByteArray(32).also { SecureRandom().nextBytes(it) }
      cipher.init(Cipher.ENCRYPT_MODE, key)
      val encrypted = cipher.iv + cipher.doFinal(fresh)
      val out = file.startWrite()
      try {
        out.write(encrypted)
        file.finishWrite(out)
      } catch (error: Exception) {
        file.failWrite(out)
        throw error
      }
      fresh
    }
    return try { Base64.encodeToString(data, Base64.NO_WRAP) } finally { data.fill(0) }
  }

  fun forget() { store().deleteEntry(alias) }
}
