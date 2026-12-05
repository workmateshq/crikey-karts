/**
 * Music — one looping track: "The Outerworld Under the Stars" by Daljit Kundi
 * (public/daljit_kundi-the-outerworld-under-the-stars.mp3).
 *
 * This replaced the original sequenced score. The public API is unchanged so
 * `Audio.ts` drives it exactly as before: the track plays through the Synth's
 * music bus, which means the pause duck and the drift/boost sidechain
 * (`musicDuck` / `musicSide`) still pull it back where they always did.
 */
import type { Synth } from './Synth';

const TRACK_URL = `${import.meta.env.BASE_URL}daljit_kundi-the-outerworld-under-the-stars.mp3`;

/** a finished mp3 is mastered far hotter than the old score's buses */
const LEVEL_MENU = 0.55;
const LEVEL_RACE = 1.1;
/** the finish and results screens: the song is the loudest thing in the mix */
const LEVEL_RESULTS = 1.6;
/** under the pause menu */
const DUCKED = 0.22;
const EPS = 0.0001;

/** level while the track plays straight out of the element, before the mixer takes it */
const EARLY_VOLUME = 0.5;

let shared: HTMLAudioElement | null = null;

/**
 * Start the track as soon as the page loads, on the loading screen.
 *
 * Browsers only allow sound after a click or key press (Chrome waives that for
 * sites you visit often), so this tries straight away and otherwise starts on
 * the first gesture anywhere, loading screen included. It plays from the
 * element directly until `Music` routes the SAME element into the mixer, so the
 * song carries on from where it is instead of restarting.
 */
export function startMusicEarly() {
  if (shared || typeof Audio === 'undefined') return;
  const el = new Audio(TRACK_URL);
  el.loop = true;
  el.preload = 'auto';
  el.crossOrigin = 'anonymous';
  el.volume = EARLY_VOLUME;
  shared = el;
  const kick = () => {
    void el.play().then(() => {
      removeEventListener('pointerdown', kick, true);
      removeEventListener('keydown', kick, true);
      removeEventListener('touchstart', kick, true);
    }).catch(() => { /* still blocked: wait for a gesture */ });
  };
  addEventListener('pointerdown', kick, true);
  addEventListener('keydown', kick, true);
  addEventListener('touchstart', kick, true);
  kick();
}

export class Music {
  private readonly s: Synth;
  private readonly out: GainNode;
  private readonly el: HTMLAudioElement | null = null;
  private running = false;
  private full = false;
  private ducked = false;
  private results = false;

  constructor(s: Synth) {
    this.s = s;
    this.out = s.gain(EPS);
    this.out.connect(s.music);
    // A media element needs a real AudioContext; the offline one the audio
    // probes render through has no `createMediaElementSource`, so there the
    // music is simply silent.
    const ac = s.ctx as AudioContext;
    if (typeof Audio === 'undefined' || typeof ac.createMediaElementSource !== 'function') return;
    let el = shared;
    if (!el) {
      el = new Audio(TRACK_URL);
      el.loop = true;
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      shared = el;
    }
    ac.createMediaElementSource(el).connect(this.out);
    // From here the mixer sets the level (menus, race, pause duck).
    el.volume = 1;
    this.el = el;
  }

  private get level() {
    if (this.ducked) return DUCKED * LEVEL_RACE;
    if (this.results) return LEVEL_RESULTS;
    return this.full ? LEVEL_RACE : LEVEL_MENU;
  }

  start() {
    if (this.running) return;
    this.running = true;
    // Already playing from the loading screen: take over at the level it had,
    // so the hand-off into the mixer is seamless.
    if (this.el && !this.el.paused) this.out.gain.value = EARLY_VOLUME;
    // Audio.ts only builds us after a user gesture, so play() is allowed; a
    // refusal just means silence until the next gesture resumes the context.
    void this.el?.play().catch(() => { /* autoplay refused */ });
    this.s.glide(this.out.gain, this.level, 0.6);
  }

  stop() {
    this.running = false;
    this.s.glide(this.out.gain, EPS, 0.3);
    setTimeout(() => { if (!this.running) this.el?.pause(); }, 400);
  }

  /** a touch louder during the race than on the menus */
  setFull(full: boolean) {
    if (this.full === full) return;
    this.full = full;
    if (this.running) this.s.glide(this.out.gain, this.level, 0.8);
  }

  /** swell up for the finish and the results screen */
  setResults(on: boolean) {
    if (this.results === on) return;
    this.results = on;
    if (this.running) this.s.glide(this.out.gain, this.level, on ? 1.2 : 0.8);
  }

  /** the old score sped up on the final lap; a recorded track keeps its tempo */
  setFinalLap(_on: boolean) {}

  /** pull the track back under a pause menu */
  setDuck(on: boolean) {
    if (this.ducked === on) return;
    this.ducked = on;
    if (this.running) this.s.glide(this.out.gain, this.level, 0.12);
  }

  update() {
    // If the element stalled (a tab restore, a refused first play), nudge it.
    if (this.running && this.el && this.el.paused && this.s.ctx.state === 'running') {
      void this.el.play().catch(() => {});
    }
  }
}
