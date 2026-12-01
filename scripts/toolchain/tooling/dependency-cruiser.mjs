// In the tool workspace, parse according to ESM conditions, and do not load third-party modules before invocation.
export function loadDependencyCruiser() {
  return import('dependency-cruiser');
}
