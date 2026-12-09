/**
 * glossary - What the railroad words mean, right where they appear
 * (IMPROVEMENTS.md #37).
 *
 * Hover (or tap) a dotted-underlined word such as RQI, slow order, head
 * checks or hot cut, and a one-line definition pops up next to it.
 *
 *   jargon('RQI')                 → '<span data-term="rqi">RQI</span>'
 *   jargonize('Fix the corrugation') → wraps every known word in a text
 *   installJargonTooltips()       → call once: one listener for the whole page
 *
 * GLOSSARY below is the one list of definitions: the pause-menu glossary
 * (SettingsMenu → GLOSSARY tab) shows it too, so the two never drift apart.
 */

/** Term → one-line definition (same wording as the pause-menu glossary) */
export const GLOSSARY: Record<string, { term: string; text: string }> = {
  rqi: { term: 'RQI', text: 'Rail Quality Index, 0–100: how close the whole route is to the target shape. Your job stars come from it.' },
  profile: { term: 'Profile', text: 'The shape of the rail head, seen end-on. The two displays show it for each rail; the dashed line is the target.' },
  tolerance: { term: 'Tolerance', text: 'How far from the target a point may be and still count as good. A section passes when 80% of every stretch is in tolerance.' },
  overgrind: { term: 'Over-grind', text: 'Cutting below the target. Metal can\'t be put back: it costs stars and breaks your combo.' },
  gaugeSide: { term: 'Gauge side / field side', text: 'The inside edge of the rail (where the wheel flanges run) and the outside edge.' },
  gaugeCorner: { term: 'Gauge corner', text: 'The rounded inside corner of the rail head, where head checks start.' },
  wear: { term: 'General wear', text: 'Several humps across the head. Sweep the stone angle from one to the next.' },
  corrugation: { term: 'Corrugation', text: 'Short ripples along the rail. Grind it with light pressure — heavy pressure makes the stones chatter.' },
  headCheck: { term: 'Head checks', text: 'Fine cracks at the gauge corner. Aim at the corner with high pressure.' },
  gaugeFace: { term: 'Gauge-face wear', text: 'Metal worn off the inside face. Tilt the stone all the way to reach it.' },
  flatCrown: { term: 'Flattened crown', text: 'The top of the rail crushed flat and wide. Light pressure, centred on the crown.' },
  runningBand: { term: 'Running band', text: 'The shiny strip where the wheels ride. Narrow and centred means a good profile.' },
  hotCut: { term: 'Hot cut', text: 'Stones between 60% and 80% heat cut 25% faster. Over 80% they glaze and cut badly.' },
  glaze: { term: 'Glaze', text: 'Stones over 80% heat go glassy and cut badly. Lift them (release SPACE) to cool down.' },
  stoneGrade: { term: 'Stone grade', text: 'Coarse cuts fast but rough, fine is slow but leaves a fine finish. Press I to choose the next set, hold Z (stopped) to fit it.' },
  mirror: { term: 'Mirror finish', text: 'A section finished on fine stones, very accurately: extra pay.' },
  perfect: { term: 'Perfect pass', text: 'A section finished in one pass, 90%+ accurate, no over-grind, no overheating.' },
  combo: { term: 'Combo', text: 'Three-star sections in a row. It multiplies section bonuses, up to ×3.' },
  slowOrder: { term: 'Slow order', text: 'A speed limit (10 mph) on a damaged section, lifted when you fix it.' },
  revenueTrain: { term: 'Revenue train', text: 'The next scheduled train. Clear sections before it arrives, or ask dispatch to hold it (T).' },
  switch: { term: 'Switch / frog', text: 'Where a track branches off. Lift the stones over it or they strike the points and the frog.' },
  quietZone: { term: 'Quiet zone', text: 'Near a town at night: keep the pressure under 60% or there\'s a noise complaint.' },
  hiRail: { term: 'Hi-rail truck', text: 'A road truck that can also run on the rails: the work crews arrive in one.' },
  match: { term: 'Match', text: 'How much of this stretch of rail is within tolerance of the target shape. 80% or more finishes it.' },
};

