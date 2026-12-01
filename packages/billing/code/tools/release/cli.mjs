import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  repositoryRoot,
  libraries,
  releaseDirectory,
  historicalReleasePaths,
  run,
} from './model.mjs';
import { publish } from './package.mjs';
try {
  const [command, ...args] = process.argv.slice(2);
  if (args.length) throw new Error('本入口只操作所属共享包');
  const [library] = libraries();
  if (command === 'version') {
    const { inc } = createRequire(new URL('../../package.json', import.meta.url))('semver');
    const version = inc(library.version, 'minor');
    if (!version) throw new Error('当前版本无效');
    const destination = releaseDirectory(repositoryRoot, library.slug, version);
    if (
      fs.existsSync(destination) ||
      run('git', [
        'log',
        '--format=%H',
        'HEAD',
        '--',
        ...historicalReleasePaths(repositoryRoot, library.slug, version),
      ])
    )
      throw new Error('版本已使用');
    library.manifest.version = version;
    fs.writeFileSync(
      path.join(library.directory, 'package.json'),
      `${JSON.stringify(library.manifest, null, 2)}\n`,
    );
    console.log(`${library.name} → ${version}；提交后运行 release`);
  } else if (command === 'publish') publish({ root: repositoryRoot, library, all: [library] });
  else throw new Error('命令：publish / version');
} catch (error) {
  console.error(`[package-release] ${error.message}`);
  process.exitCode = 1;
}
