import { onTestFinished } from 'vitest';

export function onPlatform(platform: NodeJS.Platform): void {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  });
}
