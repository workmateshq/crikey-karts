/**
 * Crikey Karts: Dollarydoos — spinning gold $1 coins to collect on the track.
 *
 * Modelled on the Australian dollar: an aluminium-bronze disc with a milled
 * edge, a raised rim, and the "mob of roos" reverse — five kangaroos and
 * "1 DOLLAR". (Both faces carry the roos; the real obverse is a portrait.)
 *
 * Rows of coins sit across the road at kart-body height, every racer can grab
 * them, and each one is a little kick of speed. A collected coin comes back
 * after a while. Everything is one InstancedMesh, laid out again at every race
 * start so it follows the track when it runs reversed. A small HUD counter
 * shows how many Dollarydoos you've grabbed this race.
 */
import * as THREE from 'three';
import { RaceState, type Ctx, type IKart, type System } from '../types';

/** coin rows around the lap, and coins per row */
const ROWS = 10;
const PER_ROW = 5;
const SPACING = 3.2;
/** radius in metres — oversized so it reads at speed (the real one is 12.5 mm) */
const R = 0.36;
const THICK = 0.06;
const FLY_H = 0.8;
const PICKUP_R = 1.35;
const RESPAWN_S = 9;
/** the reward: a short, gentle shove */
const BOOST_S = 0.3;
const BOOST_STRENGTH = 1.08;

const GOLD = '#d9aa3f';
const GOLD_HI = '#f6d77a';
const GOLD_LO = '#8f6418';

/** a kangaroo in profile, facing +x, standing on y = 0, ~1 unit tall */
function roo(g: CanvasRenderingContext2D, x: number, y: number, s: number, flip = false) {
  g.save();
  g.translate(x, y);
  g.scale(flip ? -s : s, s);
  g.beginPath();
  // tail, sweeping back and down to the ground
  g.moveTo(-0.05, -0.32);
  g.bezierCurveTo(-0.35, -0.25, -0.62, -0.06, -0.8, 0.0);
  g.lineTo(-0.78, 0.03);
  g.bezierCurveTo(-0.55, -0.02, -0.3, -0.12, -0.12, -0.18);
  // haunch and big hind foot
  g.bezierCurveTo(-0.1, -0.08, -0.05, -0.02, 0.0, 0.0);
  g.lineTo(0.32, 0.0);
  g.lineTo(0.3, 0.04);
  g.lineTo(0.08, 0.05);
  g.bezierCurveTo(0.2, -0.1, 0.22, -0.3, 0.12, -0.45);
  // chest up to the neck
  g.bezierCurveTo(0.2, -0.55, 0.24, -0.68, 0.22, -0.78);
  // head and snout
  g.bezierCurveTo(0.28, -0.82, 0.38, -0.82, 0.44, -0.79);
  g.lineTo(0.42, -0.86);
  g.bezierCurveTo(0.36, -0.9, 0.3, -0.92, 0.26, -0.9);
  // ears
  g.lineTo(0.24, -1.02);
  g.lineTo(0.2, -0.9);
  g.lineTo(0.16, -1.0);
  g.lineTo(0.15, -0.86);
  // back of the neck, down the back
  g.bezierCurveTo(0.05, -0.8, -0.02, -0.65, -0.06, -0.5);
  g.bezierCurveTo(-0.1, -0.42, -0.08, -0.36, -0.05, -0.32);
  g.closePath();
  g.fill();
  // little forearms
  g.beginPath();
  g.moveTo(0.2, -0.56);
  g.lineTo(0.32, -0.5);
  g.lineTo(0.31, -0.46);
  g.lineTo(0.19, -0.5);
  g.closePath();
  g.fill();
  g.restore();
}

