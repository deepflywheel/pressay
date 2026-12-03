import { windowsCodecToolchain } from '../../../apps/desktop/scripts/native-build/recording-codec-toolchain.mjs';
import { fail, ok, warn } from './checks.mjs';

// Fixed local development ports. Clients and the Google OAuth callback are registered against
// them, so a clash has to be fixed on the machine rather than by moving ports.
export const developmentPorts = { server: 10040, web: 10041, admin: 10042 };

/** Parse the ranges printed by `netsh int ipv4 show excludedportrange protocol=tcp`. */
export function parseExcludedPortRanges(text) {
  const ranges = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/u.exec(line);
    if (match) ranges.push({ start: Number(match[1]), end: Number(match[2]) });
  }
  return ranges;
}

/** Parse `netsh int ipv4 show dynamicport tcp`; localized Windows may use a full-width colon. */
export function parseDynamicPortRange(text) {
  const numbers = [...text.matchAll(/[:：]\s*(\d+)/gu)].map((match) => Number(match[1]));
  return numbers.length >= 2 ? { start: numbers[0], count: numbers[1] } : undefined;
}

const reservedPortsCheck = {
  id: 'reserved-ports',
  label: '开发端口未被 Windows 保留',
  appliesTo: ['server', 'web', 'admin'],
  run({ apps, run }) {
    const ports = apps.flatMap((app) => developmentPorts[app] ?? []);
    const excluded = run('netsh', ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp']);
    if (excluded.status !== 0) return ok('无法读取保留端口段，跳过');
    const ranges = parseExcludedPortRanges(excluded.stdout);
    const hits = ranges.filter((range) => ports.some((p) => p >= range.start && p <= range.end));
    if (!hits.length) return ok();
    const blocked = ports.filter((p) => hits.some((range) => p >= range.start && p <= range.end));
    const dynamic = parseDynamicPortRange(
      run('netsh', ['int', 'ipv4', 'show', 'dynamicport', 'tcp']).stdout,
    );
    return fail(
      `端口 ${blocked.join(', ')} 落在 Windows 保留端口段（${hits.map((r) => `${r.start}-${r.end}`).join(', ')}）内，服务无法监听。` +
        (dynamic
          ? `本机 TCP 动态端口范围从 ${dynamic.start} 开始（Windows 默认 49152），WSL2 / Docker / Hyper-V 的 WinNAT 会在其中预留端口段。`
          : ''),
      [
        '在管理员 PowerShell 中恢复默认动态端口范围并重启 WinNAT（Docker/WSL 网络会断开几秒）：',
        '  netsh int ipv4 set dynamic tcp start=49152 num=16384',
        '  netsh int ipv6 set dynamic tcp start=49152 num=16384',
        '  net stop winnat; net start winnat',
      ].join('\n'),
    );
  },
};

const visualStudioCheck = {
  id: 'visual-studio',
  label: 'Visual Studio C++ 工具（x64 + ARM64）与 CMake',
  appliesTo: ['desktop'],
  run({ environment, execute }) {
    try {
      // The same probe the desktop native build uses, so the two never disagree.
      windowsCodecToolchain({ environment, ...(execute ? { execute } : {}) });
      return ok();
    } catch {
      return warn(
        '未找到带 x64 / ARM64 C++ 编译工具与 CMake 组件的 Visual Studio，桌面端原生编码库会编译失败。',
        '用 Visual Studio Installer 安装「使用 C++ 的桌面开发」，并勾选 ARM64 生成工具与「用于 Windows 的 C++ CMake 工具」。',
      );
    }
  },
};

const dotnetCheck = {
  id: 'dotnet',
  label: '.NET SDK 8 或更高版本',
  appliesTo: ['desktop'],
  run({ environment, run }) {
    const sdks = run(environment.DOTNET_EXE || 'dotnet', ['--list-sdks']);
    const majors = [...sdks.stdout.matchAll(/^(\d+)\./gmu)].map((match) => Number(match[1]));
    if (sdks.status === 0 && majors.some((major) => major >= 8)) return ok();
    return warn(
      '未找到 .NET 8+ SDK，Windows 原生 helper 会编译失败。',
      '安装 .NET 8 SDK（例如 winget install Microsoft.DotNet.SDK.8），或用 DOTNET_EXE 指定 dotnet.exe。',
    );
  },
};

export const checks = [reservedPortsCheck, visualStudioCheck, dotnetCheck];
