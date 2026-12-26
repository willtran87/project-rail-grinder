/**
 * version.ts - The game's version number and a short "what's new" note.
 *
 * The version comes from package.json: vite.config.ts copies it into the
 * build as __APP_VERSION__ (a "define"), so bumping package.json's "version"
 * is all it takes. Shown on the title screen and in the credits.
 */

declare const __APP_VERSION__: string | undefined;

/** e.g. "0.4.0" ("dev" if the define is missing, e.g. a tool that skips vite.config) */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

/** The "What's new" note on the title screen: newest version first, a few lines each */
export const WHATS_NEW: Array<{ version: string; lines: string[] }> = [
  {
    version: '0.4.0',
    lines: [
      'An opening film the first time you start the game. Watch it again with OPENING on the title screen.',
      'An ending: reach Chief Engineer to unlock the Grand Contract, three shifts from Kansas to the Pacific.',
      'Quick Shift: a 3–4 minute job with light damage and no surprises (More Work tab).',
      'Every contract has three optional goals worth a small bonus.',
      'A tidier job menu: Money, Stars and your Career page. Extra systems open up after 5 contracts.',
      'Smooth fades between screens, a loading bar, and the game pauses when you switch tabs.',
      'Fictional railroads, a fullscreen button, menu sounds, and saves that survive updates.',
    ],
  },
];
