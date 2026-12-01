export function workspaceForDirectory(directory) {
  const normalized = directory.replaceAll('\\', '/').replace(/\/$/u, '');
  if (normalized === '.' || /^(?:apps|packages)\/[^/]+$/u.test(normalized)) return '.';
  throw new Error(`Pressay 不得使用其他 workspace：${directory}`);
}
