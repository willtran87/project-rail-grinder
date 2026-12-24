/**
 * eventTone - How urgent the event pill looks.
 *
 * The pill at the top of the screen shows one job event at a time. It used to
 * be alarm red for everything, even "CHANGING STONES… 40%", so red stopped
 * meaning anything. Now the colour says how much it matters:
 *
 *   alert  red     do something right now, or it costs you
 *   warn   amber   something needs doing soon
 *   info   blue    good to know, or already in hand (progress, reminders)
 *
 * The colours are in index.html (#event-pill.alert / .warn / .info).
 */

export type EventTone = 'alert' | 'warn' | 'info';

/** Words that make an event an alert / a warning (checked in this order) */
const ALERT = ['SLOW DOWN', 'BROKEN RAIL AHEAD', 'SWITCH AHEAD', 'FIRE —', 'FIRE BEHIND'];
const WARN = ['STONES WORN', 'hold Z to repair', 'EMERGENCY', 'Train close'];

export function eventTone(text: string): EventTone {
  if (ALERT.some((w) => text.includes(w))) return 'alert';
  if (WARN.some((w) => text.includes(w))) return 'warn';
  return 'info';
}
