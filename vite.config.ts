import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The game's version, read from package.json (bump it there). It's baked into
// the build as __APP_VERSION__ and read by src/version.ts.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** What a chunk-sorting function can ask about a file (part of Rollup's own type) */
type ModuleInfo = { importedIds: readonly string[] } | null;

/**
 * Which file of the finished game each piece of code goes into:
 *
 *   title  the title screen: small, so it shows (and can be clicked) at once
 *   three  Three.js: the biggest, but it only changes when we update it, so
 *          returning players already have it
 *   world  scenery, train, rails, effects, renderer
 *   ui     menus, HUD, reports and the rules they show
 *   game   everything that ties it together: Game, session, audio, input
 *
 * The title starts fetching the other four straight away (see src/main.ts), so
 * they are normally there before anyone clicks. Changing one part of the game
 * means players only download that part again.
 *
 * Imports must only ever point down this list's order (game → ui → world →
 * title): files that need each other in a circle can run in the wrong order.
 * `npm run build` prints a "Circular chunk" warning if that ever happens.
 */
function chunkFor(id: string, getModuleInfo: (id: string) => ModuleInfo): string | undefined {
  if (id.includes('/node_modules/three/')) return 'three';
  // Everything the title itself needs. (Named, not left to Rollup: it moves
  // unnamed files into whichever other chunk also uses them.)
  titleFiles ??= filesNeededBy(MAIN, getModuleInfo);
  if (titleFiles.has(id)) return 'title';
  if (!id.includes('/src/')) return undefined;
  if (/\/src\/(ui|game)\//.test(id) || id.endsWith('/rail/ProfileRenderer.ts')) return 'ui';
  if (/\/src\/(world|effects|rail)\//.test(id)) return 'world';
  if (/\/src\/core\/(Engine|framePacing|bakeStatic|dispose|shadowDepth)\.ts/.test(id)) return 'world';
  return 'game';
}
let titleFiles: Set<string> | null = null;
/** src/main.ts, written the way Vite names files (forward slashes) */
const MAIN = fileURLToPath(new URL('./src/main.ts', import.meta.url)).replace(/\\/g, '/');

/** A file and everything it imports (not what it loads later with `import()`) */
function filesNeededBy(entry: string, getModuleInfo: (id: string) => ModuleInfo): Set<string> {
  const found = new Set<string>();
  const todo = [entry];
  while (todo.length) {
    const id = todo.pop()!;
    if (found.has(id)) continue;
    found.add(id);
    todo.push(...(getModuleInfo(id)?.importedIds ?? []));
  }
  return found;
}

export default defineConfig({
  base: '/project-rail-grinder/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id, { getModuleInfo }) => chunkFor(id, getModuleInfo),
      },
    },
    // Three.js alone is ~560 KB minified (~140 KB gzipped), which trips Vite's
    // default 500 KB warning even though it's expected for a 3D game. Our own
    // files are all under 300 KB.
    chunkSizeWarningLimit: 600,
  },
});
