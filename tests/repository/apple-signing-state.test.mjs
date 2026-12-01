import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const codeRoot = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = path.resolve(codeRoot, 'artifacts');
const relativeModule = 'scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs';

function fixture(t, name = 'checkout') {
  fs.mkdirSync(artifacts, { recursive: true });
  const root = fs.mkdtempSync(path.join(artifacts, 'signing-state-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const product = path.join(root, name, 'fixture-project');
  const module = path.join(product, relativeModule);
  fs.mkdirSync(path.dirname(module), { recursive: true });
  fs.copyFileSync(path.join(codeRoot, relativeModule), module);
  const inputs = path.join(path.dirname(relativeModule), 'signing-inputs.mjs');
  fs.copyFileSync(path.join(codeRoot, inputs), path.join(product, inputs));
  return { root, product, module };
}

function child(fixture, script, override = undefined) {
  const env = { ...process.env, APPLE_TEAM_ID: 'A1B2C3D4E5' };
  delete env.DF_APPLE_SIGNING_HOME;
  if (override !== undefined) env.DF_APPLE_SIGNING_HOME = override;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fixture.product,
    env,
    encoding: 'utf8',
  });
}

function inspect(fixture, override) {
  return child(
    fixture,
    `const m=await import(${JSON.stringify(pathToFileURL(fixture.module).href)});
    console.log(JSON.stringify({keychain:m.appleSigningKeychainPath,args:m.appleSigningXcodeArguments()}));`,
    override,
  );
}

test('Apple 签名状态随当前 checkout 隔离，空覆盖使用产品默认路径', (t) => {
  const a = fixture(t, 'a'),
    b = fixture(t, 'b');
  for (const signingState of [a, b]) {
    const result = inspect(signingState, '');
    assert.equal(result.status, 0, result.stderr);
    const state = JSON.parse(result.stdout);
    assert.equal(
      state.keychain,
      path.join(signingState.product, 'artifacts/apple-signing/pressay-release.keychain-db'),
    );
    // Xcode 27's xcodebuild rejects the default command line user settings, only providing the internal keychain.
    assert.deepEqual(state.args, [
      `OTHER_CODE_SIGN_FLAGS=--keychain ${JSON.stringify(state.keychain)}`,
    ]);
    assert.ok(
      state.args.every((arg) => !arg.includes('TemporaryStateManager')),
      '不让 Xcode 临时钥匙串管理器接管持久材料',
    );
    assert.equal(
      inspect(signingState, path.join(signingState.product, 'artifacts/custom')).status,
      0,
    );
  }
  assert.notEqual(JSON.parse(inspect(a).stdout).keychain, JSON.parse(inspect(b).stdout).keychain);
  assert.notEqual(inspect(a, path.join(b.product, 'artifacts/signing')).status, 0);
});

test('签名目录、最近祖先、密码和钥匙串链接均不能越出产品，悬空链接也拒绝', (t) => {
  const signingState = fixture(t);
  const outside = path.join(signingState.root, 'outside');
  fs.mkdirSync(outside);
  for (const target of [
    outside,
    signingState.product + '-sibling',
    path.join(signingState.product, '../escape'),
  ]) {
    const result = inspect(signingState, target);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /必须位于当前 Pressay/u);
  }
  const link = path.join(signingState.product, 'linked');
  fs.symlinkSync(outside, link);
  assert.notEqual(inspect(signingState, path.join(link, 'not-created-yet')).status, 0);
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(outside, 'missing'), link);
  assert.notEqual(inspect(signingState, link).status, 0);
  const signing = path.join(signingState.product, 'artifacts/apple-signing');
  fs.mkdirSync(signing, { recursive: true });
  const externalFile = path.join(outside, 'file');
  fs.writeFileSync(externalFile, 'external');
  for (const name of [
    'pressay-release.keychain-password',
    'pressay-release.keychain-db',
    'profiles',
  ]) {
    const target = path.join(signing, name);
    fs.symlinkSync(externalFile, target);
    assert.notEqual(inspect(signingState).status, 0, name);
    fs.unlinkSync(target);
    fs.symlinkSync(path.join(outside, 'missing'), target);
    assert.notEqual(inspect(signingState).status, 0, name + ' dangling');
    fs.unlinkSync(target);
  }
  assert.equal(fs.readFileSync(externalFile, 'utf8'), 'external');
});

const mockSecurity = `
  import fs from 'node:fs';
  import path from 'node:path';
  import cp from 'node:child_process';
  import {syncBuiltinESMExports} from 'node:module';
  let search=['/system/login'], commands=[], probes=[];
  cp.execFileSync=(command,args)=>{
    commands.push([command,...args]);
    if(command==='/usr/bin/codesign') {
      const probe=args.at(-1); probes.push(probe);
      if(!probe.startsWith(path.join(process.cwd(),'artifacts/apple-signing')+path.sep)) throw Error('external probe');
      if(FAIL_PROBE) throw Error('probe failure');
      return '';
    }
    if(command!=='security') throw Error('unexpected executable');
    if(args[0]==='list-keychains') {
      if(args.includes('-s')) {search=args.slice(args.indexOf('-s')+1);return '';}
      return search.map(p=>JSON.stringify(p)).join('\\n');
    }
    if(args[0]==='create-keychain') {
      fs.writeFileSync(args.at(-1),'keychain');
      search.push(args.at(-1),'/concurrent/new');
      if(FAIL_CREATE) throw Error('creation failure');
    }
    if(args[0]==='find-identity') return '1) '+ 'A'.repeat(40)+' "Developer ID Application: Fixture (A1B2C3D4E5)"';
    return '';
  };
  syncBuiltinESMExports();
`;

