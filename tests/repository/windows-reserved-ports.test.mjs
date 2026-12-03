import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertDevelopmentPortsAvailable,
  parseDynamicPortRange,
  parseExcludedPortRanges,
  reservedPorts,
} from '../../scripts/development/windows-reserved-ports.mjs';

const excluded = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
      9984       10083
     50000       50059     *

* - Administered port exclusions.
`;
const dynamic = `
Protocol tcp Dynamic Port Range
---------------------------------
Start Port      : 9000
Number of Ports : 10000
`;

test('解析 netsh 的保留端口段与动态端口范围（含本地化冒号）', () => {
  assert.deepEqual(parseExcludedPortRanges(excluded), [
    { start: 5357, end: 5357 },
    { start: 9984, end: 10083 },
    { start: 50000, end: 50059 },
  ]);
  assert.deepEqual(parseDynamicPortRange(dynamic), { start: 9000, count: 10000 });
  assert.deepEqual(parseDynamicPortRange('起始端口　　：9000\n端口数　　：10000'), {
    start: 9000,
    count: 10000,
  });
  assert.deepEqual(
    reservedPorts([10040, 10041, 20000], parseExcludedPortRanges(excluded)),
    [10040, 10041],
  );
});

test('开发端口落在保留段时给出原因与修复命令，否则放行', () => {
  const run = (args) => (args.includes('dynamicport') ? dynamic : excluded);
  assert.throws(
    () => assertDevelopmentPortsAvailable('dev:server', { platform: 'win32', run }),
    (error) =>
      error.message.includes('10040') &&
      error.message.includes('9984-10083') &&
      error.message.includes('从 9000 开始') &&
      error.message.includes('netsh int ipv4 set dynamic tcp start=49152 num=16384'),
  );
  const clear = () => 'Start Port    End Port\n     50000       50059     *\n';
  assert.doesNotThrow(() =>
    assertDevelopmentPortsAvailable('dev', { platform: 'win32', run: clear }),
  );
  assert.doesNotThrow(() =>
    assertDevelopmentPortsAvailable('dev:server', { platform: 'linux', run }),
  );
  assert.doesNotThrow(() =>
    assertDevelopmentPortsAvailable('dev:desktop', { platform: 'win32', run }),
  );
  assert.doesNotThrow(() =>
    assertDevelopmentPortsAvailable('dev:server', { platform: 'win32', run: () => undefined }),
  );
});
