/**
 * setPieces.ts - Hand-made moments on each built-in route (IMPROVEMENTS.md #45).
 *
 * Instead of more random events, every route has 2-3 set pieces: a place on
 * the line where something special happens when the grinder gets there,
 * e.g. grinding inside the Stevens Pass tunnel with only the headlight and
 * sparks for light, or a lighthouse beam sweeping over you at dusk.
 *
 * This file is DATA plus one pure helper (tested in setPieces.test.ts).
 * session/SetPieceDirector.ts places them on the track and plays them.
 *
 * HOW TO ADD ONE: add an entry to the route's list below.
 *   anchor  where it is:
 *             'tunnel' / 'bridge' - the route's first tunnel / bridge (if the
 *                                   route has none, the set piece is skipped)
 *             'platform'          - the halt where people stand and watch
 *             a number 0..1       - that far along the whole track (the same
 *                                   numbers world/Landmarks.ts uses: e.g. the
 *                                   coast lighthouse is at 0.62)
 *   radio   the one-line flavour call when you arrive (from, text)
 *   time    optional: the sky moves on to this time of day as you arrive
 *           (only ever forward; it never jumps back to an earlier time)
 *   bonus   extra pay for finishing that section with 3 stars
 */

export type SetPieceAnchor = 'tunnel' | 'bridge' | 'platform' | number;
export type TimeNudge = 'dawn' | 'day' | 'dusk' | 'night';

export interface SetPiece {
  /** Short name, shown in the banner ("STEVENS PASS TUNNEL") */
  title: string;
  anchor: SetPieceAnchor;
  radio: { from: string; text: string };
  time?: TimeNudge;
  /** Extra pay for 3 stars on this section ($) */
  bonus: number;
}

/** Default reward for three stars on a set-piece section */
const BONUS = 150;

