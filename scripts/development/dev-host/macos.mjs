import { ok, warn } from './checks.mjs';

const xcodeCheck = {
  id: 'xcode',
  label: 'Xcode 命令行工具（swiftc / clang）',
  appliesTo: ['desktop'],
  run({ run }) {
    if (run('xcode-select', ['-p']).status === 0 && run('xcrun', ['--find', 'swiftc']).status === 0)
      return ok();
    return warn(
      '未找到 Xcode 命令行工具，桌面端原生 helper 会编译失败。',
      '安装 Xcode 后执行 xcode-select --install，或 sudo xcode-select -s /Applications/Xcode.app。',
    );
  },
};

const cmakeCheck = {
  id: 'cmake',
  label: 'CMake',
  appliesTo: ['desktop'],
  run({ run }) {
    if (run('cmake', ['--version']).status === 0) return ok();
    return warn('未找到 CMake，桌面端录音编码库会编译失败。', 'brew install cmake');
  },
};

export const checks = [xcodeCheck, cmakeCheck];
