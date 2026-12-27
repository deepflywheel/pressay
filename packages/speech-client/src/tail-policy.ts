// Shared by the streaming detector and the Android generator. All input is 16 kHz PCM16.
export const tailPolicy = {
  frameSamples: 320,
  framesPerWindow: 25,
  minActiveFrames: 10,
  minRms: 64,
  crossingSpread: 2,
  sparseWindows: 8,
  energyRatio: 4,
  timestampSlackMs: 300,
  pendingLimit: 20000,
};
