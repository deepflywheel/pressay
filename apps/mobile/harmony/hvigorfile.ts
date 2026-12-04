import { appTasks } from '@ohos/hvigor-ohos-plugin';
import { createRNOHProjectPlugin } from '@rnoh/hvigor-plugin';
import * as path from 'path';

// The RNOH plugin spawns node_modules/.bin/react-native (codegen, bundling); DevEco's environment may lack node,
// so let subprocesses reuse the same Node that runs hvigor.
const nodeDirectory = path.dirname(process.execPath);
if (!(process.env.PATH ?? '').split(path.delimiter).includes(nodeDirectory)) {
  process.env.PATH = `${nodeDirectory}${path.delimiter}${process.env.PATH ?? ''}`;
}

export default {
  system: appTasks,
  plugins: [createRNOHProjectPlugin()],
};
