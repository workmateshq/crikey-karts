/**
 * Kartmates' two circuits. They share one world: Sunrise Point is Sunset Bay
 * driven the other way round (see `Track.reversed`), so switching between them
 * is instant — nothing is rebuilt, the race just reads the track backwards.
 */
import type { Ctx } from '../types';

export type TrackId = 'sunset' | 'sunrise';

export interface TrackDef {
  id: TrackId;
  name: string;
  /** one line for the picker */
  blurb: string;
  reversed: boolean;
}

export const TRACKS: readonly TrackDef[] = [
  { id: 'sunset', name: 'Sunset Bush', blurb: 'Red dirt, cliffs, the banked 180', reversed: false },
  { id: 'sunrise', name: 'Sunrise Point', blurb: 'The same bush, run in reverse', reversed: true },
];

const KEY = 'kartmates.track';

export function trackDef(id: unknown): TrackDef {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}

/** `?track=sunrise` in the address, for links and the test harnesses */
export function urlTrack(): TrackId | null {
  try {
    const q = new URLSearchParams(location.search).get('track');
    return q ? trackDef(q).id : null;
  } catch { return null; }
}

/** the circuit the solo select screen opens on: the address, else the last pick */
export function savedTrack(): TrackId {
  const u = urlTrack();
  if (u) return u;
  try { return trackDef(localStorage.getItem(KEY)).id; } catch { return 'sunset'; }
}

export function saveTrack(id: TrackId) {
  try { localStorage.setItem(KEY, id); } catch { /* private mode */ }
}

/**
 * Point the race at a circuit. Call BEFORE `race.reset()`: the reset is what
 * re-grids the karts and rebakes the AI line for the new direction.
 */
export function applyTrack(ctx: Ctx, id: unknown) {
  const def = trackDef(id);
  (ctx.track as { setReversed?: (on: boolean) => void }).setReversed?.(def.reversed);
}
