/**
 * icons - One icon style for the whole interface (IMPROVEMENTS.md #23):
 * simple line icons, 24×24, drawn with the text colour (currentColor), 1.8 px
 * strokes and round ends. They replace the mix of emoji the messages used.
 *
 *   icon('trophy')        → an <svg> string
 *   iconForEmoji('🏆')    → the matching line icon (old callers still pass emoji)
 */

const PATHS: Record<string, string> = {
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M9 17h6"/>',
  clipboard: '<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V3h6v2M9 11h6M9 15h4"/>',
  train: '<rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M9 20l-2 2M15 20l2 2M9 13h.01M15 13h.01"/>',
  handshake: '<path d="M3 11l4-4 4 2 3-2 4 1 3 3M7 7v6l5 5 2-2M11 12l3 3M14 10l3 3"/>',
  paint: '<path d="M5 15l9-9 4 4-9 9H5z"/><path d="M13 7l4 4"/>',
  camera: '<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13.5" r="3.5"/><path d="M9 7l1.5-3h3L15 7"/>',
  gem: '<path d="M6 4h12l3 5-9 11L3 9z"/><path d="M3 9h18M12 20 9 9l3-5 3 5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  fire: '<path d="M12 21c-4 0-6-3-6-6 0-4 4-6 4-11 3 2 7 6 7 11 0 3-2 6-5 6z"/><path d="M12 21c-1.5 0-2.5-1-2.5-2.5S12 15 12 15s2.5 2 2.5 3.5S13.5 21 12 21z"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5"/><path d="M14.5 6.5L17 4l3 3-2.5 2.5"/>',
  warning: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
  water: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5 7.5 7.5 0 1 0 19 14.5z"/>',
  station: '<path d="M3 10l9-6 9 6M5 10v9h14v-9M9 19v-5h6v5"/>',
  alarm: '<path d="M6 17V11a6 6 0 0 1 12 0v6M4 17h16M12 4V2M10 20h4"/>',
  retry: '<path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4"/>',
  sparkle: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3"/>',
  crew: '<circle cx="12" cy="7" r="3"/><path d="M5 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M8 6h8"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  flag: '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>',
};

/** Old emoji → line icon name */
const EMOJI: Record<string, string> = {
  '🏆': 'trophy', '📋': 'clipboard', '🚂': 'train', '🚆': 'train', '🤝': 'handshake', '🎨': 'paint', '📸': 'camera',
  '🏺': 'gem', '✔': 'check', '★': 'star', '◎': 'target', '▲': 'up', '🔥': 'fire', '🔧': 'wrench', '🔩': 'wrench',
  '⚠': 'warning', '💧': 'water', '🌙': 'moon', '🚉': 'station', '🚨': 'alarm', '↺': 'retry', '✨': 'sparkle',
  '👷': 'crew', '⚙': 'gear',
};

/** A line icon as inline SVG (sized by the surrounding font: 1.2em) */
export function icon(name: string): string {
  const body = PATHS[name] ?? PATHS.info;
  return `<svg class="ui-icon" viewBox="0 0 24 24" width="1.2em" height="1.2em" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/** The line icon for an emoji the old code passes (falls back to 'info') */
export function iconForEmoji(emoji: string): string {
  return icon(EMOJI[emoji.replace(/️/g, '').trim()] ?? 'info');
}

/**
 * Split a message that starts with an emoji ("🔥 FIRE — hold X") into the
 * line icon and the rest of the text.
 */
export function leadingIcon(text: string): { icon: string; text: string } {
  for (const e of Object.keys(EMOJI)) {
    if (text.startsWith(e)) return { icon: icon(EMOJI[e]), text: text.slice(e.length).replace(/^️?\s*/, '') };
  }
  return { icon: '', text };
}
