import { hapTasks } from '@ohos/hvigor-ohos-plugin';
import { createRNOHModulePlugin } from '@rnoh/hvigor-plugin';
import * as path from 'path';

// Same as the project-root hvigorfile.ts: codegen subprocesses must find node, so reuse the Node running hvigor.
const nodeDirectory = path.dirname(process.execPath);
if (!(process.env.PATH ?? '').split(path.delimiter).includes(nodeDirectory)) {
  process.env.PATH = `${nodeDirectory}${path.delimiter}${process.env.PATH ?? ''}`;
}

export default {
  system: hapTasks,
  plugins: [
    createRNOHModulePlugin({
      codegen: {
        rnohModulePath: './oh_modules/@rnoh/react-native-openharmony',
      },
      // Autolinking would rewrite the oh-package.json5 dependencies back to .har paths (see that file's comments),
      // so it is off; RNOHPackagesFactory.{h,ets} and autolinking.cmake are committed. When adding or removing a
      // native library, run link-harmony manually and then restore the dependency paths.
      autolinking: null,
      // The dev bundle uses Pressay's standard Metro port (DF-A0004: Mobile Metro, last digit 5).
      metro: { port: 10045 },
    }),
  ],
};
