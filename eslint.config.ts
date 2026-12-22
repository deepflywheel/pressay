import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * The unique eslint configuration for Pressay.
 *
 * Do not enable type-aware rules: Full type information will reduce the time for lint from seconds to minutes.
 * And the type issue was already caught by `tsc --noEmit` in the verify step, so there's no point in repeating it.
 *
 * The most valuable part is the following `no-restricted-imports`:
 * The hierarchical boundaries of the desktop version become hard constraints, rather than relying on self-awareness during code review.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-*/**',
      '**/build/**',
      '**/.astro/**',
      '**/node_modules/**',
      'apps/mobile/harmony/**/oh_modules/**',
      'apps/mobile/harmony/entry/src/main/resources/rawfile/{bundle,keyboard}.harmony.js',
      '**/native/mac-helper/build/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Main process: No React or rendering layer elements should appear.
  {
    files: ['apps/desktop/src/main/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', 'react-dom/*'], message: '主进程不得依赖 React。' },
            { group: ['**/renderer/**'], message: '主进程不得依赖渲染层代码。' },
          ],
        },
      ],
    },
  },

  // Rendering Layer: Do not directly interact with the Node and Electron main process API. All capabilities must go through the preload bridge.
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['electron', 'node:*', 'fs', 'path', 'child_process'],
              message: '渲染层只能通过 preload 桥访问系统能力。',
            },
            { group: ['**/main/**'], message: '渲染层不得直接依赖主进程代码。' },
          ],
        },
      ],
    },
  },

  // Environment-independent layer: Neither the browser nor Node is assumed.
  {
    files: ['apps/desktop/src/shared/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'shared 层必须环境中立。' },
        { name: 'document', message: 'shared 层必须环境中立。' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['electron', 'react', 'react-dom', 'node:*'],
              message: 'shared 层必须环境中立。',
            },
          ],
        },
      ],
    },
  },

  // The server prompt message module is uniformly imported from the entry.
  {
    files: ['apps/server/**/*.{ts,mts}'],
    ignores: ['apps/server/src/prompts/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(?:^|/)prompts/(?!index[.]js$)',
              message: '请通过 prompts/index.js 导入提示词模块。',
            },
          ],
        },
      ],
    },
  },

  // Diagnostic channel must be closed: The runtime code must not bypass it
  // The canonical Devlog/ProdLog and the recorded development timeline are separate from the console.
  // Otherwise, the production build will contain outputs that have not been filtered below the safety threshold, and no one is aware of their existence.
  {
    files: ['apps/*/src/**/*.{ts,tsx}'],
    rules: { 'no-console': 'error' },
  },

  // The landing points of each end development phase must be implemented using console, and only they can be used.
  {
    files: ['apps/admin/src/devlog.ts', 'apps/mobile/src/services/devlog.ts'],
    rules: { 'no-console': 'off' },
  },

  // The build script and probe run in Node.js, allowing console output.
  {
    files: ['**/scripts/**/*.{mjs,mts}', '**/*.config.{ts,mjs}'],
    rules: { 'no-console': 'off', '@typescript-eslint/no-explicit-any': 'off' },
  },

  prettier,
);
