// Shared by the streaming detector and the Android generator. All input is 16 kHz PCM16.
export const tailPolicy = {
  frameSamples: 320,
  framesPerWindow: 25,
  minActiveFrames: 10,
  minRms: 64,
  crossingSpread: 2,
  // Require local activity within the uncovered interval, independent of the window boundary.
  localFrames: 10,
  minLocalActive: 5,
  sparseWindows: 8,
  energyRatio: 4,
  timestampSlackMs: 300,
  pendingLimit: 20000,
};
