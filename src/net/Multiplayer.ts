/**
 * ============================================================================
 *  ONLINE RACES
 * ============================================================================
 *  Up to eight people in a room (4-letter code, PeerJS, no server; see Net.ts).
 *  CPU racers fill the empty karts, so one person in a room is a solo race.
 *
 *  Every browser runs the whole race. Each kart has one OWNER that simulates it
 *  for real: you own yours, the host owns the bots (and anyone who drops out
 *  mid-race). Owners send a pose (position, velocity, heading, inputs) about 15
 *  times a second; guests send theirs to the host, and the host sends everyone
 *  one combined message. Every other browser runs that kart's chassis on the
 *  owner's inputs and pulls it toward the owner's pose (`Kart.netCorrect`),
 *  which keeps the wheels, drift and dust alive between packets.
 *
 *  Items are fired, flown and drawn only in the browser that used them. When
 *  one hits a kart somebody else owns, the hit is sent to that owner, who
 *  applies it for real; their next pose shows everyone the spin.
 *
 *  Places and finish times are worked out by each browser from the shared
 *  positions, so a photo finish can disagree by a frame between screens.
 * ============================================================================
 */
import * as THREE from 'three';
import { RaceState, type Ctx, type System } from '../types';
import type { Kart } from '../kart/Kart';
import type { Race, RaceNet } from '../game/Race';
import { Net, normaliseRoomName } from './Net';
import { MAX_PLAYERS, cleanName, type LobbyPayload, type RoomPlayer } from './Room';
import { applyTrack, trackDef, type TrackId } from '../game/Tracks';

/** poses per second each owner sends */
const SEND_HZ = 15;
/** how hard a remote kart is pulled toward its owner's pose, per second */
const PULL = 6;
/** never extrapolate a pose further than this, seconds */
const MAX_AGE = 0.3;
/** after the host of a link room leaves, each guest waits its turn before re-entering */
const HANDOVER_STAGGER_MS = 1500;

/** [kart, x, y, z, vx, vy, vz, yaw, t, steer, throttle, brake, drift, boost, stun, seq] */
type Pose = number[];

interface Snap {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  t: number;
  steer: number;
  throttle: number;
  brake: number;
  drift: boolean;
  boost: number;
  stun: number;
  seq: number;
  at: number;
}

const _target = new THREE.Vector3();
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** the name nobody chose: what the room gets when there's no Workmates name */
const PLACEHOLDER_NAME = 'Mate';
/** your Workmates name, when Workmates opened the game (`?name=`) */
function linkName(): string | null {
  try {
    const n = new URLSearchParams(location.search).get('name');
    const c = n ? cleanName(n) : '';
    return c && c !== 'Racer' ? c : null;
  } catch { return null; }
}
/** a player's real name, or null for the placeholder (or its de-duped "Mate 2") */
function realName(p: RoomPlayer | null | undefined): string | null {
  if (!p || !p.name) return null;
  return new RegExp(`^${PLACEHOLDER_NAME}( \\d+)?$`).test(p.name) ? null : p.name;
}

export function avatarUrl(name: string): string {
  // DiceBear's "Initial Face" (CC0), seeded by name, like Pickymates and Sussmates.
  return `https://api.dicebear.com/10.x/initial-face/svg?seed=${encodeURIComponent(name || 'Racer')}`;
}

export class Multiplayer implements System, RaceNet {
  readonly maxPlayers = MAX_PLAYERS;
  /** latest room state, or null when not in a room */
  lobby: LobbyPayload | null = null;
  status = '';
  /** shown in the lobby while you're alone after falling back to a backup room */
  notice = '';
  error = '';
  busy = false;
  /** true while an online race (or its results) is running */
  racing = false;

  /** UI hooks */
  onChange: () => void = () => {};
  onRaceStart: () => void = () => {};
  onBackToLobby: () => void = () => {};

