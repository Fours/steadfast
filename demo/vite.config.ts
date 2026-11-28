import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// The demo imports the package by name, pointed at this checkout's src/, so the site always runs
// the code beside it, never a published copy. The more specific entry point comes first, since an
// alias matches by prefix. Troupe comes from node_modules, as any user's would.
export default defineConfig({
  root: here('.'),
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
    // Backstage's UI carries a React of its own (Troupe's 0045), beside the page's, so the one
    // chunk is past Vite's 500 kB warning: about 190 kB gzipped.
    chunkSizeWarningLimit: 700,
  },
  server: {
    // src/ and examples/ are outside the demo's root.
    fs: { allow: [here('..')] },
  },
});
