import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

// The game's version, read from package.json (bump it there). It's baked into
// the build as __APP_VERSION__ and read by src/version.ts.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Which file of the finished game each piece of code goes into:
 *
 *   index  the title screen entry: small, so it shows (and can be clicked) at once
 *   three  Three.js: the biggest, but it only changes when we update it, so
 *          returning players already have it
 *   world  scenery, train, rails, effects, renderer
 *   ui     menus, HUD, reports and the rules they show
 *   game   everything that ties it together: Game, session, audio, input
 *
 * The title starts fetching the rest straight away via dynamic `import()`
 * (see src/main.ts), so they are normally there before anyone clicks.
 */
const TITLE_FILES = /\/src\/(main|version|core\/(startup|migrate|storage|keymap|settings|audioSettings)|game\/(meta|openingSeen)|ui\/(TitleMenu|ScreenFade|titleArt|SettingsModal|WhatsNew|CreditsModal))\.ts$/;

export default defineConfig({
  base: '/project-rail-grinder/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /[\\/]node_modules[\\/]three[\\/]/,
              priority: 30,
            },
            {
              name: 'title',
              test: (id) => TITLE_FILES.test(id.replace(/\\/g, '/')),
              priority: 25,
            },
            {
              name: 'ui',
              test: (id) => {
                const norm = id.replace(/\\/g, '/');
                return /\/src\/(ui|game)\//.test(norm) || norm.endsWith('/rail/ProfileRenderer.ts');
              },
              priority: 20,
            },
            {
              name: 'world',
              test: (id) => {
                const norm = id.replace(/\\/g, '/');
                return (
                  /\/src\/(world|effects|rail)\//.test(norm) ||
                  /\/src\/core\/(Engine|framePacing|bakeStatic|movingParts|inView|slices|shaderWarmUp|weld|dispose|shadowDepth|viewDistance)\.ts$/.test(norm)
                );
              },
              priority: 15,
            },
            {
              name: 'game',
              test: /[\\/]src[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
    // Three.js alone is ~615 KB minified (~152 KB gzipped), which trips Vite's
    // default 500 KB warning even though it's expected for a 3D game. Our own
    // files are all under 300 KB.
    chunkSizeWarningLimit: 650,
  },
});
