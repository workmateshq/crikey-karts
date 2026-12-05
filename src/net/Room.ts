/**
 * Kartmates' online room. It runs in the HOST's browser; `Net.ts` does the
 * networking. Ported from Roast Royale's GameRoom (js/net/room.js), widened to
 * eight racers and given a name per player.
 *
 * The room only keeps who is here and which phase it is in. The race itself is
 * run by every browser at once (see `Multiplayer.ts`), so during a race the
 * room just relays:
 *   guest kart pose -> host ('pose', tagged with who sent it),
 *   host's combined poses -> guests ('poses'),
 *   item hits -> whoever owns the kart that was hit ('hit' / 'hitTo'),
 *   host's race flow -> guests ('go', 'lobby').
 *
 * Phases: 'lobby' (gathering; mates can join) and 'race' (nobody new can join).
 */

export const MAX_PLAYERS = 8;
/** no I or O, so a code read aloud cannot be misheard */
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_RE = /^[A-Z]{4}$/;

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  return code;
}

export function cleanName(name: unknown): string {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Racer';
}

/** `ready`: pressed Start race (in the lobby) or Race again (on the results) */
export interface RoomPlayer { id: string; name: string; ready?: boolean }
export interface LobbyPayload {
  roomCode: string;
  hostId: string;
  phase: 'lobby' | 'race';
  players: RoomPlayer[];
  /** circuit the host has picked: 'sunset' | 'sunrise' */
  track: string;
}
export type Msg = { type: string; [k: string]: unknown };

interface Hooks {
  broadcast(ev: string, data: unknown): void;
  send(id: string, ev: string, data: unknown): void;
}

export class GameRoom {
  readonly code: string;
  hostId = '';
  phase: 'lobby' | 'race' = 'lobby';
  track = 'sunset';
  private players = new Map<string, RoomPlayer>();
  private order: string[] = [];
  private hooks: Hooks;

  constructor(code: string, hooks: Hooks) {
    this.code = code;
    this.hooks = hooks;
  }

  join(id: string, name: unknown): { ok: true; payload: LobbyPayload & { playerId: string } } | { ok: false; error: string } {
    if (this.players.has(id)) return { ok: false, error: 'Already in this room.' };
    if (this.players.size >= MAX_PLAYERS) return { ok: false, error: 'This room is full (eight racers).' };
    if (this.phase === 'race') return { ok: false, error: 'A race is under way in this room. Try again when it ends.' };
    // Two racers called "Sam" would be impossible to tell apart on the grid.
    let n = cleanName(name);
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    if (taken.has(n.toLowerCase())) {
      let i = 2;
      while (taken.has(`${n} ${i}`.toLowerCase())) i++;
      n = `${n.slice(0, 11)} ${i}`;
    }
    this.players.set(id, { id, name: n, ready: false });
    this.order.push(id);
    if (!this.hostId) this.hostId = id;
    return { ok: true, payload: { playerId: id, ...this.lobbyPayload() } };
  }

  leave(id: string) {
    if (!this.players.delete(id)) return;
    this.order = this.order.filter((p) => p !== id);
    if (!this.players.size) return;
    // A guest leaving mid-race does not stop it: the host's AI takes their kart.
    this.broadcastLobby();
  }

  /** Every message in or out of a race goes through here. */
  input(id: string, msg: Msg) {
    if (!this.players.has(id) || !msg || typeof msg !== 'object') return;
    const others = (fn: (pid: string) => void) => this.order.forEach((pid) => { if (pid !== id) fn(pid); });
    switch (msg.type) {
      case 'pose': // a guest's own kart, to the host
      case 'hit':  // a guest's item hit a kart it doesn't own: the host routes it
        if (id === this.hostId) return;
        this.hooks.send(this.hostId, msg.type, { ...msg, from: id });
        return;
      case 'hitTo': // the host, routing a hit to the kart's owner
        if (id !== this.hostId || typeof msg.to !== 'string') return;
        this.hooks.send(msg.to, 'hit', msg);
        return;
      case 'poses':
        if (id !== this.hostId) return;
        others((pid) => this.hooks.send(pid, 'poses', msg));
        return;
      case 'ready': // anyone: "I'm in for the next race" (or not, again)
        this.players.get(id)!.ready = !!msg.on;
        this.broadcastLobby();
        return;
      case 'track': // host picks the circuit in the lobby
        if (id !== this.hostId || typeof msg.id !== 'string' || this.phase !== 'lobby') return;
        this.track = msg.id === 'sunrise' ? 'sunrise' : 'sunset';
        this.broadcastLobby();
        return;
      case 'go':
      case 'lobby':
        if (id !== this.hostId) return;
        this.phase = msg.type === 'go' ? 'race' : 'lobby';
        // Everyone has to press Start again for the race after this one.
        this.players.forEach((p) => { p.ready = false; });
        others((pid) => this.hooks.send(pid, msg.type, msg));
        this.broadcastLobby();
        return;
    }
  }

  lobbyPayload(): LobbyPayload {
    return {
      roomCode: this.code,
      hostId: this.hostId,
      phase: this.phase,
      track: this.track,
      players: this.order.map((id) => ({ ...this.players.get(id)! })),
    };
  }

  broadcastLobby() { this.hooks.broadcast('lobbyUpdate', this.lobbyPayload()); }
}
