import { ok, warn } from './checks.mjs';

const cmakeCheck = {
  id: 'cmake',
  label: 'CMake',
  appliesTo: ['desktop'],
  run({ run }) {
    if (run('cmake', ['--version']).status === 0) return ok();
    return warn(
      '未找到 CMake，桌面端录音编码库会编译失败。',
      '用发行版的包管理器安装 cmake 与 C 编译器。',
    );
  },
};

export const checks = [cmakeCheck];
