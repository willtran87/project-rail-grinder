import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

// The game's version, read from package.json (bump it there). It's baked into
// the build as __APP_VERSION__ and read by src/version.ts.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  base: '/project-rail-grinder/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    rollupOptions: {
      output: {
        // Put Three.js in its own file. It rarely changes, so browsers can keep
        // it cached while our (much smaller) game code updates.
        manualChunks: {
          three: ['three'],
        },
      },
    },
    // Three.js alone is ~650 KB minified (~160 KB gzipped), which trips Vite's
    // default 500 KB warning even though it's expected for a 3D game.
    chunkSizeWarningLimit: 800,
  },
});
