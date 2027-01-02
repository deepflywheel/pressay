package com.deepflywheel.pressay

import org.json.JSONObject

/**
 * Pure determination of account isolation on the out-of-network side.
 *
 * The host app does not switch accounts when the IME is active; it can only be done at each convergence point using the currently read `auth.json` as the owner.
 * Compare with the owner captured during state caching; here, two testable judgments are consolidated:
 * Credential retrieval and comparison are from the same `auth.json` read snapshot: owner and token come from the same snapshot.
 *   Split reading, can switch accounts between two readings.
 * - Main/List: Network Gatekeeper: The main content captured at the start must be equal to the owner in the snapshot before the network is released.
 *   Identical to the instruction mode exit network (PressayRewriteClient.rewriteSelection).
 */
data class PressayAuthSnapshot(val ownerId: String?, val accessToken: String?) {
  companion object {
    /** One `auth.json` read (`{session:{accessToken}, userId}`) of the overall projection; no reading possible, meaning both are empty. */
    fun of(auth: JSONObject?): PressayAuthSnapshot = PressayAuthSnapshot(
      ownerId = auth?.optString("userId")?.ifBlank { null },
      accessToken = auth?.optJSONObject("session")?.optString("accessToken")?.ifBlank { null }
    )
  }
}

/** Read device.json with the host app, and records from older versions of single accounts remain valid. */
internal fun hasDataSendingConsent(device: JSONObject, ownerId: String?): Boolean {
  if (ownerId.isNullOrEmpty()) return false
  if (device.opt("consentOwnerId") == ownerId) return true
  val owners = device.optJSONArray("consentOwnerIds") ?: return false
  if (owners.length() > 64) return false
  val entries = (0 until owners.length()).map { owners.opt(it) }
  return entries.all { it is String } && ownerId in entries
}

/** Network gate closure: The owner has not captured the situation (stored pending login) or the situation does not match the snapshot, so the network gate does not open. */
object PressayOutboundOwnerGate {
  fun allows(capturedOwnerId: String?, snapshotOwnerId: String?): Boolean = capturedOwnerId != null && capturedOwnerId == snapshotOwnerId
}
