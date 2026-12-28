/**
 * SettingsMenu - One place for every option, plus the controls and a short
 * "how grinding works" guide. Opened from the pause menu, the job menu, or H.
 *
 *   SETTINGS     sound levels, graphics, accessibility, controls options
 *   CONTROLS     rebinding, keyboard and gamepad reference (debug keys last)
 *   GLOSSARY     the railroad words (shared list: ui/glossary.ts)
 *   HOW TO GRIND reading the profile, and the five kinds of damage
 *
 * Plain settings live in core/settings.ts. Graphics quality and the
 * colour-blind palette have their own storage, so Game passes in hooks for those.
 */

import { exportSave, importSave, escapeHtml } from '../core/storage';
import { REBINDABLE, KEYMAP_PRESETS, keyLabel, boundKey } from '../core/keymap';
import { getSettings, updateSettings, type Settings } from '../core/settings';
import { DEFECT_KINDS } from '../game/defects';
import { GLOSSARY } from './glossary';

export interface SettingsHooks {
  getQuality(): string;
  cycleQuality(): void;
  getColorblind(): boolean;
  toggleColorblind(): void;
}

type Tab = 'settings' | 'controls' | 'guide' | 'glossary';

const BUTTON = `background-color: rgba(255,255,255,0.08); color: #e6e8f0; border: 1px solid rgba(255,255,255,0.16);
  border-radius: 8px; padding: 7px 12px; font: 600 12px var(--ui-font); cursor: pointer;`;

export class SettingsMenu {
  private overlay: HTMLElement;
  private body: HTMLElement;
  private tab: Tab = 'settings';
  private onClose: (() => void) | null = null;