  private net = new Net();
  private race!: Race;
  private lineup: RoomPlayer[] = [];
  private myKart = 0;
  private snaps = new Map<number, Snap>();
  /** host only: the latest pose each guest sent, relayed in the combined message */
  private guestPoses = new Map<number, Pose>();
  private sendT = 0;
  private seq = 0;
  private origNames: string[] = [];
  private applyingHit = false;
  /** the link room we're in (/crikey-karts/mate), so it can be re-entered if its host leaves */
  link = '';

  constructor() {
    this.net.on('status', (s: string) => { this.status = s; this.onChange(); });
    this.net.on('lobbyUpdate', (l: LobbyPayload) => this.onLobby(l));
    this.net.on('go', (m: { lineup: RoomPlayer[]; track?: string }) => this.startRace(m.lineup, m.track));
    this.net.on('lobby', () => this.toLobby());
    this.net.on('pose', (m: { p: Pose }) => this.onGuestPose(m.p));
    this.net.on('poses', (m: { list: Pose[] }) => m.list.forEach((p) => this.ingest(p)));
    this.net.on('hit', (m: { k: number; kind: string; s: number }) => this.onHit(m));
    this.net.on('disconnect', (why: string) => this.onDisconnect(why));
  }

  get inRoom() { return this.lobby !== null; }
  get isHost() { return this.net.isHost; }
  get myId() { return this.net.localId; }

  /**
   * Crikey Karts: no name entry. Opened from a Workmates space, the link
   * carries your name there (`?name=`), and you race as that; otherwise
   * everyone races as their kart's Aussie roster name, and the room protocol
   * gets a fixed placeholder (Room de-dupes it) that nothing shows.
   */
  get name(): string { return linkName() ?? PLACEHOLDER_NAME; }
  set name(_v: string) { /* from the link, or the roster */ }

  /** the roster name of the kart a lobby slot drives */
  rosterName(slot: number): string {
    return this.origNames[this.kartForSlot(slot)] ?? `P${slot + 1}`;
  }

  /** what to call a player: their Workmates name, or their kart's roster name */
  displayName(slot: number, p: RoomPlayer | null | undefined): string {
    return realName(p) ?? this.rosterName(slot);
  }

  /** wired by main.ts before boot */
  attach(race: Race) {
    this.race = race;
  }

  private ctx!: Ctx;

  init(ctx: Ctx) {
    this.ctx = ctx;
    this.origNames = this.race.karts.map((k) => k.stats.name);
    // A kart someone else owns can still be hit by an item flying in THIS
    // browser. Apply it here for the look of it, and send it to the owner, who
    // applies it for real.
    for (const k of this.race.karts) {
      for (const kind of ['spinOut', 'squash'] as const) {
        const orig = k[kind].bind(k);
        k[kind] = (s: number) => {
          orig(s);
          if (!this.applyingHit && this.racing && this.isRemote(k.id)) this.sendHit(k.id, kind, s);
        };
      }
    }
  }

  // ------------------------------------------------------------- room flow

  async create(name: string) {
    if (this.busy) return;
    this.name = name;
    this.begin('Opening a room...');
    const res = await this.net.create(cleanName(name));
    this.finishJoin(res);
  }

  /** a link room: join it, or host it if nobody is */
  async enter(room: string, name: string) {
    const code = normaliseRoomName(room);
    if (this.busy || !code) return;
    this.name = name;
    this.link = code;
    this.begin('Entering the room...');
    const res = await this.net.enter(code, cleanName(name));
    if (!res.ok) this.link = '';
    this.finishJoin(res);
  }

  /** the link to share: /crikey-karts/mate for a link room, ?room=CODE otherwise */
  inviteUrl(): string {
    const code = this.lobby?.roomCode ?? '';
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    return this.link ? base + this.link.toLowerCase() : `${base}?room=${code}`;
  }

  async join(code: string, name: string) {
    if (this.busy) return;
    this.name = name;
    this.begin('Connecting...');
    const res = await this.net.join(code, cleanName(name));
    this.finishJoin(res);
  }

  private begin(status: string) {
    this.busy = true;
    this.error = '';
    this.status = status;
    this.onChange();
  }