/** The set pieces of each built-in route, by job id (see ui/JobSelect.ts JOBS) */
export const SET_PIECES: Record<string, SetPiece[]> = {
  transcon: [
    { title: 'COTTONWOOD RIVER BRIDGE', anchor: 'bridge', time: 'dusk', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'You\'re on the Cottonwood bridge. Golden hour out there, Grinder 42. Make it shine.' } },
    { title: 'EMPORIA ELEVATOR', anchor: 0.38, bonus: BONUS,
      radio: { from: 'ELEVATOR CREW', text: 'Grinder 42, we can see your sparks from the top of the elevator. Quite a show.' } },
  ],
  marias: [
    { title: 'TWO MEDICINE BRIDGE AT SUNSET', anchor: 'bridge', time: 'dusk', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Sun\'s going down behind the Divide. Nicest office on the railroad, that bridge.' } },
    { title: 'MARIAS PASS SUMMIT', anchor: 0.5, bonus: BONUS,
      radio: { from: 'TRAIN 7 · EMPIRE BUILDER', text: 'Passengers are waving at you from the dome car, Grinder 42. Continental Divide, folks.' } },
    { title: 'SNOWSHED TUNNEL', anchor: 'tunnel', bonus: BONUS,
      radio: { from: 'GRINDER 42 · MECHANIC', text: 'Into the dark. Headlight\'s all you\'ve got in there, so watch the profile, not the scenery.' } },
  ],
  clearing: [
    { title: 'THE PLATFORM CROWD', anchor: 'platform', bonus: BONUS,
      radio: { from: 'STATION AGENT', text: 'Grinder 42, half the platform has their phones out. Give them something to film.' } },
    { title: 'CANAL TRUSS', anchor: 'bridge', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Over the canal. The bridge tender says your sparks are reflecting off the water.' } },
    { title: 'SKYLINE AFTER DARK', anchor: 0.55, time: 'night', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'City lights are coming on. Best view in Chicago is from your cab, I always say.' } },
  ],
  coast: [
    { title: 'POINT LIGHTHOUSE AT DUSK', anchor: 0.62, time: 'dusk', bonus: BONUS,
      radio: { from: 'LIGHTHOUSE KEEPER', text: 'Evening, Grinder 42. My beam\'s going to sweep right over you. Don\'t mind it.' } },
    { title: 'SURF TRESTLE', anchor: 'bridge', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Ocean on one side, nothing on the other. Steady hands on the trestle.' } },
    { title: 'GAVIOTA TUNNEL', anchor: 'tunnel', bonus: BONUS,
      radio: { from: 'GRINDER 42 · MECHANIC', text: 'Tunnel coming up. Sound\'s going to bounce, it\'ll feel louder than it is.' } },
  ],
  mojave: [
    { title: 'DRY WASH BRIDGE', anchor: 'bridge', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Over the wash. Hasn\'t seen water since spring. Mind the heat out there.' } },
    { title: 'MESA AT SUNDOWN', anchor: 0.5, time: 'dusk', bonus: BONUS,
      radio: { from: 'TRAIN 3 · SOUTHWEST CHIEF', text: 'Grinder 42, the whole mesa\'s gone red. Our passengers think you planned it.' } },
  ],
  cascade: [
    { title: 'STEVENS PASS TUNNEL', anchor: 'tunnel', time: 'dusk', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Into the Cascade Tunnel. Out there it\'s getting dark; in there it\'s just you, the headlight and the sparks.' } },
    { title: 'SKYKOMISH BRIDGE', anchor: 'bridge', bonus: BONUS,
      radio: { from: 'FIRE LOOKOUT', text: 'Lookout here. I can see you on the Skykomish bridge. Sparks are fine, it\'s too wet to burn.' } },
  ],
  pocahontas: [
    { title: 'THE COAL TIPPLE', anchor: 0.45, bonus: BONUS,
      radio: { from: 'TIPPLE FOREMAN', text: 'Grinder 42, the shift\'s stopped to watch you go by. Don\'t let them down.' } },
    { title: 'HOLLOW TUNNEL', anchor: 'tunnel', bonus: BONUS,
      radio: { from: 'GRINDER 42 · MECHANIC', text: 'Old bore, this one. Low roof, wet walls. Keep it steady through here.' } },
    { title: 'TUG FORK BRIDGE', anchor: 'bridge', time: 'dusk', bonus: BONUS,
      radio: { from: 'DISPATCH · MARGE', text: 'Sun\'s dropping into the hollow. Finish the bridge and you\'re nearly home.' } },
  ],
};

/** Track features a route may have, for placing anchors (all distances in m) */
export interface SetPieceWorld {
  trackLength: number;
  sectionOffset: number;
  sectionLength: number;
  sectionCount: number;
  /** First tunnel / bridge, as [from, to] distances, or null */
  tunnel: [number, number] | null;
  bridge: [number, number] | null;
  /** The platform, as [from, to], or null */
  platform: [number, number] | null;
}

/** A set piece placed on this job's track */
export interface PlacedSetPiece extends SetPiece {
  /** The section it happens on */
  section: number;
}

/**
 * Put a route's set pieces on its sections. Set pieces whose feature this
 * track doesn't have are skipped, and two never share a section.
 */
export function placeSetPieces(jobId: string, world: SetPieceWorld): PlacedSetPiece[] {
  const out: PlacedSetPiece[] = [];
  for (const piece of SET_PIECES[jobId] ?? []) {
    let dist: number | null;
    if (piece.anchor === 'tunnel') dist = world.tunnel ? (world.tunnel[0] + world.tunnel[1]) / 2 : null;
    else if (piece.anchor === 'bridge') dist = world.bridge ? (world.bridge[0] + world.bridge[1]) / 2 : null;
    else if (piece.anchor === 'platform') dist = world.platform ? (world.platform[0] + world.platform[1]) / 2 : null;
    else dist = piece.anchor * world.trackLength;
    if (dist === null) continue;
    const section = Math.floor((dist - world.sectionOffset) / world.sectionLength);
    if (section < 0 || section >= world.sectionCount) continue;
    if (out.some((p) => p.section === section)) continue;
    out.push({ ...piece, section });
  }
  return out.sort((a, b) => a.section - b.section);
}
