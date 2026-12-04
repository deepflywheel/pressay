---
title: Platform support
description: Find the source-build guide for each client and see what was verified against a local API.
---

macOS and the iOS simulator were tested against a local API using public commit `755f6fa`. macOS and a physical iPhone were tested again using `6b39250`, along with Windows and a physical Android device. See the [verification record](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification) for the tested environment and results.

| Platform            | Source build                                              | Verified against local API                                                                                                                                 |
| ------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS               | [macOS development guide](../macos/)                      | Built, signed in, recorded audio, and inserted text into TextEdit.                                                                                         |
| iOS simulator       | [iOS development guide](../ios/)                          | Built and installed the Debug app and keyboard extension. Opened the app in Device Hub and completed local sign-in. Keyboard dictation remains unverified. |
| iOS physical device | [iOS development guide](../ios/#run-on-a-physical-iphone) | Built and installed the Debug app and keyboard extension, signed in, and inserted dictated text into Notes through the Pressay keyboard.                   |
| Windows             | [Windows development guide](../windows/)                  | Verified from a clean checkout on Windows 11: build, sign-in, and dictation.                                                                               |
| Android             | [Android development guide](../android/)                  | Verified on a physical device. The emulator is pending validation.                                                                                         |

The official desktop installers and store apps use the Pressay service. See [Self-hosting](../self-hosting/#connect-a-client) for the API addresses available to development builds.
