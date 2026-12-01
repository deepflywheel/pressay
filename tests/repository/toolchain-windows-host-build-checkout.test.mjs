import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertCheckoutReady,
  bundlePlan,
  checkoutStateScript,
  checkoutTargetScript,
  INVOKE_NATIVE_FUNCTION,
  parseCheckoutState,
} from '../../scripts/toolchain/scripts/windows-host/build-checkout.mjs';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** Build repository for the execution machine construction (the verification rules「Execution Machine Construction」). */
test('执行机已有目标提交不搬运；认得执行机 HEAD 搬增量；否则搬整份历史', () => {
  const knows = () => true;
  const unknown = () => false;
  assert.equal(
    bundlePlan({ head: HEAD, remote: { head: OTHER, hasTarget: true }, hostHasCommit: knows }),
    null,
  );
  assert.deepEqual(
    bundlePlan({ head: HEAD, remote: { head: OTHER, hasTarget: false }, hostHasCommit: knows }),
    ['HEAD', `^${OTHER}`],
  );
  assert.deepEqual(
    bundlePlan({ head: HEAD, remote: { head: OTHER, hasTarget: false }, hostHasCommit: unknown }),
    ['HEAD'],
  );
  assert.deepEqual(
    bundlePlan({ head: HEAD, remote: { head: null, hasTarget: false }, hostHasCommit: knows }),
    ['HEAD'],
  );
  assert.throws(
    () =>
      bundlePlan({ head: 'HEAD', remote: { head: null, hasTarget: false }, hostHasCommit: knows }),
    /提交号无效/u,
  );
});

test('构建仓库探测：建空仓库、关闭换行转换，并以标记行返回路径、HEAD 与是否已有目标', () => {
  const script = checkoutStateScript(HEAD);
  assert.match(script, /'init', '--quiet'/u);
  assert.match(script, /'config', 'core\.autocrlf', 'false'/u);
  assert.match(script, new RegExp(`cat-file -e '${HEAD}\\^0'`, 'u'));
  // MSYS git will expand the curly braces in parameters, so git parameters on the executor should not contain {}.
  assert.doesNotMatch(script, /\^\{/u);
  // The build repository is not manually checked out: the path is taken as the local data directory of the current user of the executor.
  assert.match(script, /\$env:LOCALAPPDATA 'df-build\\repo'/u);

  const state = parseCheckoutState(
    `noise\nDF_WINDOWS_BUILD_CHECKOUT_STATE:{"root":"C:\\\\Users\\\\u\\\\AppData\\\\Local\\\\df-build\\\\repo","head":"${OTHER}","hasTarget":false}\n`,
  );
  assert.deepEqual(
    { ...state },
    { root: 'C:\\Users\\u\\AppData\\Local\\df-build\\repo', head: OTHER, hasTarget: false },
  );
  assert.equal(
    parseCheckoutState(
      'DF_WINDOWS_BUILD_CHECKOUT_STATE:{"root":"C:\\\\r","head":"","hasTarget":true}',
    ).head,
    null,
  );
  assert.throws(() => parseCheckoutState('nothing'), /没有返回状态/u);
  assert.throws(
    () =>
      parseCheckoutState(
        'DF_WINDOWS_BUILD_CHECKOUT_STATE:{"root":"relative","head":"","hasTarget":false}',
      ),
    /路径无效/u,
  );
  assert.throws(
    () =>
      parseCheckoutState(
        'DF_WINDOWS_BUILD_CHECKOUT_STATE:{"root":"C:\\\\r","head":"zz","hasTarget":false}',
      ),
    /HEAD 无效/u,
  );
});

test('检出：有 bundle 才 fetch，强制检出目标、清掉旧产物但保留依赖目录，并核对 HEAD、干净与换行设置', () => {
  const withBundle = checkoutTargetScript({
    root: 'C:\\r',
    head: HEAD,
    bundleGuestPath: 'D:\\gate\\s\\head.bundle',
  });
  assert.match(withBundle, /'fetch', '--quiet', 'D:\\gate\\s\\head\.bundle', 'HEAD'/u);
  assert.match(
    withBundle,
    new RegExp(`'checkout', '--quiet', '--detach', '--force', '${HEAD}'`, 'u'),
  );
  assert.match(withBundle, /'clean', '-ffdxq', '-e', 'node_modules'/u);
  assert.match(withBundle, /build_checkout_head_mismatch/u);
  assert.match(withBundle, /build_checkout_dirty/u);
  assert.match(withBundle, /build_checkout_autocrlf/u);

  const withoutBundle = checkoutTargetScript({ root: 'C:\\r', head: HEAD });
  assert.doesNotMatch(withoutBundle, /'fetch'/u);
});

test('原生命令只凭退出码判成败：执行期间切到 Continue，结束后恢复原策略', () => {
  assert.match(INVOKE_NATIVE_FUNCTION, /\$ErrorActionPreference = 'Continue'/u);
  assert.match(INVOKE_NATIVE_FUNCTION, /\$ErrorActionPreference = \$previous/u);
  assert.match(INVOKE_NATIVE_FUNCTION, /if \(\$code -ne 0\) \{ throw/u);
});

test('就绪确认必须来自执行机且与宿主 HEAD 相同', () => {
  assert.doesNotThrow(() =>
    assertCheckoutReady(`x\nDF_WINDOWS_BUILD_CHECKOUT_READY:${HEAD}\n`, HEAD),
  );
  assert.throws(
    () => assertCheckoutReady(`DF_WINDOWS_BUILD_CHECKOUT_READY:${OTHER}`, HEAD),
    /不一致/u,
  );
  assert.throws(() => assertCheckoutReady('', HEAD), /没有确认就绪/u);
});
