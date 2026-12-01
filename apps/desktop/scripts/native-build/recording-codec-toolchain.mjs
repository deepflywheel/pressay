import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { prepareSourceArchives } from '../../../../scripts/development/cache/native-source-cache.mjs';

// This is a private archive copy of the current build; the persistent download cache is owned by the product source code cache entry.
export const codecArchiveDirectory = (desktopRoot) =>
  path.join(desktopRoot, 'node_modules', '.cache', 'recording-codec');

/** The same Visual Studio instance supports CMake and dual-architecture compilers; the development tools PATH does not need to be preconfigured for regular sessions. */
export function windowsCodecToolchain({ execute = execFileSync, environment = process.env } = {}) {
  const vswhere = path.win32.join(
    environment['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  const [installation] = JSON.parse(
    execute(
      vswhere,
      [
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
        'Microsoft.VisualStudio.Component.VC.CMake.Project',
        '-format',
        'json',
      ],
      { encoding: 'utf8' },
    ).trim() || '[]',
  );
  const major = installation?.installationVersion?.split('.')[0];
  if (!/^\d+$/u.test(major ?? '') || !path.win32.isAbsolute(installation?.installationPath ?? '')) {
    throw new Error(
      'Windows 录音编码库需要 Visual Studio 的 x64 与 ARM64 C++ 编译工具及 CMake 组件',
    );
  }
  const cmake = path.win32.join(
    installation.installationPath,
    'Common7',
    'IDE',
    'CommonExtensions',
    'Microsoft',
    'CMake',
    'CMake',
    'bin',
    'cmake.exe',
  );
  const { generators } = JSON.parse(execute(cmake, ['-E', 'capabilities'], { encoding: 'utf8' }));
  const generator = generators.find(
    (item) => item.platformSupport && item.name.startsWith(`Visual Studio ${major} `),
  );
  if (!generator) throw new Error(`CMake 未提供已安装 Visual Studio ${major} 的平台生成器`);
  return { cmake, generator: generator.name, installationPath: installation.installationPath };
}

export async function prepareCodecArchives(sources, directory, options = {}) {
  await prepareSourceArchives(sources, directory, options);
}
