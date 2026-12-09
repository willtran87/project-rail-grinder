/**
 * routeAccent - One accent colour per route (IMPROVEMENTS.md #23).
 *
 * When a job starts, HudController sets it on <body> as the CSS variable
 * --route-accent (and data-route="prairie" etc.). Panel edges, key caps, card
 * and toast stripes and headings use it, so each route has its own colour while the
 * status colours (green = good, amber = close, red = bad) never change.
 *
 *   transcon → prairie     wheat gold
 *   marias   → mountain    glacier blue
 *   clearing → city        signal violet
 *   coast    → coast       sea teal
 *   mojave   → desert      sandstone orange
 *   cascade  → forest      fern green-grey
 *   pocahontas → appalachia  rhododendron pink
 */

import type { Region } from '../types/rail';

export const ROUTE_ACCENT: Record<Region, string> = {
  prairie: '#e8b04a',
  mountain: '#7fb3e6',
  city: '#a99af5',
  coast: '#4fd1c5',
  desert: '#ee8a5c',
  forest: '#8fc7a0',
  appalachia: '#e58fb6',
};

/** The default accent outside a job (menus) */
export const DEFAULT_ACCENT = '#e8a020';

/** Put a route's accent on the page (CSS variable --route-accent on <body>) */
export function applyRouteAccent(region: Region | undefined): string {
  const color = region ? ROUTE_ACCENT[region] ?? DEFAULT_ACCENT : DEFAULT_ACCENT;
  document.body.style.setProperty('--route-accent', color);
  if (region) document.body.dataset.route = region; else delete document.body.dataset.route;
  return color;
}
