// Generated from CLIENT_EVENT_FAILURE_REASON_SCHEMA.
package com.deepflywheel.pressay

enum class PressayRunFailure(val wireValue: String) {
  MICROPHONE_UNAVAILABLE("microphone_unavailable"),
  MICROPHONE_PERMISSION_DENIED("microphone_permission_denied"),
  NOTIFICATION_PERMISSION_DENIED("notification_permission_denied"),
  CAPTURE_FAILED("capture_failed"),
  AUDIO_ENCODING_FAILED("audio_encoding_failed"),
  NETWORK_UNAVAILABLE("network_unavailable"),
  SERVICE_UNAVAILABLE("service_unavailable"),
  QUOTA_EXHAUSTED("quota_exhausted"),
  AUTHENTICATION_FAILED("authentication_failed"),
  COMMAND_FAILED("command_failed"),
  REFINEMENT_FAILED("refinement_failed"),
  TIMEOUT("timeout"),
  DELIVERY_IN_FLIGHT("delivery_in_flight"),
  CLIPBOARD_WRITE_FAILED("clipboard_write_failed"),
  HISTORY_WRITE_FAILED("history_write_failed"),
  GESTURE_REJECTED("gesture_rejected"),
  INPUT_BLOCKED("input_blocked"),
  UNKNOWN("unknown"),
}
