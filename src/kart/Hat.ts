/**
 * Crikey Karts — the outback hat every driver wears over their helmet.
 *
 * Dark-brown oiled leather: a low, slightly flared crown with a flat dished top
 * and a rolled edge, a wide brim that curls up at the sides, and a snakeskin
 * band round the crown hung with crocodile teeth. All procedural (geometry and
 * canvas textures), built once and shared by every kart; each driver just gets
 * a Group of three meshes parented to its head node.
 *
 * Authored in the driver's head-local space: origin at the helmet's crown
 * contact, +Y up, +Z forward (the visor side). Driver.ts positions it.
 */
import * as THREE from 'three';

interface Shared {
  crown: THREE.BufferGeometry; brim: THREE.BufferGeometry; under: THREE.BufferGeometry; binding: THREE.BufferGeometry;
  band: THREE.BufferGeometry; teeth: THREE.BufferGeometry;
  leather: THREE.Material; brimMat: THREE.Material; underMat: THREE.Material; skin: THREE.Material; tooth: THREE.Material;
}
let shared: Shared | null = null;

const BRIM_IN = 0.17, BRIM_OUT = 0.39;
/** brim height at (x, z): sides (±X) curl up hard, front/back dip a touch */
function brimY(x: number, z: number): number {
  const r = Math.hypot(x, z / 1.12);
  const out = Math.max(0, (r - BRIM_IN) / (BRIM_OUT - BRIM_IN));
  const side = Math.pow(Math.abs(x) / Math.max(Math.hypot(x, z), 1e-4), 2.2);
  const front = z > 0 ? 1 : 0.6;
  return out * out * (0.15 * side - 0.035 * (1 - side) * front);
}

