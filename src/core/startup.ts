/**
 * startup.ts - Work that must happen before any other game code runs.
 *
 * main.ts imports this FIRST. JavaScript runs imported modules in import
 * order, and some modules read the save as soon as they load (settings, for
 * example), so upgrading an old save here guarantees everything else sees
 * the current layout (see migrate.ts).
 */

import { migrateStoredSave } from './storage';

try {
  const { from, to } = migrateStoredSave();
  if (from !== to) console.log(`[STAYING ON TRACK] Save upgraded from version ${from} to ${to}`);
} catch (e) {
  // Never block the game from starting: it will just use what's there
  console.warn('[STAYING ON TRACK] Save migration failed:', e);
}
