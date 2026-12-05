/**
 * Crikey Karts race caller: recorded voice clips from src/voice.
 *
 *  - a start-* clip on GO (start-01, start-02, … alternate race to race)
 *  - lap-02 when the local player starts lap 2, final-lap when they start the
 *    last lap (a 2-lap race just gets final-lap)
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

const HYPE = ['bumper-to-bumper', 'absolute-stitch-up', 'big-rig', 'lizard-drinking', 'done-and-dusted'];

/** seconds after GO before the field has sorted itself out of the grid */
const SETTLE = 6;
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
  private hypeIdx = 0;
  /** carries across reloads so a fresh page doesn't always open on start-01 */
  private startIdx = (() => { try { return Number(localStorage.getItem('ck-start-call')) || 0; } catch { return 0; } })();
  private places = new Map<number, number>();
  private swaps: number[] = [];

  constructor(private readonly s: Synth) {
    // PA / megaphone voicing: the announcer is talking to the whole field over
    // trackside speakers, not into your ear. So — band-limit to a horn's range,
    // push the honky upper mids, a touch of soft clipping for the cheap driver,
    // then a short stadium slap-back plus a send into the shared reverb.
    const ac = s.ctx;
    const hp = ac.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 420; hp.Q.value = 0.8;
    const honk = ac.createBiquadFilter();
    honk.type = 'peaking'; honk.frequency.value = 1700; honk.Q.value = 1.1; honk.gain.value = 7;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 4800; lp.Q.value = 0.9;
    const drive = ac.createWaveShaper();
    const k = 2.2, n = 1024, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
    drive.curve = curve;
    drive.oversample = '2x';
    const pre = s.gain(1.3);
    this.out = s.gain(1.15);
    // slap-back off the grandstand: one quiet, dull repeat
    const slap = ac.createDelay(0.5);
    slap.delayTime.value = 0.13;
    const slapTone = ac.createBiquadFilter();
    slapTone.type = 'lowpass'; slapTone.frequency.value = 2600;
    const slapG = s.gain(0.22);
    const fb = s.gain(0.28);
    this.voiceIn = hp;
    hp.connect(honk).connect(lp).connect(pre).connect(drive).connect(this.out);
    this.out.connect(s.mix);
    this.out.connect(slap);
    slap.connect(slapTone).connect(slapG).connect(s.mix);
    slapTone.connect(fb).connect(slap);
    s.send(this.out, s.reverbIn, 0.32);
    for (const name of [...STARTS, 'lap-02', 'final-lap', ...HYPE]) this.load(name);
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
  private say(name: string, force = false): boolean {
    const buf = this.buffers.get(name);
    if (!buf) return false;
    if (this.playing && !force) return false;
    try { this.playing?.stop(); } catch { /* already stopped */ }
    const src = this.s.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.voiceIn);
    src.onended = () => { if (this.playing === src) this.playing = null; };
    src.start();
    this.playing = src;
    return true;
  }

  go() {
    this.goAt = this.s.ctx.currentTime;
    this.places.clear();
    this.swaps.length = 0;
    this.lastHype = -1e9;
    if (STARTS.length) {
      this.say(STARTS[this.startIdx % STARTS.length], true);
      this.startIdx++;
      try { localStorage.setItem('ck-start-call', String(this.startIdx % STARTS.length)); } catch { /* private mode */ }
    }
  }

  /** `lap` = laps completed (Race's lapIndex); lap 2 starts when it is 1. */
  lap(kart: IKart, lap: number, totalLaps: number) {
    if (!kart.isPlayer || kart.finished) return;
    if (lap === totalLaps - 1) this.say('final-lap', true);
    else if (lap === 1) this.say('lap-02', true);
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

    if (player.finished || now - this.goAt < SETTLE || now - this.lastHype < HYPE_COOLDOWN || this.playing) return;
    let pack = 0;
    for (const k of race.karts) if (k !== player && !k.finished && k.position.distanceTo(player.position) < PACK_NEAR) pack++;
    // each overtake flips two places, so 4 entries ≈ two overtakes
    if (this.swaps.length >= 4 && pack >= 2) {
      if (this.say(HYPE[this.hypeIdx % HYPE.length])) {
        this.hypeIdx++;
        this.lastHype = now;
        this.swaps.length = 0;
      }
    }
  }

  dispose() {
    try { this.playing?.stop(); } catch { /* fine */ }
    this.out.disconnect();
  }
}
