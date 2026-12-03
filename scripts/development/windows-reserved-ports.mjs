import { spawnSync } from 'node:child_process';

// Fixed local development ports: server API, web, admin. Clients and the Google OAuth callback
// are registered against these, so a clash must be fixed on the machine, not by moving ports.
export const developmentPorts = {
  server: 10040,
  web: 10041,
  admin: 10042,
};

const portsByScript = {
  dev: [developmentPorts.server, developmentPorts.web, developmentPorts.admin],
  'dev:stream': [developmentPorts.server, developmentPorts.web, developmentPorts.admin],
  'dev:server': [developmentPorts.server],
  'dev:web': [developmentPorts.web],
  'dev:admin': [developmentPorts.admin],
};

/** Parse the ranges printed by `netsh int ipv4 show excludedportrange protocol=tcp`. */
export function parseExcludedPortRanges(text) {
  const ranges = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/u.exec(line);
    if (match) ranges.push({ start: Number(match[1]), end: Number(match[2]) });
  }
  return ranges;
}

/** Parse `Start Port` / `Number of Ports` from `netsh int ipv4 show dynamicport tcp`. */
export function parseDynamicPortRange(text) {
  // Localized Windows prints the labels in its own language (and may use a full-width colon).
  const numbers = [...text.matchAll(/[:：]\s*(\d+)/gu)].map((match) => Number(match[1]));
  return numbers.length >= 2 ? { start: numbers[0], count: numbers[1] } : undefined;
}

export function reservedPorts(ports, ranges) {
  return ports.filter((port) => ranges.some((range) => port >= range.start && port <= range.end));
}

export function reservedPortsMessage(blocked, ranges, dynamic) {
  const holders = ranges
    .filter((range) => blocked.some((port) => port >= range.start && port <= range.end))
    .map((range) => `${range.start}-${range.end}`)
    .join(', ');
  const dynamicNote = dynamic
    ? `本机 TCP 动态端口范围从 ${dynamic.start} 开始（共 ${dynamic.count} 个，Windows 默认从 49152 开始），` +
      'WSL2 / Docker / Hyper-V 的 WinNAT 会在该范围内预留端口段。'
    : 'WSL2 / Docker / Hyper-V 的 WinNAT 在本机预留了这些端口。';
  return [
    `本地开发端口 ${blocked.join(', ')} 落在 Windows 保留端口段（${holders}）内，服务无法监听。`,
    dynamicNote,
    '请在管理员 PowerShell 中恢复默认动态端口范围并重启 WinNAT（Docker/WSL 网络会断开几秒）：',
    '  netsh int ipv4 set dynamic tcp start=49152 num=16384',
    '  netsh int ipv6 set dynamic tcp start=49152 num=16384',
    '  net stop winnat; net start winnat',
    '确认：netsh int ipv4 show excludedportrange protocol=tcp',
  ].join('\n');
}

function netsh(args) {
  const result = spawnSync('netsh', args, { encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout : undefined;
}

/**
 * Fail fast, with the fix, when a dev script's fixed ports sit in a Windows excluded range.
 * Anything that keeps the check from running (netsh missing, unexpected output) lets dev continue.
 */
export function assertDevelopmentPortsAvailable(
  script,
  { platform = process.platform, run = netsh } = {},
) {
  const ports = portsByScript[script];
  if (platform !== 'win32' || !ports) return;
  const excluded = run(['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp']);
  if (!excluded) return;
  const ranges = parseExcludedPortRanges(excluded);
  const blocked = reservedPorts(ports, ranges);
  if (!blocked.length) return;
  const dynamic = parseDynamicPortRange(run(['int', 'ipv4', 'show', 'dynamicport', 'tcp']) ?? '');
  throw new Error(reservedPortsMessage(blocked, ranges, dynamic));
}
