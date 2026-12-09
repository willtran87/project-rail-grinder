/**
 * TitleMenu - The extras on the title screen.
 *
 *   top-right:   FULLSCREEN · SETTINGS · CREDITS
 *   bottom-left: the version number and a "What's new" note
 *
 * The title screen itself (art, logo, CONTINUE) is in index.html; main.ts
 * starts the game when the title is clicked. These buttons stop their clicks
 * from reaching the title, so pressing them doesn't start the game.
 *
 * The game (and its own settings menu) doesn't exist yet on the title, so
 * the title opens a SettingsMenu of its own. Settings are saved, so the game
 * picks them up when it starts.
 */

import { SettingsMenu } from './SettingsMenu';
import { loadQuality, cycleQuality, type QualityLevel } from '../core/quality';
import { isColorblindMode, toggleColorblindMode } from './palette';
import { makeFullscreenButton } from './Fullscreen';
import { openCredits } from './Credits';
import { APP_VERSION, WHATS_NEW } from '../version';

const BUTTON = `background: rgba(255,255,255,0.07); color: #ddd; border: 1px solid rgba(255,255,255,0.18); border-radius: 4px;
  padding: 7px 12px; font: 500 11px var(--ui-font, 'Inter', sans-serif); letter-spacing: 1px; cursor: pointer;`;

/** The title's own settings menu, made the first time it's opened */
let settings: SettingsMenu | null = null;
function openSettings(): void {
  if (!settings) {
    let quality: QualityLevel = loadQuality();
    settings = new SettingsMenu({
      getQuality: () => quality,
      cycleQuality: () => { quality = cycleQuality(quality); },
      getColorblind: () => isColorblindMode(),
      toggleColorblind: () => { toggleColorblindMode(); },
    });
  }
  settings.open('settings');
}

/** Is the title's settings menu or credits roll open? (then a click shouldn't start the game) */
export function titlePanelOpen(): boolean {
  return !!settings?.isOpen || !!document.getElementById('credits');
}

/** Show or hide the "What's new" panel */
function toggleWhatsNew(panel: HTMLElement): void {
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

/**
 * Add the corner buttons, version and "What's new" to the title screen.
 * @param title - the #title-screen element
 */
export function addTitleMenu(title: HTMLElement): void {
  // Clicks on these must not start the game (the title listens for clicks)
  const stop = (el: HTMLElement) => { el.addEventListener('click', (e) => e.stopPropagation()); return el; };

  const corner = stop(document.createElement('div'));
  corner.id = 'title-corner';
  corner.style.cssText = 'position: absolute; top: 14px; right: 14px; z-index: 2; display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;';
  const fs = makeFullscreenButton(BUTTON);
  if (fs) corner.appendChild(fs);
  const add = (label: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = BUTTON;
    b.addEventListener('click', onClick);
    corner.appendChild(b);
    return b;
  };
  add('⚙ SETTINGS', openSettings).id = 'title-settings';
  add('CREDITS', () => { void openCredits(); }).id = 'title-credits';
  title.appendChild(corner);

  // Bottom-left: version + What's new
  const news = WHATS_NEW[0];
  const foot = stop(document.createElement('div'));
  foot.id = 'title-foot';
  foot.style.cssText = `position: absolute; left: 14px; bottom: 12px; z-index: 2; max-width: min(420px, calc(100vw - 28px));
    font: 11px var(--ui-font, 'Inter', sans-serif); color: #777; text-align: left;`;
  foot.innerHTML = `
    <div data-news-panel style="display: none; margin-bottom: 8px; padding: 12px 14px; background: rgba(8,10,18,0.92);
      border: 1px solid rgba(255,170,0,0.3); border-radius: 6px; color: #ccc; line-height: 1.5; cursor: default;">
      <div style="font-size: 10px; letter-spacing: 3px; color: #ffaa00; margin-bottom: 6px;">WHAT'S NEW IN ${news.version}</div>
      ${news.lines.map((l) => `<div style="margin-bottom: 4px;">• ${l}</div>`).join('')}
    </div>
    <span style="letter-spacing: 1px;">v${APP_VERSION}</span>
    <button data-news type="button" style="${BUTTON} padding: 4px 10px; margin-left: 8px; color: #ffcc77; border-color: rgba(255,170,0,0.4);">WHAT'S NEW</button>`;
  const panel = foot.querySelector<HTMLElement>('[data-news-panel]')!;
  foot.querySelector('[data-news]')!.addEventListener('click', () => toggleWhatsNew(panel));
  title.appendChild(foot);
}