/** face texture + a matching height map for relief */
function faceTextures(S = 512): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const draw = (relief: boolean) => {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    const h = S / 2;
    g.translate(h, h);
    // field
    if (relief) {
      g.fillStyle = '#555';
    } else {
      const fg = g.createRadialGradient(-S * 0.15, -S * 0.18, S * 0.05, 0, 0, h);
      fg.addColorStop(0, GOLD_HI);
      fg.addColorStop(0.55, GOLD);
      fg.addColorStop(1, GOLD_LO);
      g.fillStyle = fg;
    }
    g.beginPath();
    g.arc(0, 0, h, 0, Math.PI * 2);
    g.fill();
    // raised rim and its inner bead
    g.lineWidth = S * 0.045;
    g.strokeStyle = relief ? '#fff' : GOLD_HI;
    g.beginPath();
    g.arc(0, 0, h - S * 0.03, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = S * 0.008;
    g.strokeStyle = relief ? '#ddd' : '#b8862a';
    g.beginPath();
    g.arc(0, 0, h - S * 0.075, 0, Math.PI * 2);
    g.stroke();
    // the mob of roos: five, bounding in a loose arc, two smaller behind
    g.fillStyle = relief ? '#f2f2f2' : '#c08f2c';
    const mob: [number, number, number, boolean][] = [
      [-0.2, 0.06, 0.2, false], [0.05, 0.1, 0.24, false], [0.24, 0.0, 0.17, false],
      [-0.06, -0.08, 0.13, false], [0.14, -0.14, 0.11, false],
    ];
    for (const [x, y, s] of mob) roo(g, x * S, y * S, s * S);
    // highlight edge on the roos so they read as raised on the colour map
    if (!relief) {
      g.globalAlpha = 0.35;
      g.fillStyle = GOLD_HI;
      for (const [x, y, s] of mob) roo(g, x * S - S * 0.004, y * S - S * 0.004, s * S);
      g.globalAlpha = 1;
      g.fillStyle = '#c08f2c';
      for (const [x, y, s] of mob) roo(g, x * S + S * 0.002, y * S + S * 0.002, s * S * 0.995);
    }
    // legend
    g.fillStyle = relief ? '#f2f2f2' : '#a8781f';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `800 ${Math.round(S * 0.13)}px system-ui, -apple-system, Segoe UI, sans-serif`;
    g.fillText('1', 0, S * 0.27);
    g.font = `800 ${Math.round(S * 0.07)}px system-ui, -apple-system, Segoe UI, sans-serif`;
    g.fillText('DOLLAR', 0, S * 0.37);
    return c;
  };
  const map = new THREE.CanvasTexture(draw(false));
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const bump = new THREE.CanvasTexture(draw(true));
  return { map, bump };
}

