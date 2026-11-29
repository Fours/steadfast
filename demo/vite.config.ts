import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Two pages: the demo, and the write-up at how-it-works/, which loads none of the demo.
//
// The demo imports the package by name, pointed at this checkout's src/, so the site always runs
// the code beside it, never a published copy. The more specific entry point comes first, since an
// alias matches by prefix. Troupe comes from node_modules, as any user's would.
export default defineConfig({
  root: here('.'),
  // The logo, favicon and touch icon, served as they are at the site's root.
  publicDir: here('../brand'),
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@kylewillett/steadfast/testkit', replacement: here('../src/testkit/index.ts') },
      { find: '@kylewillett/steadfast', replacement: here('../src/index.ts') },
    ],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        demo: here('index.html'),
        howItWorks: here('how-it-works/index.html'),
      },
      // Named chunks, so the build says what each one is: posthog-js on its own, loaded only when
      // the page is idle (demo/src/site/browser-analytics.ts), what both pages share (React and the
      // site bar), and Backstage's UI, which carries a React of its own (Troupe's 0045). The
      // package, the run view and the demo's domain stay in the demo's own chunk, which the
      // write-up never loads.
      output: {
        codeSplitting: {
          groups: [
            { name: 'posthog', test: /node_modules[\\/]posthog-js[\\/]/ },
            {
              name: 'site',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]|demo[\\/]src[\\/]site[\\/]|modulepreload-polyfill/,
            },
            {
              name: 'backstage',
              test: /node_modules[\\/]@kylewillett[\\/]troupe[\\/]dist[\\/]backstage[\\/]ui/,
            },
          ],
        },
      },
    },
  },
  server: {
    // src/ and examples/ are outside the demo's root.
    fs: { allow: [here('..')] },
  },
});
