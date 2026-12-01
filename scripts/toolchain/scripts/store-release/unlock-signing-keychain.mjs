#!/usr/bin/env node

/**
 * Unlock the automated signature keychain at the start of release (idempotent, no interaction required).
 *
 * `pressay-release` The keychain features 6-hour automatic lockout and sleep mode lockout—this is intentional.
 * (Keys should not be left unlocked for long periods), the cost is that they must be unlocked before each release. iOS path:
 * `ensureAppleSigningKeychain` It has always been like this; the macOS desktop path previously missed this step.
 * So during the overnight release, electron-builder called codesign, and the keychain password box popped up directly.
 * (Released on 2026-08-08). There is only one entry for unlocking in the release process; no other implementations are allowed.
 *
 * The password is in the 0600 file of `artifacts/apple-signing/`.
 * The partition list of the private key has been authorized to codesign during the migration process. After unlocking, no pop-ups will appear throughout the process.
 */
import {
  authorizeAppleSigningKeys,
  ensureAppleSigningKeychain,
} from './apple-signing-keychain.mjs';

const { password } = ensureAppleSigningKeychain();
authorizeAppleSigningKeys(password);
console.log('自动化签名钥匙串已解锁（pressay-release）。');