function canvas(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function build() {
  // --- crown: lathe, flared base -> slightly narrower top -> rolled lip -> dished top
  const crownProfile: [number, number][] = [
    [0.186, 0.0], [0.184, 0.04], [0.176, 0.09], [0.168, 0.125],
    [0.170, 0.138], [0.162, 0.148], [0.145, 0.146], [0.10, 0.136],
    [0.04, 0.132], [0.0, 0.132],
  ];
  const crown = new THREE.LatheGeometry(crownProfile.map(([r, y]) => new THREE.Vector2(r, y)), 56);
  // a slight front-to-back oval, like a worn-in hat, and a pinch either side of
  // the front where it's been grabbed a thousand times
  crown.scale(1, 1, 1.1);
  {
    const cp = crown.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < cp.count; i++) {
      const x = cp.getX(i), y = cp.getY(i), z = cp.getZ(i);
      const a = Math.atan2(x, z);
      const pinch = Math.exp(-Math.pow((Math.abs(a) - 0.55) / 0.3, 2)) * Math.max(0, (y - 0.06) / 0.09);
      const k = 1 - pinch * 0.09;
      cp.setXYZ(i, x * k, y - pinch * 0.012, z * (1 - pinch * 0.03));
    }
    crown.computeVertexNormals();
  }

  // --- brim: flat ring, then curl the sides (±X) up and dip front/back a touch
  const shapeBrim = (lift: number) => {
    const g = new THREE.RingGeometry(BRIM_IN, BRIM_OUT, 72, 6);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i) * 1.12;
      pos.setXYZ(i, x, brimY(x, z) + lift, z);
    }
    g.computeVertexNormals();
    return g;
  };
  const brim = shapeBrim(0.004);
  const under = shapeBrim(-0.006);
  // rolled leather binding round the edge: a tube along the curled rim, which
  // is what gives the brim visible thickness edge-on
  const edge: THREE.Vector3[] = [];
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    const x = Math.sin(a) * BRIM_OUT, z = Math.cos(a) * BRIM_OUT * 1.12;
    edge.push(new THREE.Vector3(x, brimY(x, z) - 0.001, z));
  }
  const binding = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge, true), 160, 0.008, 6, true);

  // --- band: an open cylinder hugging the crown base
  const band = new THREE.CylinderGeometry(0.188, 0.19, 0.036, 48, 1, true);
  band.scale(1, 1, 1.1);
  band.translate(0, 0.03, 0);

  // --- crocodile teeth: small curved cones, points down, spaced round the band
  const teethParts: THREE.BufferGeometry[] = [];
  const N = 11;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + 0.15;
    const cone = new THREE.ConeGeometry(0.014, 0.062, 10);
    cone.rotateX(Math.PI);                     // point down
    cone.rotateZ(0.12);                        // a little curve-like cant
    cone.rotateY(-a);
    cone.translate(Math.sin(a) * 0.194, 0.012, Math.cos(a) * 0.194 * 1.1);
    teethParts.push(cone.toNonIndexed());
  }
  const teeth = mergeGeos(teethParts);

  const leatherMap = canvas(256, (g, s) => {
    g.fillStyle = '#3b271b';
    g.fillRect(0, 0, s, s);
    // mottling and worn, lighter scuffs
    for (let i = 0; i < 900; i++) {
      const l = Math.random();
      g.fillStyle = l > 0.7 ? 'rgba(120,84,58,0.18)' : 'rgba(18,10,6,0.2)';
      g.beginPath();
      g.arc(Math.random() * s, Math.random() * s, 1 + Math.random() * 6, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = 'rgba(150,110,80,0.25)';
    for (let i = 0; i < 30; i++) {
      g.lineWidth = 0.6 + Math.random();
      g.beginPath();
      const x = Math.random() * s, y = Math.random() * s;
      g.moveTo(x, y);
      g.lineTo(x + (Math.random() - 0.5) * 40, y + (Math.random() - 0.5) * 12);
      g.stroke();
    }
  });
  const skinMap = canvas(128, (g, s) => {
    g.fillStyle = '#7d6650';
    g.fillRect(0, 0, s, s);
    // diamond scale grid
    const n = 16;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const cx = (x + (y & 1) * 0.5) * (s / n), cy = y * (s / n);
        g.fillStyle = (x + y) % 3 ? '#a08668' : '#8f775c';
        g.beginPath();
        g.moveTo(cx, cy - s / n * 0.45);
        g.lineTo(cx + s / n * 0.45, cy);
        g.lineTo(cx, cy + s / n * 0.45);
        g.lineTo(cx - s / n * 0.45, cy);
        g.closePath();
        g.fill();
      }
    }
  });
  skinMap.repeat.set(8, 1);
  leatherMap.repeat.set(2, 1);
  // The brim's ring UVs are planar (centre 0.5,0.5; outer edge at radius 0.5),
  // so its stitching is a dashed circle just inside the edge.
  const brimMap = canvas(512, (g, s) => {
    g.drawImage(leatherMap.image as HTMLCanvasElement, 0, 0, s, s);
    g.drawImage(leatherMap.image as HTMLCanvasElement, s / 2, 0, s / 2, s / 2);
    const R = (0.36 / BRIM_OUT) * s * 0.5;
    g.setLineDash([s * 0.012, s * 0.009]);
    g.lineWidth = s * 0.0045;
    g.strokeStyle = 'rgba(196,160,120,0.75)';
    g.beginPath();
    g.ellipse(s / 2, s / 2, R, R, 0, 0, Math.PI * 2);
    g.stroke();
    // scuffing toward the edge, where hands grab it
    const grd = g.createRadialGradient(s / 2, s / 2, s * 0.3, s / 2, s / 2, s * 0.5);
    grd.addColorStop(0, 'rgba(0,0,0,0)');
    grd.addColorStop(1, 'rgba(130,95,66,0.35)');
    g.setLineDash([]);
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
  });

  const leather = new THREE.MeshStandardMaterial({
    map: leatherMap, bumpMap: leatherMap, bumpScale: 2.2, roughness: 0.66, metalness: 0, side: THREE.DoubleSide,
  });
  const brimMat = new THREE.MeshStandardMaterial({ map: brimMap, bumpMap: brimMap, bumpScale: 1.6, roughness: 0.68, metalness: 0, side: THREE.FrontSide });
  const underMat = new THREE.MeshStandardMaterial({ color: 0x2a1b12, roughness: 0.85, metalness: 0, side: THREE.BackSide });
  const skin = new THREE.MeshStandardMaterial({ map: skinMap, roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  const tooth = new THREE.MeshStandardMaterial({ color: 0xeee2c4, roughness: 0.38, metalness: 0 });
  return { crown, brim, under, binding, band, teeth, leather, brimMat, underMat, skin, tooth };
}

/** Merge non-indexed geometries with position/normal/uv. */
function mergeGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0;
  for (const p of parts) n += p.attributes.position.count;
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const p of parts) {
    const c = p.attributes.position.count;
    pos.set(p.attributes.position.array as Float32Array, o * 3);
    nrm.set(p.attributes.normal.array as Float32Array, o * 3);
    uv.set(p.attributes.uv.array as Float32Array, o * 2);
    o += c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** A new hat (shared geometry and materials) to parent under a driver's head. */
export function makeHat(): THREE.Group {
  if (!shared) shared = build();
  const s = shared;
  const g = new THREE.Group();
  g.name = 'driverHat';
  // The brim parts sit on their own pivot so the physics can flutter the brim
  // separately from the crown.
  const brimPivot = new THREE.Group();
  brimPivot.name = 'hatBrimPivot';
  g.add(brimPivot);
  for (const [geo, mat, name, parent] of [
    [s.crown, s.leather, 'hatCrown', g], [s.band, s.skin, 'hatBand', g], [s.teeth, s.tooth, 'hatTeeth', g],
    [s.brim, s.brimMat, 'hatBrim', brimPivot], [s.under, s.underMat, 'hatBrimUnder', brimPivot], [s.binding, s.leather, 'hatBinding', brimPivot],
  ] as const) {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = true;
    parent.add(m);
  }
  return g;
}

/**
 * Hat physics: a damped spring that lets the hat lag and wobble on the head.
 * Inputs are the driver rig's smoothed channels — wind (speed/boost), lean,
 * pitch (braking) and jolts — so it reacts to exactly what the body does.
 */
export class HatPhysics {
  private rx = 0; private vx = 0;
  private rz = 0; private vz = 0;
  private y = 0; private vy = 0;
  private t = Math.random() * 10;
  constructor(private hat: THREE.Group, private baseRx: number, private baseY: number) {}

  /** a shove: collisions, landings, item hits */
  kick(strength: number) {
    this.vx += (Math.random() - 0.3) * strength * 6;
    this.vz += (Math.random() - 0.5) * strength * 7;
    this.vy += strength * 0.6;
  }

  step(dt: number, wind: number, lean: number, pitch: number) {
    if (dt <= 0) return;
    this.t += dt;
    // targets: wind tips the front up and back, braking nods it forward,
    // cornering throws it to the outside
    const tx = -wind * 0.2 + pitch * 0.14;
    const tz = lean * 0.18;
    const k = 70, c = 5.5;               // underdamped: it overshoots and settles
    const h = Math.min(dt, 1 / 30);
    this.vx += ((tx - this.rx) * k - this.vx * c) * h;
    this.vz += ((tz - this.rz) * k - this.vz * c) * h;
    this.vy += ((0 - this.y) * 160 - this.vy * 9) * h;
    this.rx += this.vx * h;
    this.rz += this.vz * h;
    this.y += this.vy * h;
    this.hat.rotation.x = this.baseRx + this.rx;
    this.hat.rotation.z = this.rz;
    this.hat.position.y = this.baseY + this.y;
    // brim flutter at speed
    const pivot = this.hat.children[0];
    if (pivot) {
      const f = wind * wind;
      pivot.rotation.x = Math.sin(this.t * 23) * 0.022 * f + Math.sin(this.t * 37 + 1.3) * 0.01 * f;
      pivot.rotation.z = Math.sin(this.t * 19 + 0.7) * 0.018 * f;
    }
  }
}
