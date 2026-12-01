/**
 * The native layer transmits PCM across the React Native bridge using Base64.
 *
 * Passing number[] will expand each byte into a JS/Objective-C numeric object. This occurs during continuous recording.
 * Will create a large number of short-lived objects and occupy the UI thread. Base64 only transmits a string across the bridge, and after decoding, it still remains
 * Sending a binary frame from ArrayBuffer to WebSocket.
 */
export function decodePcmBase64(base64: string): ArrayBuffer {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}