  private finishJoin(res: Awaited<ReturnType<Net['create']>>) {
    this.busy = false;
    this.status = '';
    if (res.ok) {
      const { playerId: _p, fallback, ...lobby } = res as any;
      this.lobby = lobby;
      this.notice = fallback
        ? "Couldn't reach the room's host, so you've opened a fresh room. Anyone who joins from the same link will land here with you."
        : '';
    } else {
      const err = (res as { error: string }).error;
      if (err !== 'Cancelled.') this.error = err;
    }
    this.onChange();
  }

  leave() {
    this.link = '';
    this.net.leave();
    this.closed('');
  }

  /**
   * The room dropped. A link room lives on: the guests re-enter it in lobby
   * order, so the first takes over hosting and the rest join them (Roast
   * Royale's handover). A code room just closes.
   */
  private onDisconnect(why: string) {
    const link = this.link;
    const lobby = this.lobby;
    if (!link || !lobby) { this.closed(why); return; }
    const others = lobby.players.filter((p) => p.id !== lobby.hostId);
    const rank = Math.max(0, others.findIndex((p) => p.id === this.myId));
    this.closed('');
    this.busy = true;
    this.status = 'The host left. Reconnecting...';
    this.onChange();
    setTimeout(() => {
      if (this.link !== link) return;   // they left in the meantime
      this.busy = false;
      void this.enter(link, this.name);
    }, rank * HANDOVER_STAGGER_MS + Math.random() * 300);
  }

  /**
   * Solo race: every kart, the player's included, races under its roster
   * name (Crikey Karts dropped name entry).
   */
  applySoloName(_kart: number) {
    if (!this.race) return;
    this.race.karts.forEach((k, i) => { k.stats.name = this.origNames[i] ?? k.stats.name; });
  }

  /** am I marked ready for the next race? */
  get ready(): boolean {
    return !!this.lobby?.players.find((p) => p.id === this.myId)?.ready;
  }

  /** how many of the room have pressed Start / Race again */
  get readyCount(): [number, number] {
    const ps = this.lobby?.players ?? [];
    return [ps.filter((p) => p.ready).length, ps.length];
  }

  /**
   * Start race / Race again: mark myself ready (or not, pressed again). The
   * race starts when EVERYONE in the room is ready, so nobody is dragged onto
   * the grid by somebody else's keypress — and a room of one starts at once.
   */
  toggleReady() {
    if (!this.lobby) return;
    this.net.send({ type: 'ready', on: !this.ready });
  }

  /** host only: everyone's ready and nobody is still mid-race, so go */
  private maybeAutoStart() {
    if (!this.isHost || !this.lobby) return;
    const ps = this.lobby.players;
    if (!ps.length || !ps.every((p) => p.ready)) return;
    const st = this.race.state;
    if (st === RaceState.Countdown || st === RaceState.Racing) return;
    this.hostStart();
  }

  /** host: everyone in the room onto the grid */
  hostStart() {
    if (!this.isHost || !this.lobby) return;
    const lineup = this.lobby.players.slice(0, MAX_PLAYERS);
    const track = this.lobby.track;
    this.net.send({ type: 'go', lineup, track });
    this.startRace(lineup, track);
  }

  /** the circuit this room will race next */
  get track(): TrackId { return trackDef(this.lobby?.track).id; }

  /** host: pick the circuit (everyone's lobby shows it) */
  setTrack(id: TrackId) {
    if (!this.isHost || !this.lobby) return;
    this.net.send({ type: 'track', id });
  }

  /** host: everyone back to the lobby */
  hostLobby() {
    if (!this.isHost) return;
    this.net.send({ type: 'lobby' });
    this.toLobby();
  }

