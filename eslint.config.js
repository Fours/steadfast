import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const RESTRICTED_PROPERTIES = [
  'error',
  { object: 'Date', property: 'now', message: 'Read time from the injected scheduler or clock.' },
  { object: 'Math', property: 'random', message: "Draw chance from the system's random." },
];

export default tseslint.config(
  // src/globals.d.ts is in the build config only (see tsconfig.json), where tsc checks it.
  {
    ignores: [
      'dist/',
      'demo/dist/',
      'coverage/',
      'node_modules/',
      'test-results/',
      'playwright-report/',
      'src/globals.d.ts',
      // Audition's runs: agents' transcripts and solutions, never ours (0030).
      'audition/runs/',
      // Mutation testing's reports and Stryker's sandboxes (0029).
      'mutation/',
      '.stryker-tmp/',
    ],
  },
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
      // A function a reader can follow, as Troupe holds its own src/ to (milestone 6, T5).
      complexity: ['error', 15],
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
    // The demo and the incident it shares with the example run in the browser: no Node built-ins
    // or globals. The demo's Vite config runs in Node, so it's left out.
    files: ['demo/src/**/*.{ts,tsx}', 'examples/incident-triage/incident/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'The demo runs in the browser.' }] },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'The demo runs in the browser.' },
        { name: 'Buffer', message: 'The demo runs in the browser.' },
      ],
    },
  },
  {
    // The demo's domain runs on virtual time and seeded chance, so the same presses at the same
    // virtual times tell the same story (decision 0013). Only the page's frames read real time.
    // The evals page's domain runs on Rehearsal's simulated time, and only its worker reads real
    // time, to pace the seeds (decision 0019).
    files: ['demo/src/domain/**/*.ts', 'demo/src/evals/domain/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: "Draw chance from the system's random." },
        {
          object: 'Date',
          property: 'now',
          message: "Read time from the demo's scheduler.",
        },
        {
          object: 'performance',
          property: 'now',
          message: "Read time from the demo's scheduler.",
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'The demo runs in the browser.' },
        { name: 'Buffer', message: 'The demo runs in the browser.' },
        { name: 'setTimeout', message: "Wait on the demo's scheduler." },
        { name: 'setInterval', message: "Wait on the demo's scheduler." },
        { name: 'requestAnimationFrame', message: 'Only the page moves the clock.' },
      ],
    },
  },
  {
    // The run view's components and the demo page are React, which has rules of its own.
    files: ['inspector/**/*.{ts,tsx}', 'demo/src/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
