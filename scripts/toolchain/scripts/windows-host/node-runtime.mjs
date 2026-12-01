export function selectNativeWindowsNode({
  hostArchitecture,
  nodeArchitecture,
  executable,
  localAppData,
}) {
  const architecture = { 9: 'x64', 12: 'arm64', AMD64: 'x64', X64: 'x64', ARM64: 'arm64' }[
    String(hostArchitecture).toUpperCase()
  ];
  if (!architecture) throw new Error(`不支持的 Windows 架构：${hostArchitecture}`);
  if (nodeArchitecture === architecture) return { executable, architecture };
  if (architecture !== 'arm64' || !localAppData) throw new Error('Windows 缺少匹配原生架构的 Node');
  return { executable: `${localAppData}\\Programs\\nodejs-native\\node.exe`, architecture };
}
