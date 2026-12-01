import assert from 'node:assert/strict';
import test from 'node:test';
import { selectNativeWindowsNode } from '../../scripts/toolchain/scripts/windows-host/node-runtime.mjs';

test('原生 Node 保留原路径，ARM64 执行机不会为打包器选到仿真 Node', () => {
  const executable = 'C:\\Program Files\\nodejs\\node.exe';
  for (const [hostArchitecture, nodeArchitecture] of [
    ['AMD64', 'x64'],
    ['ARM64', 'arm64'],
    [9, 'x64'],
    [12, 'arm64'],
  ]) {
    assert.deepEqual(selectNativeWindowsNode({ hostArchitecture, nodeArchitecture, executable }), {
      executable,
      architecture: nodeArchitecture,
    });
  }
  assert.deepEqual(
    selectNativeWindowsNode({
      hostArchitecture: 'ARM64',
      nodeArchitecture: 'x64',
      executable,
      localAppData: 'C:\\Users\\开发者\\AppData\\Local',
    }),
    {
      executable: 'C:\\Users\\开发者\\AppData\\Local\\Programs\\nodejs-native\\node.exe',
      architecture: 'arm64',
    },
  );
  assert.throws(
    () => selectNativeWindowsNode({ hostArchitecture: 'ARM64', nodeArchitecture: 'x64' }),
    /缺少/u,
  );
  assert.throws(
    () => selectNativeWindowsNode({ hostArchitecture: 'x86', nodeArchitecture: 'ia32' }),
    /不支持/u,
  );
});
