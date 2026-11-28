import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

const RESTRICTED_PROPERTIES = [
  'error',
  { object: 'Date', property: 'now', message: 'Read time from the injected scheduler or clock.' },
  { object: 'Math', property: 'random', message: "Draw chance from the system's random." },
];

export default tseslint.config(
  // src/globals.d.ts is in the build config only (see tsconfig.json), where tsc checks it.
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'src/globals.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    // The core runs on any JavaScript runtime (decision 0004), and reads time and chance only
    // through what Troupe injects, so a seed replays a run exactly (decision 0005).
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'src/ must not import Node built-ins.' }] },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'src/ must not use Node globals.' },
        { name: 'Buffer', message: 'src/ must not use Node globals.' },
        { name: 'setTimeout', message: 'Schedule work through the actor timers.' },
        { name: 'setImmediate', message: 'Schedule work through the actor timers.' },
      ],
      'no-restricted-properties': RESTRICTED_PROPERTIES,
    },
  },
  {
    // The run view runs in the browser, like the core: no Node built-ins or globals.
    files: ['inspector/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'The run view runs in the browser.' }] },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'The run view runs in the browser.' },
        { name: 'Buffer', message: 'The run view runs in the browser.' },
      ],
    },
  },
  {
    // The store's time is the journal's and progress's, so the same inputs give the same view
    // (decision 0012).
    files: ['inspector/src/store/**/*.ts'],
    rules: {
      'no-restricted-properties': RESTRICTED_PROPERTIES,
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'The run view runs in the browser.' },
        { name: 'Buffer', message: 'The run view runs in the browser.' },
        { name: 'setTimeout', message: 'The store has no clock of its own.' },
        { name: 'setInterval', message: 'The store has no clock of its own.' },
      ],
    },
  },
  {
    files: ['**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