test(
  '签名准备复用产品密码且不保留全局搜索项，探针成功和失败都清理',
  { skip: process.platform !== 'darwin' },
  (t) => {
    for (const fail of [false, true]) {
      const signingState = fixture(t);
      const result = child(
        signingState,
        `const FAIL_CREATE=false,FAIL_PROBE=${fail};${mockSecurity}
      const m=await import(${JSON.stringify(pathToFileURL(signingState.module).href)});
      const first=m.ensureAppleSigningKeychain(),second=m.ensureAppleSigningKeychain();
      let error;try{m.verifyDeveloperIdSigning();}catch(e){error=e.message;}
      const dir=path.dirname(first.keychainPath);
      console.log(JSON.stringify({same:first.password===second.password,search,probes,error,
        files:fs.readdirSync(dir),mode:fs.statSync(path.join(dir,'pressay-release.keychain-password')).mode & 0o777,
        creates:commands.filter(c=>c[1]==='create-keychain').length}));`,
      );
      assert.equal(result.status, 0, result.stderr);
      const state = JSON.parse(result.stdout);
      assert.equal(state.same, true);
      assert.equal(state.creates, 1);
      assert.deepEqual(state.search, ['/system/login', '/concurrent/new']);
      assert.equal(state.mode, 0o600);
      assert.ok(state.probes.length > 0);
      assert.ok(state.probes.every((p) => !fs.existsSync(p)));
      assert.equal(state.error, fail ? 'probe failure' : undefined);
      assert.ok(state.files.every((name) => !name.startsWith('codesign-probe-')));
    }
  },
);

test('创建钥匙串失败仍撤回自动登记的用户搜索项', { skip: process.platform !== 'darwin' }, (t) => {
  const signingState = fixture(t);
  const result = child(
    signingState,
    `const FAIL_CREATE=true,FAIL_PROBE=false;${mockSecurity}
    const m=await import(${JSON.stringify(pathToFileURL(signingState.module).href)});
    let error;try{m.ensureAppleSigningKeychain();}catch(e){error=e.message;}
    console.log(JSON.stringify({error,search}));`,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    error: 'creation failure',
    search: ['/system/login', '/concurrent/new'],
  });
});

test(
  '当前 Xcode 实际只搜索产品指定的描述文件目录',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const signingState = fixture(t);
    const selected = spawnSync('xcode-select', ['-p'], { encoding: 'utf8' });
    assert.equal(selected.status, 0, selected.stderr);
    const frameworks = path.resolve(selected.stdout.trim(), '../SharedFrameworks');
    const framework = path.join(frameworks, 'DVTFoundation.framework/Versions/A/DVTFoundation');
    assert.ok(fs.existsSync(framework), 'macOS 验收需要当前 Xcode 的 DVTFoundation');
    const source = path.join(signingState.root, 'profile-path.m'),
      executable = path.join(signingState.root, 'profile-path');
    fs.writeFileSync(
      source,
      `
    #import <Foundation/Foundation.h>
    #import <objc/runtime.h>
    #import <dlfcn.h>
    int main(int argc, const char **argv) {
      @autoreleasepool {
        if (!dlopen(argv[1], RTLD_LAZY)) return 1;
        Class cls = NSClassFromString(@"DVTProvisioningProfileSource");
        SEL selector = NSSelectorFromString(@"defaultSearchPathsWithLogAspect:");
        if (![cls respondsToSelector:selector]) return 2;
        IMP implementation = [cls methodForSelector:selector];
        NSArray *paths = ((id (*)(id, SEL, id))implementation)(cls, selector, nil);
        if (paths.count != 1) return 3;
        NSString *actual = [paths[0] valueForKey:@"pathString"];
        printf("%s\\n", actual.UTF8String);
      }
      return 0;
    }
  `,
    );
    const env = { ...process.env, TMPDIR: signingState.root, DYLD_FRAMEWORK_PATH: frameworks };
    const compiled = spawnSync(
      'xcrun',
      ['clang', '-fobjc-arc', '-framework', 'Foundation', source, '-o', executable],
      { env, encoding: 'utf8' },
    );
    assert.equal(compiled.status, 0, compiled.stderr);
    const expected = path.join(
      fs.realpathSync.native(signingState.product),
      'artifacts/apple-signing/profiles',
    );
    fs.mkdirSync(expected, { recursive: true });
    const result = spawnSync(
      executable,
      [framework, '-DVTProvisioningProfileSearchPath', expected],
      { env, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      fs.realpathSync.native(result.stdout.trim()),
      fs.realpathSync.native(expected),
      'Xcode 不得静默回读用户级或其他 worktree 的描述文件',
    );
  },
);