/** Words in running text that point at a glossary entry (longest first) */
const PATTERNS: [RegExp, string][] = [
  [/\bRQI\b/g, 'rqi'],
  [/\bslow orders?\b/gi, 'slowOrder'],
  [/\bhead checks?\b/gi, 'headCheck'],
  [/\bhead checking\b/gi, 'headCheck'],
  [/\bcorrugation\b/gi, 'corrugation'],
  [/\bglaze[ds]?\b/gi, 'glaze'],
  [/\bhot[- ]cut\b/gi, 'hotCut'],
  [/\bgauge[- ]face( wear)?\b/gi, 'gaugeFace'],
  [/\bgauge corner\b/gi, 'gaugeCorner'],
  [/\bover-?gr(?:i|ou)nd(?:ing|s)?\b/gi, 'overgrind'],
  [/\bflattened crown\b/gi, 'flatCrown'],
  [/\brunning band\b/gi, 'runningBand'],
  [/\brevenue train\b/gi, 'revenueTrain'],
  [/\bperfect pass(?:es)?\b/gi, 'perfect'],
  [/\bmirror finish\b/gi, 'mirror'],
  [/\bquiet zone\b/gi, 'quietZone'],
  [/\btolerance\b/gi, 'tolerance'],
];

/** One word, marked so hovering it shows its definition */
export function jargon(key: keyof typeof GLOSSARY, label?: string): string {
  return `<span data-term="${key}">${label ?? GLOSSARY[key].term}</span>`;
}

/**
 * Mark every glossary word in a piece of HTML. Only text between tags is
 * touched (never inside a tag's attributes), and each word is marked once.
 */
export function jargonize(html: string): string {
  const seen = new Set<string>();
  return html.replace(/(^|>)([^<]+)/g, (_m, open: string, text: string) => {
    let out = text;
    for (const [re, key] of PATTERNS) {
      if (seen.has(key)) continue;
      re.lastIndex = 0;
      let done = false;
      out = out.replace(re, (word) => {
        if (done) return word;
        done = true;
        seen.add(key);
        return `\u0001${key}\u0002${word}\u0003`;
      });
    }
    // (placeholders first, so a later pattern can't match inside a span tag)
    return open + out.replace(/\u0001(\w+)\u0002([^\u0003]*)\u0003/g, '<span data-term="$1">$2</span>');
  });
}

let installed = false;

/**
 * One tooltip for the whole page: hovering, focusing or tapping any element
 * with data-term shows its definition next to it. Call once at start-up.
 */
export function installJargonTooltips(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const tip = document.createElement('div');
  tip.id = 'jargon-tip';
  tip.className = 'ui-panel';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  let shownFor: Element | null = null;
  const show = (el: Element) => {
    const key = (el as HTMLElement).dataset.term ?? '';
    const g = GLOSSARY[key];
    if (!g) return;
    shownFor = el;
    tip.innerHTML = `<b>${g.term}</b> — ${g.text}`;
    tip.style.display = 'block';
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    // Below the word if there's room, else above; kept inside the window
    const top = r.bottom + 8 + h < window.innerHeight ? r.bottom + 8 : r.top - h - 8;
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  };
  const hide = () => { shownFor = null; tip.style.display = 'none'; };
  const termOf = (t: EventTarget | null) => (t instanceof Element ? t.closest('[data-term]') : null);
  document.addEventListener('mouseover', (e) => { const el = termOf(e.target); if (el) show(el); else if (shownFor) hide(); });
  document.addEventListener('focusin', (e) => { const el = termOf(e.target); if (el) show(el); });
  // Touch screens: tap a word to show it, tap anywhere else to close
  document.addEventListener('click', (e) => { const el = termOf(e.target); if (el) { if (el === shownFor) hide(); else show(el); } else if (shownFor) hide(); });
}