/** milled edge: fine vertical ridges */
function edgeBump(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 8;
  const g = c.getContext('2d')!;
  for (let x = 0; x < 256; x++) {
    const v = 128 + Math.round(Math.sin((x / 256) * Math.PI * 2 * 64) * 110);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(x, 0, 1, 8);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

/** Dollarydoos each kart (by id) has collected this race — read by the results board */
const tally = new Map<number, number>();
export function doosOf(kartId: number): number { return tally.get(kartId) ?? 0; }

interface Coin { pos: THREE.Vector3; up: THREE.Vector3; live: boolean; backAt: number; phase: number }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export class Dollarydoos implements System {
  private mesh!: THREE.InstancedMesh;
  private coins: Coin[] = [];
  private lastState = -1;
  private time = 0;
  private ctx!: Ctx;
  /** Dollarydoos the player has picked up this race */
  private mine = 0;
  private hudEl: HTMLDivElement | null = null;
  private hudNum: HTMLSpanElement | null = null;

  init(ctx: Ctx) {
    this.ctx = ctx;
    const { map, bump } = faceTextures();
    const face = new THREE.MeshStandardMaterial({
      map, bumpMap: bump, bumpScale: 1.4, metalness: 0.92, roughness: 0.32, color: 0xffffff,
    });
    const edge = new THREE.MeshStandardMaterial({
      color: new THREE.Color(GOLD), bumpMap: edgeBump(), bumpScale: 1.2, metalness: 0.95, roughness: 0.3,
    });
    // CylinderGeometry: group 0 = side, 1 = top cap, 2 = bottom cap. Stood on
    // its edge (faces along ±Z) so spinning about Y shows both faces.
    const geo = new THREE.CylinderGeometry(R, R, THICK, 48, 1);
    geo.rotateX(Math.PI / 2);
    this.mesh = new THREE.InstancedMesh(geo, [edge, face, face], ROWS * PER_ROW);
    this.mesh.name = 'dollarydoos';
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    ctx.scene.add(this.mesh);
    for (let i = 0; i < ROWS * PER_ROW; i++) {
      this.coins.push({ pos: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), live: true, backAt: 0, phase: i * 0.37 });
    }
    this.layout();
  }

  /** rows across the road, snaking left and right lap to lap */
  private layout() {
    const track = this.ctx.track;
    if (!track) return;
    const L = track.length;
    for (let r = 0; r < ROWS; r++) {
      // offset half a row so rows sit between the item-box gates, not on them
      const d0 = ((r + 0.55) / ROWS) * L;
      for (let j = 0; j < PER_ROW; j++) {
        const c = this.coins[r * PER_ROW + j];
        const s = track.sampleByDistance((d0 + j * SPACING) % L);
        const lat = Math.sin(r * 1.9 + j * 0.45) * s.halfWidth * 0.5;
        c.pos.copy(s.pos).addScaledVector(s.binormal, lat).addScaledVector(s.normal, FLY_H);
        c.up.copy(s.normal);
        c.live = true;
        c.backAt = 0;
      }
    }
  }

  update(ctx: Ctx, dt: number) {
    const race = ctx.race;
    if (!race) return;
    const state = race.state;
    // fresh layout on every race start (the circuit may now run the other way)
    if (state === RaceState.Countdown && this.lastState !== RaceState.Countdown) { this.layout(); this.mine = 0; tally.clear(); this.syncHud(true); }
    this.showHud(state === RaceState.Racing || state === RaceState.Countdown || state === RaceState.Paused);
    this.lastState = state;
    if (state === RaceState.Paused) return;
    this.time += dt;

    const racing = state === RaceState.Racing;
    for (let i = 0; i < this.coins.length; i++) {
      const c = this.coins[i];
      if (!c.live && this.time >= c.backAt) c.live = true;
      if (c.live && racing) {
        for (const k of race.karts) {
          if (k.finished) continue;
          _p.subVectors(k.position, c.pos);
          if (Math.abs(_p.y) > 1.8) continue;
          _p.y = 0;
          if (_p.lengthSq() > PICKUP_R * PICKUP_R) continue;
          this.collect(ctx, c, k);
          break;
        }
      }
      // spin about the local up, with a gentle bob; a collected coin shrinks away
      const sc = c.live ? 1 : 0.0001;
      _q.setFromUnitVectors(UP, c.up);
      _qs.setFromAxisAngle(UP, this.time * 3.2 + c.phase);
      _q.multiply(_qs);
      _p.copy(c.pos).addScaledVector(c.up, Math.sin(this.time * 2.4 + c.phase) * 0.06);
      _m.compose(_p, _q, _s.set(sc, sc, sc));
      this.mesh.setMatrixAt(i, _m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private collect(ctx: Ctx, c: Coin, k: IKart) {
    c.live = false;
    c.backAt = this.time + RESPAWN_S;
    k.applyBoost(BOOST_S, BOOST_STRENGTH);
    ctx.bus.emit({ type: 'coin', kart: k });
    tally.set(k.id, (tally.get(k.id) ?? 0) + 1);
    if (k.isPlayer) { this.mine++; this.syncHud(false); }
  }

  // ---------------------------------------------------------------- HUD

  private ensureHud() {
    if (this.hudEl) return;
    const host = document.querySelector('.kr-hud');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'kr-pill kr-doos';
    el.innerHTML =
      '<span class="kr-doos-in">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#e3b448" stroke="#8f6418" stroke-width="2"/>' +
      '<circle cx="12" cy="12" r="6.6" fill="none" stroke="#fbe39a" stroke-width="1.4"/>' +
      '<text x="12" y="16" text-anchor="middle" font-size="10" font-weight="900" fill="#8f6418" font-family="system-ui,sans-serif">1</text></svg>' +
      '<span class="kr-doos-num">0</span><span class="kr-doos-label">Dollarydoos</span></span>';
    host.appendChild(el);
    this.hudEl = el;
    this.hudNum = el.querySelector('.kr-doos-num');
  }

  private showHud(on: boolean) {
    if (on) this.ensureHud();
    this.hudEl?.classList.toggle('on', on);
  }

  private syncHud(reset: boolean) {
    this.ensureHud();
    if (!this.hudNum || !this.hudEl) return;
    this.hudNum.textContent = String(this.mine);
    if (reset) return;
    this.hudEl.classList.remove('bump');
    void this.hudEl.offsetWidth;
    this.hudEl.classList.add('bump');
  }

  dispose() {
    this.hudEl?.remove();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    for (const m of this.mesh.material as THREE.Material[]) m.dispose();
  }
}

