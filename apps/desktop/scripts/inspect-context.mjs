#!/usr/bin/env node
import { desktopArtifacts } from './desktop-artifacts.mjs';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const desktopRoot = fileURLToPath(new URL('../', import.meta.url));
class InspectionError extends Error {}

/** Only the length of the text and the occurrence of the markers are returned. Applications, titles, URLs, and any additional text are not provided. */
export function summarizeContext(context, marker) {
  if (!marker) throw new Error('测试标记不能为空');
  const fields = {};
  const values = {
    'input.before': context?.input?.before,
    'input.selected': context?.input?.selected,
    'input.after': context?.input?.after,
    visibleText: context?.visibleText,
    relatedBefore: context?.relatedBefore,
    relatedAfter: context?.relatedAfter,
  };
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string')
      fields[name] = { utf16Length: value.length, markerFound: value.includes(marker) };
  }
  return {
    available: context !== null,
    fields,
    matchedFields: Object.keys(fields).filter((name) => fields[name].markerFound),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      marker: { type: 'string' },
      'app-name': { type: 'string' },
      delay: { type: 'string', default: '8' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      '用法：node apps/desktop/scripts/inspect-context.mjs --marker 测试标记 --app-name TextEdit [--delay 8]',
    );
    console.log('在倒计时结束前切到目标窗口并聚焦输入框。只检查读取，不开麦、不出网、不保存正文。');
    return;
  }
  if (!values.marker?.trim() || values.marker.length > 256)
    throw new Error('请用 --marker 指定 1–256 个 UTF-16 单元的非空测试文字');
  if (!values['app-name']?.trim())
    throw new InspectionError('请用 --app-name 指定目标应用名称，避免误把终端或聊天窗口当作目标');
  const delay = Number(values.delay);
  if (!Number.isFinite(delay) || delay < 0 || delay > 60) throw new Error('--delay 须为 0–60 秒');
  if (!['darwin', 'win32'].includes(process.platform))
    throw new Error('本地读取检查仅支持 macOS 与 Windows');

  // Load the actual NativeHelper facade using Vite, maintaining its target validation, contracts, and 500ms timeout.
  // Do not build the application, do not generate a release, do not start the renderer or network listener.
  const { createServer } = await import('vite');
  const server = await createServer({
    root: desktopRoot,
    configFile: false,
    appType: 'custom',
    cacheDir: path.join(desktopRoot, 'node_modules/.cache/context-inspection'),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null, hmr: false },
    resolve: {
      alias: {
        '@runtime-profile-definition': path.join(
          desktopRoot,
          'src/shared/runtime-profile-definition.ts',
        ),
        '@runtime-profile-data-definition': path.join(
          desktopRoot,
          'src/main/runtime/runtime-profile-data-definition.ts',
        ),
      },
    },
  });
  let helper;
  try {
    const { NativeHelper, helperBinaryRelativePath } = await server.ssrLoadModule(
      '/src/main/system/native-helper.ts',
    );
    const { trimContextSelection } = await server.ssrLoadModule(
      '/src/main/voice/dictation-context.ts',
    );
    const binary = path.join(desktopArtifacts, ...helperBinaryRelativePath());
    if (!existsSync(binary))
      throw new InspectionError('缺少原生 Reader，请先运行桌面包的 build:native');
    const sources = path.join(
      desktopRoot,
      'native',
      process.platform === 'darwin' ? 'mac-helper/Sources' : 'windows-helper',
    );
    if (
      readdirSync(sources)
        .filter((name) => /\.(swift|cs)$/u.test(name))
        .some((name) => statSync(path.join(sources, name)).mtimeMs > statSync(binary).mtimeMs)
    ) {
      throw new InspectionError('原生 Reader 早于当前源代码，请先运行桌面包的 build:native');
    }
    helper = new NativeHelper({ command: binary, args: [], entry: binary });
    await helper.start();
    if (!(await helper.permissions()).accessibility)
      throw new InspectionError('辅助功能未授权，尚未读取目标文字');
    console.log(`请在 ${delay} 秒内切到测试窗口并点击输入框，保持焦点直到读取结束。`);
    await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    const focus = await helper.focusContext();
    console.log(`实际前台应用：${String(focus.appName ?? '未知')}`);
    if (focus.appName !== values['app-name'])
      throw new InspectionError('前台应用与指定目标不同，未读取正文；请切到目标应用后重试');
    const target = focus.focusTargetId;
    if (typeof target !== 'string' || !target || focus.secure === true)
      throw new InspectionError('当前没有可检查的非安全输入目标');
    const phases = [];
    for (const phase of ['input', 'visible', 'related']) {
      const started = performance.now();
      const context = await helper.dictationContext(phase, target);
      phases.push({
        phase,
        elapsedMs: Math.round(performance.now() - started),
        ...summarizeContext(context ? trimContextSelection(context) : null, values.marker),
      });
    }
    const sameTarget = (await helper.focusContext()).focusTargetId === target;
    const markerFound = sameTarget && phases.some((phase) => phase.matchedFields.length > 0);
    console.log(
      JSON.stringify(
        {
          check: 'native-reader-only',
          platform: process.platform,
          sameTarget,
          markerFound,
          phases,
        },
        null,
        2,
      ),
    );
    console.log(
      markerFound
        ? '已在原生读取结果中找到测试文字；这一步尚未检查口述请求或模型效果。'
        : '没有证明读到测试文字。请检查目标、输入框支持情况与读取范围；缺席或超时也会导致未命中。',
    );
    if (!markerFound) process.exitCode = 1;
  } finally {
    helper?.stop();
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    // The initialization error has no text, but the underlying error may contain context; unknown exceptions are not directly output.
    console.error(
      error instanceof InspectionError
        ? error.message
        : '读取检查未完成。请确认参数、当前原生 Reader 和辅助功能权限，使用 --help 查看用法。',
    );
    process.exitCode = 1;
  });
}
