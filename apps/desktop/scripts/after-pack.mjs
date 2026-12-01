#!/usr/bin/env node
// electron-builder afterPack unified entry: The packaging directories for each platform and architecture first pass the asar access control.
// Perform platform-specific processing; the access control fails before signature, notarization, and installer compression, avoiding wasting subsequent time-consuming steps.
import { assertPackagedAsarScope } from './asar-scope.mjs';
import prepareWindowsNativeResources from './windows-package/after-pack-windows.mjs';

export default async function afterPack(context) {
  assertPackagedAsarScope(context);
  await prepareWindowsNativeResources(context);
}
