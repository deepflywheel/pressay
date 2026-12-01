import { cacheNativeBuild } from './native-build-cache.mjs';

if (process.env.DF_NATIVE_BUILD_SOURCE === '1' || process.argv.length > 2)
  throw new Error('内部编译标记和参数只用于专用编译脚本');

// The same native preparation shares the Node process and module loading; the compilation of the main text is still performed by separate tasks.
await cacheNativeBuild('codec');
await cacheNativeBuild('helper');
