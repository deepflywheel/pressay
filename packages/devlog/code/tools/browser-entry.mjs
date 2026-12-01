// Load the actual ESM import closure in a standalone realm without Node globals or a host linker.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL, fileURLToPath } from 'node:url';

const entry = pathToFileURL(path.resolve(process.argv[2])).href;
const context = vm.createContext({ URL, TextEncoder, TextDecoder, console });
const modules = new Map();
function load(url) {
  if (!url.startsWith('file:')) throw new Error(`浏览器入口引入宿主模块：${url}`);
  if (modules.has(url)) return modules.get(url);
  const module = new vm.SourceTextModule(fs.readFileSync(fileURLToPath(url), 'utf8'), {
    context,
    identifier: url,
    importModuleDynamically() {
      throw new Error('浏览器入口不能动态加载宿主能力');
    },
  });
  modules.set(url, module);
  return module;
}
const root = load(entry);
await root.link((specifier, parent) => load(import.meta.resolve(specifier, parent.identifier)));
await root.evaluate();
console.log(`browser-safe: ${modules.size} modules`);