  private closed(why: string) {
    const wasRacing = this.racing;
    this.lobby = null;
    this.racing = false;
    this.busy = false;
    this.status = '';
    this.error = why;
    this.lineup = [];
    this.snaps.clear();
    this.guestPoses.clear();
    if (this.race) {
      this.race.net = null;
      this.race.karts.forEach((k, i) => { k.stats.name = this.origNames[i] ?? k.stats.name; });
      this.race.selectKart(this.firstKart);
      if (wasRacing || this.race.state !== RaceState.Menu) this.race.state = RaceState.Menu;
    }
    this.onBackToLobby();
    this.onChange();
  }

  private onLobby(l: LobbyPayload) {
    const prev = this.lobby;
    this.lobby = l;
    // Someone left mid-race: their kart now comes from the host (whose AI takes
    // it over), so forget their last pose and its sequence number.
    if (prev && this.racing) {
      const here = new Set(l.players.map((p) => p.id));
      this.lineup.forEach((p, i) => {
        if (p && !here.has(p.id)) { this.snaps.delete(i); this.guestPoses.delete(i); }
      });
    }
    this.onChange();
    this.maybeAutoStart();
  }

  /**
   * Kart the first lobby slot drives: the blue one (Johnno), like the solo select
   * screen's default. The rest follow round the roster from there.
   */
  private get firstKart(): number {
    const i = this.origNames.indexOf('Johnno');
    return i < 0 ? 0 : i;
  }

  /** the kart lobby slot `j` will drive (the lobby colours its slots by this) */
  kartForSlot(j: number): number {
    const n = this.race?.karts.length || 1;
    return (this.firstKart + j) % n;
  }

  private startRace(lineup: RoomPlayer[], track?: string) {
    // Before the reset below: it grids the karts for this direction.
    applyTrack(this.ctx, track);
    // `lineup` is indexed by KART, not by lobby slot: slot j drives kart
    // (firstKart + j) % n. Every peer derives the same mapping from the same
    // 'go' message, so poses and hits keyed by kart id still agree.
    const n = this.race.karts.length;
    const first = this.firstKart;
    this.lineup = new Array(n);
    lineup.slice(0, n).forEach((p, j) => { this.lineup[this.kartForSlot(j)] = p; });
    const mine = this.lineup.findIndex((p) => p?.id === this.myId);
    this.myKart = mine < 0 ? first : mine;
    this.race.karts.forEach((k, i) => {
      k.stats.name = realName(this.lineup[i]) ?? this.origNames[i] ?? k.stats.name;
    });
    this.snaps.clear();
    this.guestPoses.clear();
    this.sendT = 0;
    this.racing = true;
    this.race.net = this;
    this.race.selectKart(this.myKart);
    this.race.reset();
    this.onRaceStart();
    this.onChange();
  }

  private toLobby() {
    this.racing = false;
    this.race.net = null;
    this.race.state = RaceState.Menu;
    this.onBackToLobby();
    this.onChange();
  }

  // ---------------------------------------------------------------- RaceNet

  /** the peer that owns kart `id`, or '' for a bot */
  private ownerOf(id: number): string {
    const p = this.lineup[id];
    if (!p || !this.lobby) return '';
    return this.lobby.players.some((q) => q.id === p.id) ? p.id : '';
  }

  isRemote(id: number): boolean {
    if (!this.racing || id === this.myKart) return false;
    if (!this.isHost) return true;
    // On the host, a kart is remote only while a guest who owns it is still here.
    const owner = this.ownerOf(id);
    return owner !== '' && owner !== this.myId;
  }

  input(id: number) {
    const s = this.snaps.get(id);
    return s ? { steer: s.steer, throttle: s.throttle, brake: s.brake, drift: s.drift }
      : { steer: 0, throttle: 0, brake: 0, drift: false };
  }

  correct(k: Kart, dt: number) {
    const s = this.snaps.get(k.id);
    if (!s) return;
    const age = Math.min(MAX_AGE, (performance.now() - s.at) / 1000);
    _target.copy(s.pos).addScaledVector(s.vel, age);
    k.netCorrect(_target, s.vel, s.yaw, s.t, 1 - Math.exp(-PULL * dt));
    // Boost flames and spins are the owner's to decide; show them here too.
    if (s.boost > k.boostTime + 0.2) k.boostTime = s.boost;
    if (s.stun > 0.15 && k.stunTime <= 0) k.stunTime = s.stun;
  }

