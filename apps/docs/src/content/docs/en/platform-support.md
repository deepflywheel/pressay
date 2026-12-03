---
title: Platform support
description: Find the source-build guide for each client and see what was verified against a local API.
---

macOS and iOS were tested against a local API using public commit `755f6fa`. See the [verification record](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification) for the tested environment and results.

| Platform            | Source build                                                                                                         | Verified against local API                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS               | [macOS development guide](../macos/)                                                                                 | Built, signed in, recorded audio, and inserted text into TextEdit.                                                                                         |
| iOS simulator       | [iOS development guide](../ios/)                                                                                     | Built and installed the Debug app and keyboard extension. Opened the app in Device Hub and completed local sign-in. Keyboard dictation remains unverified. |
| iOS physical device | [Mobile repository guide](https://github.com/deepflywheel/pressay/blob/main/apps/mobile/README.md#checks-and-builds) | Pending physical-device validation.                                                                                                                        |
| Windows             | [Windows development guide](../windows/)                                                                             | Pending clean-checkout validation.                                                                                                                         |
| Android             | [Android development guide](../android/)                                                                             | Pending emulator and physical-device validation.                                                                                                           |

The official desktop installers and store apps use the Pressay service. See [Self-hosting](../self-hosting/#connect-a-client) for the API addresses available to development builds.
