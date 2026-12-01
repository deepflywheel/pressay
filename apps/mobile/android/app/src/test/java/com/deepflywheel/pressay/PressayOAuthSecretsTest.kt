package com.deepflywheel.pressay

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Official login handover PKCE: S256 vector from Appendix B of RFC 7636 and server-side secret format. */
class PressayOAuthSecretsTest {
  /** android.util.Base64 is a stub in the JVM; it implements the same semantics using the URL-safe unpadded encoding provided by the JDK. */
  private val encode: (ByteArray) -> String = { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }

  @Test
  fun 挑战遵循RFC7636S256() {
    assertEquals(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      PressayOAuthSecrets.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", encode)
    )
  }

  @Test
  fun 秘密匹配服务器形状永不重复() {
    val first = PressayOAuthSecrets.make(encode = encode)
    val second = PressayOAuthSecrets.make(encode = encode)
    for (secret in listOf(first.verifier, first.flowId, first.challenge)) {
      assertTrue(secret, Regex("^[A-Za-z0-9_-]{43}$").matches(secret))
    }
    assertEquals(PressayOAuthSecrets.challenge(first.verifier, encode), first.challenge)
    assertNotEquals(first.verifier, first.flowId)
    assertNotEquals(first, second)
  }
}
