/**
 * Crikey Karts race caller: recorded voice clips from src/voice.
 *
 *  - a start-* clip on GO (start-01, start-02, … alternate race to race)
 *  - lap-02 when the local player starts lap 2, final-lap when they start the
 *    last lap (a 2-lap race just gets final-lap)
 *  - an end-* clip when the player crosses the finish line (alternating)
 *  - back-on-track when the player is craned back onto the road
 *  - the rest rotate during "exciting" moments: several position changes near
 *    the player in a few seconds while rivals are bunched up around them
 *
 * Clips never overlap; a hype clip waits out a cooldown so it stays special.
 */
import { RaceState, type Ctx, type IKart } from '../types';
import type { Synth } from './Synth';

const files = import.meta.glob('../voice/*.mp3', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const url = (name: string) => files[`../voice/${name}.mp3`];

/** every start-*.mp3 in the folder, in name order */
const STARTS = Object.keys(files)
  .map((k) => k.replace('../voice/', '').replace('.mp3', ''))
  .filter((n) => n.startsWith('start-'))
  .sort();

/** every end-*.mp3, played only as the player crosses the finish line */
const ENDS = Object.keys(files)
  .map((k) => k.replace('../voice/', '').replace('.mp3', ''))
  .filter((n) => n.startsWith('end-'))
  .sort();

/** clips with a fixed job; everything else in src/voice is a random/hype line */
const FIXED = new Set(['lap-02', 'final-lap', 'back-on-track', 'waiting-mate']);
/** every other clip — drop a new mp3 in src/voice and it joins the rotation */
/** random lines that only make sense on the last lap */
const FINAL_LAP_ONLY = new Set(['down-to-the-wire', 'nail-biter']);
const HYPE = Object.keys(files)
  .map((k) => k.replace('../voice/', '').replace('.mp3', ''))
  .filter((n) => !FIXED.has(n) && !n.startsWith('start-') && !n.startsWith('end-'))
  .sort();

/** seconds after GO before the field has sorted itself out of the grid */
const SETTLE = 6;
/** seconds of silence before the announcer fills the dead air */
const IDLE_CALL = 20;
/** seconds between the lap chime and the lap call */
const LAP_CALL_DELAY = 1;
/** level the rest of the mix dips to while the announcer talks (~-5 dB) */
const BED_DUCK = 0.56;
/** minimum gap between hype clips */
const HYPE_COOLDOWN = 16;
/** window in which position changes count towards "exciting" */
const SWAP_WINDOW = 5;
/** how near (m) a swap or a rival must be to the player to count */
const SWAP_NEAR = 45;
const PACK_NEAR = 16;

export class Commentary {
  private readonly out: GainNode;
  /** head of the PA chain; clips connect here */
  private readonly voiceIn: AudioNode;
  private readonly buffers = new Map<string, AudioBuffer>();
  private playing: AudioBufferSourceNode | null = null;
  private goAt = -1;
  private lastHype = -1e9;
  /** hype/filler lines already said this race — none is said twice */
  private used = new Set<string>();
  /** the player is on the last lap (set by the final-lap call) */
  private finalLap = false;
  /** times the player has been put back on the track this race */
  private respawns = 0;
  /** when the announcer last finished (or started) talking */
  private lastSpoke = 0;
  private endIdx = (() => { try { return Number(localStorage.getItem('ck-end-call')) || 0; } catch { return 0; } })();
  /** carries across reloads so a fresh page doesn't always open on start-01 */
  private startIdx = (() => { try { return Number(localStorage.getItem('ck-start-call')) || 0; } catch { return 0; } })();
  private places = new Map<number, number>();
  private swaps: number[] = [];

  constructor(private readonly s: Synth) {
    // PA / megaphone voicing: the announcer is talking to the whole field over
    // trackside speakers, not into your ear. So — band-limit to a horn's range,
    // push the honky upper mids, a touch of soft clipping for the cheap driver,
    // then squash it hard so it sits on top of engines and music. Bone dry: the
    // reverb send and grandstand slap-back washed the words out.
    const ac = s.ctx;
    const hp = ac.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 420; hp.Q.value = 0.8;
    const honk = ac.createBiquadFilter();
    honk.type = 'peaking'; honk.frequency.value = 1900; honk.Q.value = 1.0; honk.gain.value = 9;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 4800; lp.Q.value = 0.9;
    const drive = ac.createWaveShaper();
    const k = 5, n = 1024, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
    drive.curve = curve;
    drive.oversample = '2x';
    // driven hard into the shaper: gritty PA horn, and dense enough to cut through
    const pre = s.gain(2.4);
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -26;
    comp.knee.value = 6;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.16;
    // tame the fizz the harder drive adds above the horn's range
    const fizz = ac.createBiquadFilter();
    fizz.type = 'lowpass'; fizz.frequency.value = 5200; fizz.Q.value = 0.7;
    // make-up gain for the ~12 dB the compressor takes off the peaks
    this.out = s.gain(3.1);
    this.voiceIn = hp;
    hp.connect(honk).connect(lp).connect(pre).connect(drive).connect(fizz).connect(comp).connect(this.out);
    this.out.connect(s.mix);
    for (const name of [...STARTS, ...ENDS, 'lap-02', 'final-lap', 'back-on-track', 'waiting-mate', ...HYPE]) this.load(name);
  }

  private async load(name: string) {
    const u = url(name);
    if (!u) return;
    try {
      const data = await (await fetch(u)).arrayBuffer();
      this.buffers.set(name, await this.s.ctx.decodeAudioData(data));
    } catch {
      /* a missing clip just stays silent */
    }
  }

  /** Play a clip unless one is already talking (`force` cuts it off). */
  /**
   * Play a clip unless one is already talking (`force` cuts it off), `delay`
   * seconds from now. While it talks the rest of the mix — music, sfx and
   * engines — dips ~5 dB so the call is never buried.
   */
  private say(name: string, force = false, delay = 0): boolean {
    const buf = this.buffers.get(name);
    if (!buf) return false;
    if (this.playing && !force) return false;
    const at = this.s.ctx.currentTime + delay;
    try { this.playing?.stop(at); } catch { /* already stopped */ }
    const src = this.s.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.voiceIn);
    src.onended = () => {
      if (this.playing !== src) return;
      this.lastSpoke = this.s.ctx.currentTime;
      this.playing = null;
      this.duck(false);
    };
    src.start(at);
    this.playing = src;
    this.duck(true, at);
    return true;
  }

  private duck(on: boolean, at = this.s.ctx.currentTime) {
    const g = this.s.bed.gain;
    const now = this.s.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (on) g.setTargetAtTime(BED_DUCK, at, 0.05);
    else g.setTargetAtTime(1, now, 0.3);
  }

  go() {
    this.goAt = this.s.ctx.currentTime;
    this.places.clear();
    this.swaps.length = 0;
    this.lastHype = -1e9;
    this.used.clear();
    this.finalLap = false;
    this.respawns = 0;
    this.lastSpoke = this.goAt;
    if (STARTS.length) {
      this.say(STARTS[this.startIdx % STARTS.length], true);
      this.startIdx++;
      try { localStorage.setItem('ck-start-call', String(this.startIdx % STARTS.length)); } catch { /* private mode */ }
    }
  }

  /** `lap` = laps completed (Race's lapIndex); lap 2 starts when it is 1. */
  lap(kart: IKart, lap: number, totalLaps: number) {
    if (!kart.isPlayer || kart.finished) return;
    // a beat after the lap chime, so the call doesn't trample it
    if (lap === totalLaps - 1) {
      this.finalLap = true;
      this.say('final-lap', true, LAP_CALL_DELAY);
    }
    else if (lap === 1) this.say('lap-02', true, LAP_CALL_DELAY);
  }

  /** the player just crossed the finish line */
  finish(kart: IKart) {
    if (!kart.isPlayer || !ENDS.length) return;
    this.say(ENDS[this.endIdx % ENDS.length], true);
    this.endIdx++;
    try { localStorage.setItem('ck-end-call', String(this.endIdx % ENDS.length)); } catch { /* private mode */ }
  }

  /** the player has just been dropped back onto the track */
  respawn() {
    // every second time you're craned back on, the announcer gets impatient
    this.respawns++;
    this.say(this.respawns % 2 === 0 ? 'waiting-mate' : 'back-on-track', true);
  }

  update(ctx: Ctx) {
    const race = ctx.race;
    const player = race?.player;
    if (!race || !player || race.state !== RaceState.Racing || this.goAt < 0) return;
    const now = this.s.ctx.currentTime;

    // log position changes that happen around the player
    for (const k of race.karts) {
      const was = this.places.get(k.id);
      this.places.set(k.id, k.place);
      if (was === undefined || was === k.place || k.finished) continue;
      if (k === player || k.position.distanceTo(player.position) < SWAP_NEAR) this.swaps.push(now);
    }
    while (this.swaps.length && now - this.swaps[0] > SWAP_WINDOW) this.swaps.shift();

    if (player.finished || this.playing) return;
    // Dead air: nothing said for a while, so throw in a random line.
    if (now - this.lastSpoke > IDLE_CALL) {
      const pick = this.fresh();
      if (pick && this.say(pick)) {
        this.used.add(pick);
        this.lastSpoke = now;
        return;
      }
    }
    if (now - this.goAt < SETTLE || now - this.lastHype < HYPE_COOLDOWN) return;
    let pack = 0;
    for (const k of race.karts) if (k !== player && !k.finished && k.position.distanceTo(player.position) < PACK_NEAR) pack++;
    // each overtake flips two places, so 4 entries ≈ two overtakes
    if (this.swaps.length >= 4 && pack >= 2) {
      const pick = this.fresh();
      if (pick && this.say(pick)) {
        this.used.add(pick);
        this.lastHype = now;
        this.swaps.length = 0;
      }
    }
  }

  /** a random line not yet said this race, or null once they're all used */
  private fresh(): string | null {
    const pool = HYPE.filter((n) => !this.used.has(n) && this.buffers.has(n) && (this.finalLap || !FINAL_LAP_ONLY.has(n)));
    return pool.length ? pool[(Math.random() * pool.length) | 0] : null;
  }

  dispose() {
    try { this.playing?.stop(); } catch { /* fine */ }
    this.s.bed.gain.cancelScheduledValues(0);
    this.s.bed.gain.value = 1;
    this.out.disconnect();
  }
}