  constructor(private hooks: SettingsHooks) {
    this.overlay = document.createElement('div');
    this.overlay.id = 'settings-menu';
    this.overlay.style.cssText = `
      position: fixed; inset: 0; z-index: 60; display: none; justify-content: center; align-items: center;
      background: rgba(10,12,28,0.84); font-family: var(--ui-font, sans-serif); color: #e8e8e8;`;
    this.overlay.innerHTML = `
      <div style="width: min(560px, 92vw); max-height: 86vh; overflow: auto; background: #1a2040;
        border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 18px 22px;">
        <div style="display:flex; gap:8px; margin-bottom: 14px; align-items:center;">
          <button data-tab="settings" style="${BUTTON}">SETTINGS</button>
          <button data-tab="controls" style="${BUTTON}">CONTROLS</button>
          <button data-tab="guide" style="${BUTTON}">HOW TO GRIND</button>
          <button data-tab="glossary" style="${BUTTON}">GLOSSARY</button>
          <div style="flex:1"></div>
          <button data-close style="${BUTTON}">CLOSE (ESC)</button>
        </div>
        <div data-body></div>
      </div>`;
    document.body.appendChild(this.overlay);
    this.body = this.overlay.querySelector('[data-body]')!;
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => { this.tab = b.dataset.tab as Tab; this.render(); }));
    this.overlay.querySelector('[data-close]')!.addEventListener('click', () => this.close());
    window.addEventListener('keydown', (e) => {
      if (this.isOpen && e.key === 'Escape') { e.stopImmediatePropagation(); this.close(); }
    }, true);
  }

  get isOpen(): boolean { return this.overlay.style.display !== 'none'; }

  open(tab: Tab = 'settings', onClose?: () => void): void {
    this.tab = tab;
    this.onClose = onClose ?? null;
    this.render();
    this.overlay.style.display = 'flex';
  }

  close(): void {
    this.overlay.style.display = 'none';
    const cb = this.onClose;
    this.onClose = null;
    cb?.();
  }

  private render(): void {
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      b.style.background = b.dataset.tab === this.tab ? '#ffb21e' : 'rgba(255,255,255,0.08)';
      b.style.color = b.dataset.tab === this.tab ? '#000' : 'var(--ui-text, #ddd)';
    });
    if (this.tab === 'settings') this.renderSettings();
    else if (this.tab === 'controls') this.renderControls();
    else if (this.tab === 'glossary') this.renderGlossary();
    else this.renderGuide();
  }

  // ---- SETTINGS ----
  private renderSettings(): void {
    const s = getSettings();
    const section = (title: string) => `<div style="margin: 14px 0 6px; font-size: 11px; font-weight: 700; letter-spacing: 2px; color: #a8b0cc;">${title}</div>`;
    const row = (label: string, control: string, hint = '') => `
      <div style="display:flex; align-items:center; gap: 12px; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.08);">
        <div style="flex:1; font-size: 13px;">${label}${hint ? `<div style="font-size:12px; color:#9aa2c0;">${hint}</div>` : ''}</div>${control}</div>`;
    const slider = (key: keyof Settings) => `<input type="range" min="0" max="1" step="0.05" value="${escapeHtml(s[key])}" data-slider="${key}" style="width: 160px; accent-color: #ffb21e;">`;
    const toggle = (key: keyof Settings) => `<button data-toggle="${key}" style="${BUTTON} min-width: 64px;">${s[key] ? 'ON' : 'OFF'}</button>`;
    const choice = (key: keyof Settings, options: Array<[string | number, string]>) =>
      `<select data-choice="${key}" style="${BUTTON}">${options.map(([v, l]) =>
        `<option value="${v}" ${String(s[key]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

    this.body.innerHTML = `
      ${section('SOUND')}
      ${row('Master volume', slider('masterVolume'))}
      ${row('Effects', slider('effectsVolume'), 'Grinding, engine, alarms, fanfares')}
      ${row('Ambience', slider('ambienceVolume'), 'Birds, wind, rain, crossing bells')}
      ${row('Music', slider('musicVolume'), 'Builds as your combo grows')}
      ${section('GRAPHICS')}
      ${row('Quality', `<button data-quality style="${BUTTON} min-width: 90px;">${escapeHtml(this.hooks.getQuality().toUpperCase())}</button>`, 'Lower settings help slower computers (key G)')}
      ${section('ACCESSIBILITY')}
      ${row('Colour-blind palette', `<button data-colorblind style="${BUTTON} min-width: 64px;">${this.hooks.getColorblind() ? 'ON' : 'OFF'}</button>`, 'Key C')}
      ${row('Reduced motion', toggle('reducedMotion'), 'Less camera shake, no freeze-frame on success')}
      ${row('Reduced flashing', toggle('reducedFlashing'), 'No red screen flash on over-grind')}
      ${row('Screen shake', toggle('screenShake'), 'Off: the camera never shakes')}
      ${row('Sound captions', toggle('captions'), 'Short captions for alarms, horns, thunder and other important sounds')}
      ${row('Text & panel size', choice('uiScale', [[1, '100%'], [1.25, '125%'], [1.5, '150%'], [1.75, '175%'], [2, '200%']]))}
      ${row('Game speed', choice('gameSpeed', [[1, 'Normal'], [0.85, 'Relaxed (85%)'], [0.7, 'Slow (70%)']]), 'Slows the whole game, deadlines included')}
      ${section('CONTROLS')}
      ${row('Grinding', choice('grindMode', [['hold', 'Hold to grind'], ['toggle', 'Press to toggle']]))}
      ${row('Linked stones', toggle('linkedStones'), 'ON: Q/E and A/D set both rails together; U/O and J/L nudge the right rail on its own. OFF: each rail has its own keys')}
      ${row('Simple profile display', toggle('simpleProfile'), 'Big "aim here" marker, fewer lines (key V)')}
      ${row('Control hints', toggle('hints'), 'Short tips for the controls that matter right now')}
      ${row('Controller vibration', toggle('rumble'))}
      ${section('SAVE')}
      ${row('Back up your progress', `<button data-export style="${BUTTON}">EXPORT</button> <button data-import style="${BUTTON}">IMPORT</button>`,
        'Progress lives in this browser: export a file to keep it safe or move it to another computer')}
      <div id="save-msg" style="font-size: 11px; color: #8ad0ff; min-height: 14px; margin-top: 4px;"></div>`;

    this.body.querySelectorAll<HTMLInputElement>('[data-slider]').forEach((el) =>
      el.addEventListener('input', () => updateSettings({ [el.dataset.slider!]: Number(el.value) } as Partial<Settings>)));
    this.body.querySelectorAll<HTMLButtonElement>('[data-toggle]').forEach((el) =>
      el.addEventListener('click', () => {
        const key = el.dataset.toggle as keyof Settings;
        updateSettings({ [key]: !getSettings()[key] } as Partial<Settings>);
        this.render();
      }));
    this.body.querySelectorAll<HTMLSelectElement>('[data-choice]').forEach((el) =>
      el.addEventListener('change', () => {
        const key = el.dataset.choice as keyof Settings;
        const v = isNaN(Number(el.value)) ? el.value : Number(el.value);
        updateSettings({ [key]: v } as Partial<Settings>);
      }));
    this.body.querySelector('[data-quality]')!.addEventListener('click', () => { this.hooks.cycleQuality(); this.render(); });
    this.body.querySelector('[data-colorblind]')!.addEventListener('click', () => { this.hooks.toggleColorblind(); this.render(); });
    const msg = this.body.querySelector('#save-msg') as HTMLElement;
    this.body.querySelector('[data-export]')!.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([exportSave()], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `staying-on-track-save-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      msg.textContent = 'Save exported.';
    });
    this.body.querySelector('[data-import]')!.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file) return;
        if (!confirm('Replace your current progress with this backup?')) return;
        const res = importSave(await file.text());
        if (typeof res === 'string') { msg.textContent = res; return; }
        msg.textContent = `Restored ${res} saved items — reloading…`;
        setTimeout(() => location.reload(), 800);
      });
      input.click();
    });
  }

  // ---- CONTROLS ----
  private renderControls(): void {
    const km = getSettings().keymap;
    // The key the player has bound right now (rebinding changes this list too)
    const k = (action: string) => escapeHtml(keyLabel(boundKey(km, action)));
    const rows: Array<[string, string, string]> = [
      ['Grind (stones down)', k(' '), '(A)'],
      ['Drive forward / back', `${k('w')} / ${k('s')}`, 'RT / LT'],
      ['Fast travel (not grinding)', `hold ${k('shift')}`, '(B)'],
      ['Cruise to the next section', `double-tap ${k('w')} (or hold ${k('w')} at full speed)`, 'd-pad ↑'],
      ['Turn around for another pass (the stones cut both ways)', k('backspace'), 'd-pad ↓'],
      ['Stone angle (linked: both rails)', `${k('q')} / ${k('e')}`, 'left stick ←/→'],
      ['Stone pressure (linked: both rails)', `${k('a')} / ${k('d')}`, 'left stick ↓/↑'],
      ['Right stone angle (linked: nudge it)', `${k('u')} / ${k('o')}`, 'right stick ←/→'],
      ['Right stone pressure (linked: nudge it)', `${k('j')} / ${k('l')}`, 'right stick ↓/↑'],
      ['Camera views (6 = director)', '1 – 6', '(Y) next view'],
      ['Spray water at a fire', `hold ${k('x')}`, '(X)'],
      ['Change worn stones (stopped)', `hold ${k('z')}`, 'hold RB'],
      ['Ask dispatch to hold the train', k('t'), 'LB'],
      ['Grinding speed (while grinding)', `${k('w')} / ${k('s')}`, 'RT / LT (smooth)'],
      ['Pause', 'ESC', 'START'],
      ['Settings & help', 'H', '—'],
      ['Photo mode', 'F', '—'],
      ['Graphics quality', 'G', '—'],
      ['Colour-blind palette', 'C', '—'],
      ['Simple / detailed profile', 'V', '—'],
      ['Mute', 'M', '—'],
      ['Restart job', 'R', '—'],
    ];
    // Developer keys: handy for testing, not part of playing the game
    const debugRows: Array<[string, string]> = [
      ['Time of day / weather', 'N / P'],
      ['FPS counter', '` (backtick)'],
    ];
    this.body.innerHTML = `
      <div style="font-size: 11px; font-weight: 700; letter-spacing: 2px; color: #a8b0cc; margin-bottom: 6px;">REBIND KEYS — click a key, then press the new one (ESC cancels)</div>
      <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 4px 14px; margin-bottom: 8px; font-size: 12px;">
        ${REBINDABLE.map((r) => `<div style="display:flex; justify-content: space-between; align-items: center;">
          <span>${r.label}</span>
          <button data-bind="${r.action === ' ' ? 'space' : escapeHtml(r.action)}" style="min-width: 64px; font-family: var(--ui-mono, monospace); font-size: 11px;
            background: ${km[r.action] ? 'rgba(232,160,32,0.25)' : 'rgba(255,255,255,0.08)'}; color: #ffcc55; border: 1px solid #555;
            border-radius: 3px; padding: 2px 6px; cursor: pointer;">${escapeHtml(keyLabel(boundKey(km, r.action)))}</button></div>`).join('')}
      </div>
      <div style="display:flex; gap: 8px; margin-bottom: 14px;">
        ${Object.entries(KEYMAP_PRESETS).map(([id, p]) => `<button data-preset="${id}" style="font-size: 11px; background: rgba(255,255,255,0.08);
          color: #ddd; border: 1px solid #555; border-radius: 3px; padding: 4px 10px; cursor: pointer;">${p.name}</button>`).join('')}
      </div>
      <table style="width:100%; border-collapse: collapse; font-size: 13px;">
        <tr style="color:#8a8f9c; font-size:10px; letter-spacing:2px;"><td style="padding:4px 0">ACTION</td><td>KEYBOARD</td><td>GAMEPAD</td></tr>
        ${rows.map(([a, k, p]) => `<tr style="border-top: 1px solid rgba(255,255,255,0.05);">
          <td style="padding: 5px 0;">${a}</td>
          <td style="font-family: var(--ui-mono, monospace); color: #ffcc55;">${k}</td>
          <td style="font-family: var(--ui-mono, monospace); color: #8ad0ff;">${p}</td></tr>`).join('')}
      </table>
      <div style="margin: 16px 0 4px; font-size: 11px; font-weight: 700; letter-spacing: 2px; color: #a8b0cc;">DEBUG</div>
      <table style="width:100%; border-collapse: collapse; font-size: 12px; color: #9aa0ab;">
        ${debugRows.map(([a, key]) => `<tr style="border-top: 1px solid rgba(255,255,255,0.05);">
          <td style="padding: 4px 0;">${a}</td>
          <td style="font-family: var(--ui-mono, monospace);">${key}</td></tr>`).join('')}
      </table>`;
    this.body.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      updateSettings({ keymap: { ...KEYMAP_PRESETS[b.dataset.preset!].map } });
      this.renderControls();
    }));
    this.body.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((b) => b.addEventListener('click', () => {
      const action = b.dataset.bind === 'space' ? ' ' : b.dataset.bind!;
      b.textContent = 'press…';
      const grab = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        window.removeEventListener('keydown', grab, true);
        if (e.key !== 'Escape') {
          const key = /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key.toLowerCase();
          const map = { ...getSettings().keymap };
          // Whoever had this key before gets this action's old key (a swap)
          const old = boundKey(map, action);
          for (const r of REBINDABLE) if (r.action !== action && boundKey(map, r.action) === key) map[r.action] = old;
          map[action] = key;
          for (const k of Object.keys(map)) if (map[k] === k) delete map[k];
          updateSettings({ keymap: map });
        }
        this.renderControls();
      };
      window.addEventListener('keydown', grab, true);
    }));
  }

  // ---- HOW TO GRIND ----
  /** What the words mean (also reachable from the pause menu) */
  private renderGlossary(): void {
    // One list for the whole game: the same words get hover tooltips in the HUD (ui/glossary.ts)
    const terms = Object.values(GLOSSARY).map(({ term, text }) => [term, text] as const);
    this.body.innerHTML = `<div style="font-size: 13px; line-height: 1.5; color: #d6d6d6;">
      ${terms.map(([t, d]) => `<div style="padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
        <b style="color:#ffcc55;">${t}</b> — ${d}</div>`).join('')}</div>`;
  }

  private renderGuide(): void {
    const kinds = Object.values(DEFECT_KINDS).map((k) =>
      `<li style="margin: 4px 0;"><b style="color:#ffcc55;">${k.name}</b> — ${k.tip}</li>`).join('');
    this.body.innerHTML = `
      <div style="font-size: 13px; line-height: 1.55; color: #d6d6d6;">
        <p><b>The goal:</b> bring each 20 m section of both rails back to the target shape (the dashed line on the
        two profile displays). A section passes when every stretch of both rails is within tolerance.</p>
        <p><b>Reading the profile:</b> <span style="color:#7dff8a">green</span> is good, <span style="color:#ffcc44">amber</span>
        is close, <span style="color:#ff8844">orange</span> still needs grinding, <span style="color:#ff3366">pink</span> is over-ground
        (you cut too deep — that can't be undone). The pulsing dot marks the worst spot.</p>
        <p><b>Aim and pressure:</b> the stone angle moves where it touches the rail head. More pressure cuts deeper
        through a narrower patch; less pressure is wider and gentler. Hearing a bright <i>tink</i> means you're right on the worst spot.</p>
        <p><b>Heat:</b> pressure heats the stones. Between 60% and 80% (the marked band) they cut 25% faster — but go past
        80% and they glaze over, cut half as well, and your combo is gone.</p>
        <p><b>Scoring:</b> finish a section in one clean pass, very accurately, without overheating, for a
        <span style="color:#ffd84a">PERFECT PASS</span>. Three-star sections in a row build a <b>combo</b> that multiplies
        your bonus pay. Over-grinding or overheating breaks it.</p>
        <p style="margin-bottom:4px;"><b>Kinds of damage</b> (shown above the profile displays):</p>
        <ul style="margin-top:0; padding-left: 18px;">${kinds}</ul>
      </div>`;
  }
}
