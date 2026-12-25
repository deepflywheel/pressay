import koffi from 'koffi';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  app: { isPackaged: true },
  definition: { kind: 'development' as 'development' | 'e2e' | 'production' },
}));
vi.mock('electron', () => ({ app: state.app }));
vi.mock('@runtime-profile-definition', () => ({ RUNTIME_PROFILE_DEFINITION: state.definition }));

const nativeDirectory =
  process.platform === 'win32'
    ? `win-${process.arch}`
    : process.platform === 'darwin'
      ? 'macos'
      : `linux-${process.arch}`;
const nativeFile =
  process.platform === 'win32'
    ? 'pressay-opusenc.dll'
    : process.platform === 'darwin'
      ? 'libpressay-opusenc.dylib'
      : 'libpressay-opusenc.so';
const nativeSource = fileURLToPath(
  new URL(
    `../../../../artifacts/desktop/native/recording-codec/${nativeDirectory}/${nativeFile}`,
    import.meta.url,
  ),
);
const loaded = new Set<ReturnType<typeof koffi.load>>();
let resources: string;
let resourcesDescriptor: PropertyDescriptor | undefined;
beforeEach(() => {
  vi.resetModules();
  const load = koffi.load.bind(koffi);
  vi.spyOn(koffi, 'load').mockImplementation((...args) => {
    const library = load(...args);
    loaded.add(library);
    return library;
  });
  state.app.isPackaged = true;
  resources = mkdtempSync(path.join(tmpdir(), 'pressay-codec-resources-'));
  resourcesDescriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources });
});
afterEach(() => {
  if (resourcesDescriptor) Object.defineProperty(process, 'resourcesPath', resourcesDescriptor);
  else Reflect.deleteProperty(process, 'resourcesPath');
  vi.restoreAllMocks();
  for (const library of loaded) library.unload();
  loaded.clear();
  rmSync(resources, { recursive: true, force: true });
});
async function encodeRecording() {
  const { createRecordingEncoder, inspectRecordingAudio } =
    await import('../../src/main/audio/recording-audio.js');
  const encoder = createRecordingEncoder();
  try {
    const bytes = Buffer.concat([encoder.encode(new Uint8Array(3200)), encoder.finish()]);
    expect(inspectRecordingAudio(bytes)).toMatchObject({ sampleCount: 1600, sealed: true });
  } finally {
    encoder.free();
  }
}

it.each(['development', 'e2e'] as const)(
  '[pressay-rf-2026-10-25-5] %s独立壳即使isPackaged=true也使用源码编码库保存真实录音',
  async (kind) => {
    state.definition.kind = kind;
    await encodeRecording();
  },
);
it('正式安装包只使用随包资源，能完成真实编码', async () => {
  state.definition.kind = 'production';
  mkdirSync(path.join(resources, 'native'));
  copyFileSync(nativeSource, path.join(resources, 'native', nativeFile));
  await encodeRecording();
});
it('正式安装包缺库时显性失败，不借用开发机的源码构建产物', async () => {
  state.definition.kind = 'production';
  const { createRecordingEncoder } = await import('../../src/main/audio/recording-audio.js');

  expect(() => createRecordingEncoder()).toThrow('Recording encoder unavailable');
});
it('未打包的production源码验证仍可使用源码编码库', async () => {
  state.definition.kind = 'production';
  state.app.isPackaged = false;
  await encodeRecording();
});

it.each([3, 320, 16003])(
  '实时官方编码在 %i 个输入样本后完整封口，只有一组容器头',
  async (sampleCount) => {
    state.definition.kind = 'development';
    const { createRecordingEncoder, inspectRecordingAudio } =
      await import('../../src/main/audio/recording-audio.js');
    const encoder = createRecordingEncoder({ realtime: true });
    const pages: Buffer[] = [];
    try {
      for (let offset = 0; offset < sampleCount; offset += 320)
        pages.push(encoder.encode(new Uint8Array(Math.min(320, sampleCount - offset) * 2)));

      expect(pages.reduce((size, page) => size + page.length, 0)).toBeGreaterThan(0);
      const audio = Buffer.concat([...pages, encoder.finish()]);

      expect(inspectRecordingAudio(audio)).toMatchObject({ sampleCount, sealed: true });
      expect(audio.toString('latin1').match(/OpusHead/g)).toHaveLength(1);
    } finally {
      encoder.free();
    }
  },
);
