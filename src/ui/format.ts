/**
 * format - One way to write numbers, units and banner text everywhere.
 *
 * The player sees US railroad units: speed in mph, distance in feet (ft).
 * Rail shape stays in millimetres (mm), as real grinding crews measure it.
 * Money is always "$1,234"; a change in money is "+$35" or "−$300" (a real
 * minus sign, not a hyphen). Big on-screen messages (floating text, banners)
 * are in CAPITALS; tips and explanations are in normal sentence case.
 *
 * Use these helpers instead of writing `$${n}` or `${m * 3.281} ft` by hand,
 * so every screen says things the same way.
 */

/** Metres per second → miles per hour */
export const MPS_TO_MPH = 2.237;
/** Metres → feet */
export const M_TO_FT = 3.281;

/** A speed in m/s, written for the player: "12 mph" */
export function mph(metresPerSecond: number): string {
  return `${Math.round(Math.abs(metresPerSecond) * MPS_TO_MPH)} mph`;
}

/** A distance in metres, written for the player: "130 ft" (or "1,312 ft") */
export function feet(metres: number): string {
  return `${Math.round(metres * M_TO_FT).toLocaleString('en-US')} ft`;
}

/**
 * Money: "$1,234". With `signed`, a change in money: "+$35" / "−$300".
 */
export function money(amount: number, signed = false): string {
  const body = '$' + Math.round(Math.abs(amount)).toLocaleString('en-US');
  if (!signed) return (amount < 0 ? '−' : '') + body;
  return (amount < 0 ? '−' : '+') + body;
}

/** Seconds → "4:12" (minutes:seconds) */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Tidy money written by hand inside a message: "$12345" → "$12,345", and a
 * hyphen before a dollar sign ("-$300") becomes a real minus ("−$300").
 * Messages from all over the game go through this, so they match.
 */
export function tidyMoney(text: string): string {
  return text
    .replace(/-\$/g, '−$')
    .replace(/\$(\d{4,})/g, (_m, digits: string) => '$' + Number(digits).toLocaleString('en-US'));
}

/**
 * Text for a big message (floating text, banner title or line): CAPITALS,
 * tidy money, single spaces around "·", no emoji (icons are drawn
 * separately, in one style). Units keep their usual look: "60 s", "mph", "ft"
 * stay lower case even in a capitalised message.
 */
export function bannerText(text: string): string {
  return tidyMoney(stripEmoji(text))
    .toUpperCase()
    .replace(/(\d) ?S\b/g, '$1 s')
    .replace(/(\d) ?MPH\b/g, '$1 mph')
    .replace(/(\d) ?FT\b/g, '$1 ft')
    .replace(/(\d) ?MM\b/g, '$1 mm')
    .replace(/\s{2,}/g, '  ')
    .trim();
}

/** Remove emoji pictures (and the space after them) from a message */
export function stripEmoji(text: string): string {
  return text.replace(/(?:\p{Extended_Pictographic}|️|‍)+\s*/gu, '').trim();
}
