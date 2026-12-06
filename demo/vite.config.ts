import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The guide for agents, from the repo's root, where the package ships it too, served at the site's
// root as llms.txt's convention has it (milestone 6, T7): in the build, and on the dev server.
function llmsTxt(): Plugin {
  const source = here('../llms.txt');
  return {
    name: 'llms-txt',
    configureServer(server) {
      server.middlewares.use('/llms.txt', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(readFileSync(source, 'utf8'));
      });
    },
    generateBundle() {
      this.addWatchFile(source);
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: readFileSync(source, 'utf8') });
    },
  };
}

// Four pages: the demo, the evals at evals/, the cluster at cluster/, and the write-up at
// how-it-works/, which loads none of the demo.
//
// The demo imports the package by name, pointed at this checkout's src/, so the site always runs
// the code beside it, never a published copy. The more specific entry point comes first, since an
// alias matches by prefix. Troupe comes from node_modules, as any user's would.
export default defineConfig({
  root: here('.'),
  // The logo, favicon and touch icon, served as they are at the site's root.
  publicDir: here('../brand'),
  plugins: [react(), llmsTxt()],
  resolve: {
    alias: [
      { find: '@kylewillett/steadfast/testkit', replacement: here('../src/testkit/index.ts') },
      { find: '@kylewillett/steadfast/evals', replacement: here('../src/evals/index.ts') },
      { find: '@kylewillett/steadfast/cluster', replacement: here('../src/cluster/index.ts') },
      { find: '@kylewillett/steadfast', replacement: here('../src/index.ts') },
    ],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        demo: here('index.html'),
        evals: here('evals/index.html'),
        cluster: here('cluster/index.html'),
        howItWorks: here('how-it-works/index.html'),
      },
      // Named chunks, so the build says what each one is: posthog-js on its own, loaded only when
      // the page is idle (demo/src/site/browser-analytics.ts), what every page shares (React and
      // the site bar), Backstage's UI, which carries a React of its own (Troupe's 0045), and what
      // the demo and the evals page share: the package, the run view and the incident, with the
      // demo's stylesheet. The write-up loads none of that. The long case's recording, which the
      // evals page loads only when it's asked for, is a chunk of its own. The evals page's worker is
      // a bundle of its own, with the package and Rehearsal (decision 0019).
      output: {
        codeSplitting: {
          groups: [
            { name: 'posthog', test: /node_modules[\\/]posthog-js[\\/]/ },
            {
              name: 'long-run',
              test: /recordings[\\/]long-investigation\.json/,
              priority: 1,
            },
            {
              name: 'site',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]|demo[\\/]src[\\/]site[\\/]|modulepreload-polyfill/,
            },
            {
              name: 'run-view',
              test: /steadfast[\\/](src|inspector|examples)[\\/]|demo[\\/]src[\\/]styles\.css/,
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
  // The evals page's worker imports the package and Rehearsal, so it's split into chunks as the
  // pages are, and the page's own chunk loads neither (decision 0019).
  worker: { format: 'es' },
  server: {
    // src/ and examples/ are outside the demo's root.
    fs: { allow: [here('..')] },
  },
});
