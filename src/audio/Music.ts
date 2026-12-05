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
const LEVEL_MENU = 0.32;
const LEVEL_RACE = 0.75;
/** under the pause menu */
const DUCKED = 0.22;
const EPS = 0.0001;

export class Music {
  private readonly s: Synth;
  private readonly out: GainNode;
  private readonly el: HTMLAudioElement | null = null;
  private running = false;
  private full = false;
  private ducked = false;

  constructor(s: Synth) {
    this.s = s;
    this.out = s.gain(EPS);
    this.out.connect(s.music);
    // A media element needs a real AudioContext; the offline one the audio
    // probes render through has no `createMediaElementSource`, so there the
    // music is simply silent.
    const ac = s.ctx as AudioContext;
    if (typeof Audio === 'undefined' || typeof ac.createMediaElementSource !== 'function') return;
    const el = new Audio(TRACK_URL);
    el.loop = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    ac.createMediaElementSource(el).connect(this.out);
    this.el = el;
  }

  private get level() {
    return this.ducked ? DUCKED * LEVEL_RACE : this.full ? LEVEL_RACE : LEVEL_MENU;
  }

  start() {
    if (this.running) return;
    this.running = true;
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