  // ------------------------------------------------------------------ poses

  private poseOf(k: Kart): Pose {
    const c = this.race.cmds[k.id];
    return [
      k.id,
      r3(k.position.x), r3(k.position.y), r3(k.position.z),
      r3(k.velocity.x), r3(k.velocity.y), r3(k.velocity.z),
      r3(k.netYaw), Math.round(k.t * 1e5) / 1e5,
      r3(c.steer), r3(c.throttle), r3(c.brake), c.drift ? 1 : 0,
      r3(k.boostTime), r3(k.stunTime),
      ++this.seq,
    ];
  }

  private ingest(p: Pose) {
    if (!Array.isArray(p) || p.length < 16) return;
    const id = p[0] | 0;
    if (id < 0 || id >= this.race.karts.length || !this.isRemote(id)) return;
    let s = this.snaps.get(id);
    if (s && p[15] <= s.seq && p[15] > s.seq - 1e6) return;   // old or duplicate
    if (!s) {
      s = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, t: 0, steer: 0, throttle: 0, brake: 0, drift: false, boost: 0, stun: 0, seq: 0, at: 0 };
      this.snaps.set(id, s);
    }
    s.pos.set(p[1], p[2], p[3]);
    s.vel.set(p[4], p[5], p[6]);
    s.yaw = p[7]; s.t = p[8];
    s.steer = p[9]; s.throttle = p[10]; s.brake = p[11]; s.drift = p[12] === 1;
    s.boost = p[13]; s.stun = p[14]; s.seq = p[15];
    s.at = performance.now();
  }

  /** host: a guest's own kart */
  private onGuestPose(p: Pose) {
    if (!this.isHost || !Array.isArray(p)) return;
    this.ingest(p);
    this.guestPoses.set(p[0] | 0, p);
  }

  update(_ctx: Ctx, dt: number) {
    if (!this.racing || this.race.state === RaceState.Menu) return;
    this.sendT -= dt;
    if (this.sendT > 0) return;
    this.sendT = 1 / SEND_HZ;
    if (this.isHost) {
      const list: Pose[] = [];
      for (const k of this.race.karts) {
        if (!this.isRemote(k.id)) list.push(this.poseOf(k));
        else {
          const g = this.guestPoses.get(k.id);
          if (g) list.push(g);
        }
      }
      this.net.send({ type: 'poses', list });
    } else {
      this.net.send({ type: 'pose', p: this.poseOf(this.race.karts[this.myKart]) });
    }
  }

  // ------------------------------------------------------------------- hits

  private sendHit(k: number, kind: 'spinOut' | 'squash', s: number) {
    if (this.isHost) this.routeHit(k, kind, s);
    else this.net.send({ type: 'hit', k, kind, s });
  }

  /** host: hand a hit to whoever owns the kart */
  private routeHit(k: number, kind: string, s: number) {
    const owner = this.ownerOf(k);
    if (owner && owner !== this.myId) this.net.send({ type: 'hitTo', to: owner, k, kind, s });
    else this.applyHit(k, kind, s);
  }

  private onHit(m: { k: number; kind: string; s: number; to?: string }) {
    if (!this.racing || !m) return;
    const k = m.k | 0;
    const s = Math.min(3, Math.max(0, Number(m.s) || 0));
    if (this.isHost && m.to === undefined) this.routeHit(k, m.kind, s);   // from a guest
    else if (k === this.myKart) this.applyHit(k, m.kind, s);
  }

  private applyHit(k: number, kind: string, s: number) {
    const kart = this.race.karts[k];
    if (!kart || this.isRemote(k)) return;
    this.applyingHit = true;
    if (kind === 'squash') kart.squash(s);
    else kart.spinOut(s);
    this.applyingHit = false;
  }
}

export const mp = new Multiplayer();
