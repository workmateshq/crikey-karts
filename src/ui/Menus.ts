/**
 * Menus — title, character select, pause and results.
 *
 * These are a *view* of `IRace.state`, never a driver of it: `state` is
 * readonly on the interface and the race director owns it. Where a menu needs
 * to act it calls the sanctioned commands (`start()` / `reset()` /
 * `setPaused()`), and where the race director does not model a state we hold
 * that screen locally instead of writing to it — `localTitle` / `localPause`
 * are the fallbacks, not the primary path.
 *
 * `?ui=title|select|pause|results` forces a screen, for capture and review.
 */
import { RaceState, type Ctx, type IKart } from '../types';
import { el, formatClock, ordinalSuffix, cssColor, clamp } from './uiUtil';
import { ControlsMenu } from './ControlsMenu';
import { mp, avatarUrl } from '../net/Multiplayer';
import type { Race } from '../game/Race';
import { TRACKS, applyTrack, savedTrack, saveTrack, type TrackId } from '../game/Tracks';

export type ScreenName = 'none' | 'title' | 'select' | 'lobby' | 'pause' | 'results';

/**
 * The Kartmates wordmark (public/logo.svg). BASE_URL so it resolves under a
 * sub-path too (GitHub Pages serves this at /crikey-karts/).
 */
export const LOGO_URL = `${import.meta.env.BASE_URL}logo.svg`;

function logoImg(parent: HTMLElement, cls: string) {
  const img = document.createElement('img');
  img.className = cls;
  img.src = LOGO_URL;
  img.alt = 'Crikey Karts';
  img.draggable = false;
  parent.appendChild(img);
  return img;
}

/**
 * Little cartoon Dundee hat perched on each lobby avatar: leather crown with a
 * centre pinch, a snakeskin band with croc teeth, and a brim curled up at the
 * sides. Inline SVG so it inherits nothing and costs no request.
 */
const DUNDEE_HAT_SVG = `<svg class="km-hat" viewBox="0 0 120 64" aria-hidden="true">
  <g stroke="#2a1709" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
    <path d="M25 42 C24 15 40 5 60 5 C80 5 96 15 95 42 Z" fill="#7a4a29"/>
    <path d="M60 9 C55 18 55 27 60 36" fill="none" stroke="#4a2a14" stroke-width="2.5"/>
    <path d="M41 13 C36 20 35 26 36 30" fill="none" stroke="#a46a3f" stroke-width="2.5" opacity="0.8"/>
    <path d="M25 31 Q60 38 95 31 L96 48 Q60 55 24 48 Z" fill="#3a2414"/>
    <path d="M31 42 L34 35.5 L37 43 M42 44 L45 37 L48 44.8 M53 45.4 L56 38.2 L59 45.8 M61 45.8 L64 38.4 L67 45.4 M72 44.8 L75 37.6 L78 44.2 M83 43.4 L86 36.4 L89 42.4"
      fill="#f6eedc" stroke="#2a1709" stroke-width="1.6"/>
    <path d="M3 37 C14 47 32 50 60 50 C88 50 106 47 117 37 C114 50 96 60 60 60 C24 60 6 50 3 37 Z" fill="#8a5631"/>
    <path d="M14 47 C30 54 90 54 106 47" fill="none" stroke="#5e381c" stroke-width="2" stroke-dasharray="3 4"/>
  </g>
</svg>`;

/**
 * An embedding app's ?group=<id> (any length or characters) as a 4-letter room
 * code. Same hash and letters (no I or O) as Among Mates / Pacmates /
 * Roast Royale, so a Workmates space maps to the same code in all of them.
 */
const GROUP_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function groupRoom(id: string | null): string | null {
  if (!id) return null;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < id.length; i++) {
    const ch = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  let hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += GROUP_LETTERS[hash % GROUP_LETTERS.length];
    hash = Math.floor(hash / GROUP_LETTERS.length);
  }
  return code;
}

export class Menus {
  /** The screen currently shown — HUD reads this to decide how to fade out. */
  screen: ScreenName = 'none';
  /** True while a full-screen menu owns the frame (HUD hides entirely). */
  blocking = false;
  /**
   * Set by a tap on a blocking screen. Touch devices have no Enter key, and the
   * title screen's only affordance was a keyboard hint — so a tap anywhere on
   * the title, select or results screen counts as confirm.
   */
  private tapConfirm = false;

  private root: HTMLDivElement;
  private screens: Record<Exclude<ScreenName, 'none'>, HTMLDivElement>;
  private ctx!: Ctx;
  private forced: ScreenName | null = null;

  /** Local pause, used when the race director does not model RaceState.Paused. */
  private localPause = false;
  private localTitle = false;

  private selected = 0;
  private buttons: { pause: HTMLDivElement[]; results: HTMLDivElement[] } = { pause: [], results: [] };
  private btnIndex = 0;

  private prevSteer = 0;
  private resultsBuilt = false;
  /** How many karts were classified when the board was last built. */
  private resultsFinished = -1;
  private finishTimes = new Map<number, number>();
  private lastRaceTime = 0;

  /** the controls screen — its own overlay, not one of the four `screens` */
  private controls: ControlsMenu;
  /** title-screen copy follows the device actually in use; see `syncTouchCopy` */
  private titlePrompt!: HTMLDivElement;
  private titleHint!: HTMLDivElement;
  private titleGlyphs!: HTMLDivElement;
  private touchCopy: boolean | null = null;

  private standingsEl!: HTMLDivElement;
  /** the in-race running order, shown on the pause screen (see buildPause) */
  private pauseOrderEl!: HTMLDivElement;
  /** throttle on the pause board rebuild — it only changes when places do */
  private pauseOrderKey = '';
  private lapsEl!: HTMLDivElement;
  private resultTitle!: HTMLDivElement;

  // --- online (src/net/Multiplayer.ts) ---
  private codeInput!: HTMLInputElement;
  private titleStatus!: HTMLDivElement;
  private titleButtons: HTMLDivElement[] = [];
  private lobbyCode!: HTMLDivElement;
  private lobbySlots!: HTMLDivElement;
  private lobbyNote!: HTMLDivElement;
  private lobbyStart!: HTMLDivElement;
  /** circuit for solo races (online, the room's host picks) */
  private soloTrack: TrackId = savedTrack();
  private selectTracks!: (id: TrackId, enabled: boolean) => void;
  private lobbyTracks!: (id: TrackId, enabled: boolean) => void;
  private lobbyCopy!: HTMLDivElement;
  private lobbyKey = '';
  private pauseBadge!: HTMLDivElement;
  private pauseRestart!: HTMLDivElement;
  private pauseQuit!: HTMLDivElement;
  private resultsNote!: HTMLDivElement;
  private resultsAll: HTMLDivElement[] = [];

  constructor(parent: HTMLElement) {
    this.root = el('div', 'kr-screens', parent);
    // Sibling of `.kr-screens`, not a child: the tap-anywhere-confirm listener
    // below is on `this.root`, and a tap on a SETTING must not also start the
    // race. Its own listeners stop propagation before the touch pad sees it.
    this.controls = new ControlsMenu(parent);
    this.screens = {
      title: this.buildTitle(),
      select: this.buildSelect(),
      lobby: this.buildLobby(),
      pause: this.buildPause(),
      results: this.buildResults(),
    };
    // one delegated listener rather than a handler per control
    this.root.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('.kr-btn')) this.ui('confirm');
      else if (t.closest('.kr-card')) this.ui('move');
    });

    // Tap-anywhere confirm. A real control that was tapped handles itself via
    // its own click handler, so those are excluded to avoid confirming twice.
    this.root.addEventListener('pointerdown', (e) => {
      if (!this.blocking) return;
      const t = e.target as HTMLElement;
      // .km-track: picking a course must not also count as "tap to start"
      if (t.closest('.kr-btn, .kr-card, .km-track, .km-panel, input')) return;
      // The title and lobby screens are forms now; a stray tap must not start
      // a solo race or the room's race.
      if (this.screen === 'title' || this.screen === 'lobby' || this.screen === 'results') return;
      this.tapConfirm = true;
    });

    const forced = new URLSearchParams(location.search).get('ui');
    if (forced === 'title' || forced === 'select' || forced === 'lobby' || forced === 'pause' || forced === 'results') {
      this.forced = forced;
    }
  }

  init(ctx: Ctx) {
    this.ctx = ctx;
    // finish times are not on IRace, so we stamp them off the bus ourselves
    ctx.bus.on((e) => {
      if (e.type === 'finish') this.finishTimes.set(e.kart.id, ctx.race.raceTime);
    });
    this.fillRoster(ctx);
    this.controls.attach(ctx);

    mp.onChange = () => this.syncOnline();
    mp.onRaceStart = () => this.clearForRace();
    mp.onBackToLobby = () => {
      this.forced = null;
      this.localPause = false;
      this.localTitle = false;
      this.selecting = false;
    };
    this.syncOnline();
  }

  /** Every menu flag back to "a race is starting" — shared by solo and online starts. */
  private clearForRace() {
    this.forced = null;
    this.localTitle = false;
    this.selecting = false;
    this.localPause = false;
    this.resultsBuilt = false;
    this.resultsFinished = -1;
    this.finishTimes.clear();
  }

  // ------------------------------------------------------------------ frame

  update(ctx: Ctx, _dt: number) {
    const race = ctx.race;
    const input = ctx.input.state;

    // A race reset rewinds the clock; drop stale results so they rebuild.
    if (race.raceTime < this.lastRaceTime - 0.25) {
      this.resultsBuilt = false;
      this.resultsFinished = -1;
      this.finishTimes.clear();
    }
    this.lastRaceTime = race.raceTime;

    // The title copy follows the device actually in use, and `input.touch` can
    // flip mid-session (the iPadOS lazy mount, or a keyboard being pressed on a
    // tablet). Cached on the value, so this is a compare per frame.
    this.syncTouchCopy(ctx.input.touch);

    // The controls screen owns input while it is up: it is a sibling overlay,
    // not one of the four screens, so nothing below it may act on a confirm.
    this.controls.update(ctx);
    if (this.controls.open) {
      this.tapConfirm = false;
      this.prevSteer = input.steer;
      return;
    }

    const inRace = race.state === RaceState.Racing || race.state === RaceState.Countdown;

    // Confirm is `itemPressed` — Enter / Space / E / gamepad face button — which
    // is what the on-screen hint actually promises. It used to read
    // `pausePressed`, i.e. Escape or P alone, so the title screen said "PRESS
    // ENTER TO START" and Enter did nothing at all.
    //
    // It is gated on a screen actually being up. Without that gate the same
    // keypress that fires a shell also opens the pause menu, because with no
    // screen showing `onConfirm` falls through to its pause branch.
    if (this.screen !== 'none') {
      if (input.itemPressed || this.tapConfirm) this.onConfirm(ctx, inRace);
    } else if (input.pausePressed && inRace) {
      this.localPause = true;
      this.ui('pause');
    }
    this.tapConfirm = false;

    // steer edges drive menu navigation on keyboard/gamepad
    const st = input.steer;
    if (st > 0.55 && this.prevSteer <= 0.55) this.nav(1);
    else if (st < -0.55 && this.prevSteer >= -0.55) this.nav(-1);
    this.prevSteer = st;

    let want: ScreenName;
    if (this.forced) want = this.forced;
    else if (mp.inRoom && race.state === RaceState.Menu) want = 'lobby';
    else if (race.state === RaceState.Menu || this.localTitle) want = this.selecting ? 'select' : 'title';
    else if (race.state === RaceState.Paused || this.localPause) want = 'pause';
    else if (race.state === RaceState.Finished || race.state === RaceState.Results) want = 'results';
    else want = 'none';

    // The board is not final the moment it appears. It goes up `RESULTS_DELAY`
    // after the *player* crosses, and on a three-lap race the field behind them
    // is still running for up to half a minute. Building it once meant a
    // winning player saw a classification frozen at their own crossing: every
    // row below them ordered by distance-on-track, printing a metre gap instead
    // of a finish time, and never corrected. Rebuild while anyone is still out
    // there — `finishedCount` only moves 7 more times, so this is a handful of
    // rebuilds, not a per-frame one.
    if (want === 'results') {
      const done = ctx.race.karts.reduce((n, k) => n + (k.finished ? 1 : 0), 0);
      if (!this.resultsBuilt || done !== this.resultsFinished) {
        this.resultsFinished = done;
        this.fillResults(ctx);
      }
    } else if (want === 'pause') {
      this.fillPauseOrder(ctx);
    }

    if (want !== this.screen) {
      if (this.screen !== 'none') this.screens[this.screen].classList.remove('on');
      if (want !== 'none') this.screens[want].classList.add('on');
      this.screen = want;
      this.btnIndex = 0;
      this.syncButtons();
    }
    this.blocking = want === 'title' || want === 'select' || want === 'lobby' || want === 'results';

    // Inline, not stylesheet: the HUD layer sets `pointer-events: none` with
    // enough specificity that an appended `.kr-screen.on` rule loses, and a
    // blocking screen that cannot receive a tap is unstartable on a phone —
    // there is no Enter key to fall back to. Inline always wins, and reverting
    // to 'none' the moment the screen clears keeps the canvas clickable.
    const pe = this.blocking ? 'auto' : 'none';
    this.root.style.pointerEvents = pe;
    // Clear the OUTGOING screen too. This used to only ever set the incoming
    // one, so a screen that had been shown kept `pointer-events: auto` as an
    // inline style — which outranks any stylesheet — for the rest of the
    // session. Every `.kr-screen` stays displayed, so the title screen sat over
    // the race as a live, invisible pointer target from the first frame on.
    for (const name of Object.keys(this.screens) as ScreenName[]) {
      const el = this.screens[name];
      if (el) el.style.pointerEvents = name === want ? pe : 'none';
    }

    // Tell the touch layer a menu owns the screen. Without this the stick, the
    // drift/brake cluster and the item button stay drawn over every menu — the
    // results board shipped with a live DRIFT button on top of it and the item
    // button sitting across the TOTAL row. Driving controls over a screen you
    // cannot drive from are decoration at best and a mis-tap at worst.
    //
    // Signalled as an attribute rather than a direct call because `Menus` must
    // not depend on `TouchControls`: the controls mount lazily, and on a
    // browser that lies about being a desktop they may not exist yet when this
    // first runs. CSS applies retroactively; a method call would have to be
    // replayed. Same shape as the existing `html[data-touch]` HUD reflow.
    if (want === 'none') delete document.documentElement.dataset.menu;
    else document.documentElement.dataset.menu = want;
  }

  private selecting = false;

  // ------------------------------------------------------------------ input

  private nav(dir: number) {
    if (this.screen === 'select') {
      // arrows switch the course (there's no racer to pick: you're the blue kart)
      const i = TRACKS.findIndex((t) => t.id === this.soloTrack);
      this.pickSoloTrack(TRACKS[(i + dir + TRACKS.length) % TRACKS.length].id);
    } else if (this.screen === 'pause' || this.screen === 'results') {
      const list = this.visible(this.screen === 'pause' ? this.buttons.pause : this.buttons.results);
      this.btnIndex = (this.btnIndex + dir + list.length) % list.length;
      this.syncButtons();
    } else {
      return;
    }
    this.ui('move');
  }

  /**
   * Keyboard confirm routes through the same `click()` the mouse uses, so the
   * 'confirm' SFX is emitted once, by the delegated listener in the ctor.
   */
  private onConfirm(ctx: Ctx, inRace: boolean) {
    switch (this.screen) {
      case 'title':
        if (mp.busy) return;
        this.selecting = true;
        this.ui('confirm');
        return;
      case 'lobby':
        // Not from the keyboard: Space is also "fire item", and one press
        // used to drag the whole room onto the grid. Start race is a click.
        return;
      case 'select':
        this.startRace(ctx);
        this.ui('confirm');
        return;
      case 'pause':
        this.visible(this.buttons.pause)[this.btnIndex]?.click();
        return;
      case 'results':
        // Same reason: the Space that fired your last shell across the line
        // must not also press Race again. Results buttons take a click.
        return;
      default:
        if (inRace) { this.localPause = true; this.ui('pause'); }
    }
  }

  /** Menu SFX hook — the audio system listens for these on the bus. */
  private ui(name: string) {
    this.ctx?.bus.emit({ type: 'ui', name });
  }

  private startRace(ctx: Ctx) {
    // Online, only the host starts a race, and it starts everyone's.
    if (mp.inRoom) {
      mp.toggleReady();   // starts once everyone in the room has pressed it
      return;
    }
    this.clearForRace();
    // Hand the choice over BEFORE resetting. This line is the whole point of
    // the select screen: without it `this.selected` only ever moved a CSS
    // highlight, and every race was driven in kart 0 whatever was clicked.
    ctx.race.selectKart(this.selected);
    mp.applySoloName(this.selected);
    applyTrack(ctx, this.soloTrack);   // before reset: it grids for the direction
    ctx.race.reset();
  }

  // ------------------------------------------------------------------ build

  private makeScreen(cls: string) {
    const s = el('div', 'kr-screen ' + cls, this.root);
    el('div', 'kr-screen-in', s);
    return s;
  }

  private buildTitle() {
    const s = this.makeScreen('kr-s-title');
    const inner = s.firstElementChild as HTMLDivElement;
    const wrap = el('div', 'kr-stage', inner);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.alignItems = 'center';
    logoImg(wrap, 'kr-logo km-logo');
    el('div', 'kr-sub', wrap, 'A spin-off multiplayer Kart Royale');
    // Built empty; `syncTouchCopy` fills it from `ctx.input.touch` every time
    // that flips. This used to run its OWN `matchMedia('(pointer: coarse)')`
    // probe once, in the constructor — which is exactly the check that fails on
    // the documented iPadOS "Request Desktop Website" case, where Safari claims
    // `pointer: fine` and `maxTouchPoints: 0`. `Input` already handles that with
    // a lazy capture-phase mount on the first real finger; the menu copy was
    // never brought along, so an iPad in desktop mode got on-screen controls and
    // the words "Press Enter to Start" above them.
    this.titlePrompt = el('div', 'kr-prompt', wrap);
    // The panel replaces "Press Enter to Start": Enter still starts a solo race.
    this.titlePrompt.style.display = 'none';
    this.buildTitlePanel(wrap);
    this.titleGlyphs = el('div', 'kr-glyphs', wrap);
    this.titleHint = el('div', 'kr-hint', wrap);
    const cbtn = el('div', 'kr-btn kr-btn-controls', wrap, 'Controls');
    cbtn.onclick = (e) => { e.stopPropagation(); this.controls.show(); };
    this.syncTouchCopy(false);
    // Credit where it's due: Kartmates is built on Ryan Campbell's game (MIT).
    const credit = el('div', 'km-credit', s);
    credit.innerHTML = 'Based on <a href="https://github.com/ryancampbell/kart-royale" target="_blank" rel="noopener">Kart Royale</a> by Ryan Campbell';
    return s;
  }

  /**
   * DEFECT D6. The only touch onboarding was one line of `kr-hint` at
   * `clamp(9px, 1.4vmin, 18px)` — 1.4 vmin is 5.5 px on a 390-tall phone so it
   * clamped to 9 px — at 44% opacity: 1.5 mm of glyph, NAMING controls without
   * showing where any of them are, while the floating stick is invisible at
   * rest. A first-run player had no visual evidence a steering control existed.
   *
   * On touch that line is replaced by three miniature renderings of the ACTUAL
   * controls at their actual colours, each with one word beneath it at >= 14 px
   * and full opacity. Same information; nothing to read. The breathing ghost
   * stick in `TouchControls` is the other half of this, and it is on the frame
   * the player is looking at rather than on a screen they are leaving.
   */
  private syncTouchCopy(touch: boolean) {
    if (this.touchCopy === touch) return;
    this.touchCopy = touch;
    this.titlePrompt.textContent = touch ? 'Tap to Start' : 'Press Enter to Start';
    if (touch) {
      this.titleGlyphs.innerHTML =
        '<div class="kr-gl"><span class="kr-gl-stick"><i></i><b></b></span>Steer</div>' +
        '<div class="kr-gl"><span class="kr-gl-drift">DRIFT</span>Slide</div>' +
        '<div class="kr-gl"><span class="kr-gl-item">+</span>Fire</div>';
      this.titleHint.innerHTML = '';
    } else {
      this.titleGlyphs.innerHTML = '';
      this.titleHint.innerHTML =
        '<b>&#8592;</b><b>&#8594;</b> steer &nbsp;&nbsp; <b>&#8593;</b> accelerate &nbsp;&nbsp; ' +
        '<b>Shift</b> drift &nbsp;&nbsp; <b>Space</b> item &nbsp;&nbsp; <b>Esc</b> pause';
    }
  }

  /**
   * Two-up circuit picker. Returns a sync function: which one is lit, and
   * whether this player may change it (online, only the host can).
   */
  private trackPicker(parent: HTMLElement, onPick: (id: TrackId) => void, heading = true) {
    if (heading) el('div', 'km-tracks-title kr-stage', parent, 'Choose the course');
    const row = el('div', 'km-tracks kr-stage', parent);
    const opts = TRACKS.map((t) => {
      const o = el('div', 'km-track', row);
      o.dataset.track = t.id;
      el('div', 'km-track-name', o, t.name);
      o.onclick = (e) => {
        e.stopPropagation();
        if (row.classList.contains('locked')) return;
        onPick(t.id);
        this.ui('move');
      };
      return o;
    });
    return (id: TrackId, enabled: boolean) => {
      row.classList.toggle('locked', !enabled);
      opts.forEach((o) => o.classList.toggle('on', o.dataset.track === id));
    };
  }

  private buildSelect() {
    const s = this.makeScreen('kr-s-select');
    const inner = s.firstElementChild as HTMLDivElement;
    // Kartmates: no racer step. You drive the kart you're given (blue in solo),
    // so this screen is just the course.
    const head = el('div', 'kr-stage', inner);
    el('div', 'kr-title kr-gold', head, 'Choose the course');
    this.selectTracks = this.trackPicker(inner, (id) => this.pickSoloTrack(id), false);
    this.selectTracks(this.soloTrack, true);
    inner.classList.add('km-select-course');
    const go = el('div', 'kr-menu-list kr-stage', inner);
    const btn = el('div', 'kr-btn sel', go, 'Start race');
    btn.onclick = () => this.startRace(this.ctx);
    return s;
  }

  private pickSoloTrack(id: TrackId) {
    this.soloTrack = id;
    saveTrack(id);
    this.selectTracks(id, true);
  }

  /** Kartmates: solo, you're always the blue kart (Johnno) */
  private fillRoster(ctx: Ctx) {
    const blue = ctx.race.karts.findIndex((k) => k.stats.name === 'Johnno');
    if (blue >= 0) ctx.race.selectKart(blue);
    this.selected = Math.max(0, ctx.race.karts.findIndex((k) => k.isPlayer));
  }

  /**
   * Pause. ROUND 8: this screen now carries the full running order.
   *
   * The eight-driver order used to be a permanent 200x320 timing tower pinned
   * to the right-centre of the in-race HUD — the largest single element on
   * screen, sitting on the outside of every right-hand corner, occluding the
   * rivals it was describing. It belongs here and on the results screen, where
   * the race is stopped and eight rows are actually readable. Same rows, same
   * type, same rules as the results board: one standings object in the game.
   */
  private buildPause() {
    const s = this.makeScreen('kr-s-pause');
    const inner = s.firstElementChild as HTMLDivElement;
    const box = el('div', 'kr-stage', inner);
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.alignItems = 'center';
    box.style.width = '100%';
    this.pauseBadge = el('div', 'kr-pause-badge', box, 'Race suspended');
    el('div', 'kr-title kr-gold', box, 'Paused');

    const grid = el('div', 'kr-pause-grid', box);
    const left = el('div', undefined, grid);
    el('div', 'kr-order-title', left, 'Running order');
    this.pauseOrderEl = el('div', 'kr-standings', left);
    const right = el('div', undefined, grid) as HTMLDivElement;
    right.style.display = 'flex';
    right.style.flexDirection = 'column';
    right.style.justifyContent = 'center';
    right.style.height = '100%';
    const list = el('div', 'kr-menu-list', right);

    const resume = el('div', 'kr-btn', list, 'Resume');
    // Clearing `localPause` alone is not enough: on a real race the director
    // owns the pause and `race.state` is `Paused`, which keeps `want` pinned to
    // this screen no matter what the UI's own flag says. Resume has to tell the
    // director too, or the button does nothing — which is exactly what it did.
    resume.onclick = () => {
      this.localPause = false;
      this.forced = null;
      this.ctx?.race.setPaused(false);
    };
    // Reachable MID-RACE, deliberately. `setScheme` releases every pointer and
    // zeroes the command and never touches `IRace`, so a player who cannot
    // steer can fix that without abandoning the race they are in.
    const ctrl = el('div', 'kr-btn', list, 'Controls');
    ctrl.onclick = () => this.controls.show();
    const restart = el('div', 'kr-btn', list, 'Restart race');
    restart.onclick = () => { this.localPause = false; this.forced = null; this.startRace(this.ctx); };
    const quit = el('div', 'kr-btn', list, 'Quit to title');
    quit.onclick = () => {
      this.localPause = false;
      this.forced = null;
      if (mp.inRoom) { mp.leave(); return; }
      this.localTitle = true;
      this.selecting = false;
      this.ctx.race.reset();
    };
    this.pauseRestart = restart;
    this.pauseQuit = quit;
    this.buttons.pause = [resume, ctrl, restart, quit];
    return s;
  }

  private buildResults() {
    const s = this.makeScreen('kr-s-results');
    const inner = s.firstElementChild as HTMLDivElement;
    this.resultTitle = el('div', 'kr-title kr-gold kr-stage', inner, 'Race complete');
    const grid = el('div', 'kr-results-grid kr-stage', inner);
    this.standingsEl = el('div', 'kr-standings', grid);
    const right = el('div', undefined, grid) as HTMLDivElement;
    right.style.display = 'flex';
    right.style.flexDirection = 'column';
    this.lapsEl = el('div', 'kr-laps', right);

    this.resultsNote = el('div', 'km-note kr-stage', inner);
    const list = el('div', 'kr-menu-list kr-stage', inner);
    const again = el('div', 'kr-btn', list, 'Race again');
    again.onclick = () => this.startRace(this.ctx);
    const title = el('div', 'kr-btn', list, 'Back to title');
    title.onclick = () => { this.localTitle = true; this.selecting = false; this.forced = null; this.ctx.race.reset(); };
    const lobby = el('div', 'kr-btn', list, 'Back to lobby');
    lobby.onclick = () => mp.hostLobby();
    const leave = el('div', 'kr-btn', list, 'Leave room');
    leave.onclick = () => mp.leave();
    this.resultsAll = [again, title, lobby, leave];
    this.buttons.results = this.resultsAll;
    return s;
  }

  private syncButtons() {
    const list = this.screen === 'pause' ? this.buttons.pause
      : this.screen === 'results' ? this.buttons.results : null;
    for (const group of [this.buttons.pause, this.buttons.results]) {
      const vis = this.visible(group);
      for (const b of group) b.classList.toggle('sel', group === list && vis[this.btnIndex] === b);
    }
  }

  /** the buttons in a list that are actually showing (online hides some) */
  private visible(list: HTMLDivElement[]) {
    return list.filter((b) => b.style.display !== 'none');
  }

  // ------------------------------------------------------------------ online

  private buildTitlePanel(wrap: HTMLDivElement) {
    const panel = el('div', 'km-panel', wrap);
    // Typing a name must not steer, fire or pause: the game's keyboard
    // listener is on the window, so stop keys at the field.
    const field = (cls: string, placeholder: string, max: number) => {
      const i = document.createElement('input');
      i.className = 'km-input ' + cls;
      i.placeholder = placeholder;
      i.maxLength = max;
      i.autocomplete = 'off';
      i.spellcheck = false;
      for (const ev of ['keydown', 'keyup', 'keypress'] as const) i.addEventListener(ev, (e) => e.stopPropagation());
      return i;
    };
    const row = el('div', 'km-row', panel);
    const solo = el('div', 'kr-btn km-btn', row, 'Race solo');
    solo.onclick = (e) => {
      e.stopPropagation();
      if (mp.busy) return;
      this.selecting = true;
    };
    const create = el('div', 'kr-btn km-btn', row, 'Create room');
    create.onclick = (e) => {
      e.stopPropagation();
      void mp.create(mp.name);
    };

    const joinRow = el('div', 'km-row km-join', panel);
    this.codeInput = field('km-code', 'Code', 4);
    this.codeInput.addEventListener('input', () => {
      this.codeInput.value = this.codeInput.value.toUpperCase().replace(/[^A-Z]/g, '');
    });
    const doJoin = () => {
      const code = this.codeInput.value;
      // A shared link room (/crikey-karts/mate): join it, or host it if it's empty.
      if (this.linkRoom && code === this.linkRoom) {
        void mp.enter(code, mp.name);
        return;
      }
      if (!/^[A-Z]{4}$/.test(code)) {
        this.codeInput.classList.add('km-bad');
        this.codeInput.focus();
        return;
      }
      void mp.join(code, mp.name);
    };
    this.codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
    joinRow.appendChild(this.codeInput);
    const join = el('div', 'kr-btn km-btn', joinRow, 'Join room');
    join.onclick = (e) => { e.stopPropagation(); doJoin(); };
    this.titleStatus = el('div', 'km-status', panel);
    this.titleButtons = [solo, create, join];

    // A shared link (?room=ABCD, or /crikey-karts/mate, which 404.html turns into
    // ?room=mate) fills the room in and goes straight in — there's no name to
    // ask for any more, everyone races as their kart's roster name.
    // Workmates (and any app that embeds the game) passes its own session id as
    // ?group=<id> instead, so each space gets its own room rather than everyone
    // sharing /mate — hashed into a 4-letter code exactly like the other Mates
    // games, so the same space lands in the same room in every one of them.
    const q = new URLSearchParams(location.search);
    const fromLink = (q.get('room') || groupRoom(q.get('group')) || '').trim().toUpperCase();
    if (/^[A-Z0-9](?:[A-Z0-9-]{0,14}[A-Z0-9])$/.test(fromLink)) {
      this.linkRoom = fromLink;
      this.codeInput.maxLength = 16;
      this.codeInput.value = fromLink;
      this.codeInput.addEventListener('input', () => {
        // the letters-only filter above would mangle a room like "team-2"
        if (this.codeInput.value.toUpperCase() !== fromLink.slice(0, this.codeInput.value.length)) this.codeInput.maxLength = 4;
      });
      setTimeout(() => void mp.enter(fromLink, mp.name), 0);
    }
  }

  /** the room named in the link this page was opened with, if any */
  private linkRoom = '';

  private buildLobby() {
    const s = this.makeScreen('kr-s-lobby');
    const inner = s.firstElementChild as HTMLDivElement;
    const top = el('div', 'kr-stage km-lobby-top', inner);
    logoImg(top, 'km-logo km-logo-sm');
    const head = el('div', 'km-lobby-head', top);
    el('div', 'km-label', head, 'Room code');
    this.lobbyCode = el('div', 'kr-gold km-code-big', head, '----');
    this.lobbyCopy = el('div', 'kr-btn km-btn km-copy', head, 'Copy invite link');
    this.lobbyCopy.onclick = (e) => {
      e.stopPropagation();
      const code = mp.lobby?.roomCode;
      if (!code) return;
      const url = mp.inviteUrl();
      void navigator.clipboard?.writeText(url).then(() => {
        this.lobbyCopy.textContent = 'Link copied';
        setTimeout(() => { this.lobbyCopy.textContent = 'Copy invite link'; }, 1600);
      });
    };
    this.lobbyTracks = this.trackPicker(inner, (id) => mp.setTrack(id));
    this.lobbySlots = el('div', 'km-slots kr-stage', inner);
    this.lobbyNote = el('div', 'km-note kr-stage', inner);
    const list = el('div', 'km-row kr-stage', inner);
    this.lobbyStart = el('div', 'kr-btn sel km-btn', list, 'Start race');
    this.lobbyStart.onclick = (e) => { e.stopPropagation(); mp.toggleReady(); };
    const leave = el('div', 'kr-btn km-btn', list, 'Leave room');
    leave.onclick = (e) => { e.stopPropagation(); mp.leave(); };
    return s;
  }

  /** Re-render everything online state touches. Cheap; runs on every change. */
  private syncOnline() {
    if (!this.titleStatus) return;
    this.titleStatus.textContent = mp.error || mp.status;
    this.titleStatus.classList.toggle('km-err', !!mp.error);
    for (const b of this.titleButtons) b.classList.toggle('km-off', mp.busy);

    const l = mp.lobby;
    const online = !!l;
    const host = online && mp.isHost;
    // results: solo [again, title]; host [again, lobby]; guest [leave]
    const [again, title, lobby, leave] = this.resultsAll;
    const [nReady, nAll] = mp.readyCount;
    const waiting = online && mp.ready ? `Waiting ${nReady}/${nAll}` : '';
    again.style.display = '';
    again.textContent = waiting || 'Race again';
    title.style.display = online ? 'none' : '';
    lobby.style.display = host ? '' : 'none';
    leave.style.display = online && !host ? '' : 'none';
    this.resultsNote.textContent = online
      ? `${nReady} of ${nAll} ready. The next race starts when everyone presses Race again.`
      : '';
    // pause: online the race keeps running, only the host restarts, and quitting leaves the room
    this.pauseBadge.textContent = online ? 'Race still running' : 'Race suspended';
    // Online a restart would yank everyone mid-race; the room restarts by all
    // pressing Race again at the end instead.
    this.pauseRestart.style.display = online ? 'none' : '';
    this.pauseQuit.textContent = online ? 'Leave room' : 'Quit to title';
    this.syncButtons();

    if (!l) return;
    this.lobbyTracks(mp.track, host && l.phase === 'lobby');
    this.lobbyCode.textContent = l.roomCode;
    this.lobbyCode.classList.toggle('km-code-long', l.roomCode.length > 6);
    this.lobbyStart.textContent = mp.ready ? `Waiting ${nReady}/${nAll}` : 'Start race';
    this.lobbyStart.classList.toggle('km-waiting', mp.ready);
    const humans = l.players.length;
    const bots = Math.max(0, this.ctx.race.karts.length - humans);
    this.lobbyNote.textContent = humans === 1
      ? `Share the code to race your mates, or start now against ${bots} CPU racers.`
      : `${humans} racers${bots ? ` and ${bots} CPU` : ''}. The race starts when everyone presses Start race (${nReady}/${nAll} ready).`;

    const key = JSON.stringify([l.players, l.hostId, mp.myId]);
    if (key === this.lobbyKey) return;
    this.lobbyKey = key;
    this.lobbySlots.textContent = '';
    const karts = (this.ctx.race as Race).karts;
    for (let i = 0; i < mp.maxPlayers; i++) {
      const p = l.players[i];
      const k = karts[mp.kartForSlot(i)];
      const slot = el('div', 'km-slot' + (p ? ' filled' : '') + (p && p.id === mp.myId ? ' you' : ''), this.lobbySlots);
      if (k) slot.style.setProperty('--c', cssColor(k.stats.color));
      el('div', 'km-slot-n', slot, `P${i + 1}`);
      if (p) {
        const av = el('div', 'km-av', slot);
        const img = document.createElement('img');
        img.className = 'km-avatar';
        img.alt = '';
        const who = mp.rosterName(i);
        img.src = avatarUrl(who);
        av.appendChild(img);
        av.insertAdjacentHTML('beforeend', DUNDEE_HAT_SVG);
        el('div', 'km-slot-name', slot, who);
        const tags = [p.id === mp.myId ? 'You' : '', p.id === l.hostId ? 'Host' : '', p.ready ? 'Ready' : ''].filter(Boolean).join(' · ');
        el('div', 'km-slot-tag', slot, tags);
      } else {
        el('div', 'km-avatar km-avatar-cpu', slot, 'CPU');
        el('div', 'km-slot-name', slot, 'Open');
        el('div', 'km-slot-tag', slot, 'CPU fills it');
      }
    }
  }

  /**
   * The running order, on the pause screen. Rebuilt only when the order (or
   * the lap the leader is on) actually changes — the pause screen is static
   * and a per-frame rebuild of eight rows would be eight allocations a frame
   * for nothing.
   */
  private fillPauseOrder(ctx: Ctx) {
    const race = ctx.race;
    const player = race.player;
    const order: IKart[] = race.standings.length ? race.standings : race.karts;

    let key = '';
    for (let i = 0; i < order.length; i++) key += order[i].id + ':' + order[i].lap + '|';
    if (key === this.pauseOrderKey) return;
    this.pauseOrderKey = key;

    // Rebuilt rows must not re-deal the entrance animation on every reorder.
    this.pauseOrderEl.classList.add('settled');
    this.pauseOrderEl.textContent = '';
    order.forEach((k, i) => {
      const row = el('div', 'kr-row' + (k === player ? ' you' : ''), this.pauseOrderEl);
      row.style.setProperty('--c', cssColor(k.stats.color));
      const p = el('div', 'kr-row-p', row);
      p.innerHTML = `${i + 1}<sup>${ordinalSuffix(i + 1)}</sup>`;
      el('div', 'kr-row-c', row);
      // Full names, never truncated: the roster's longest name is authored and
      // the row is sized for it. `text-overflow: ellipsis` on content whose
      // maximum length you control is the loudest "unfinished" tell there is,
      // and the old in-race tower shipped "BRAMB…" and "MARLO…" in all ten
      // review frames.
      el('div', 'kr-row-n', row, k.stats.name);
      el('div', 'kr-row-t', row, `Lap ${clamp(k.lap + 1, 1, race.totalLaps)}/${race.totalLaps}`);
    });
  }

  private fillResults(ctx: Ctx) {
    // Second and subsequent builds land on a board the player is already
    // reading; only the first one gets the staggered entrance.
    this.standingsEl.classList.toggle('settled', this.resultsBuilt);
    this.resultsBuilt = true;
    const race = ctx.race;
    const player = race.player;
    const order: IKart[] = race.standings.length ? race.standings : race.karts;

    const place = player ? player.place : 1;
    this.resultTitle.textContent =
      place === 1 ? 'Winner' : `${place}${ordinalSuffix(place)} place`;

    this.standingsEl.textContent = '';
    order.forEach((k, i) => {
      const row = el('div', 'kr-row' + (k === player ? ' you' : ''), this.standingsEl);
      row.style.setProperty('--c', cssColor(k.stats.color));
      row.style.setProperty('--d', (0.14 + i * 0.055).toFixed(3) + 's');
      const p = el('div', 'kr-row-p', row);
      p.innerHTML = `${i + 1}<sup>${ordinalSuffix(i + 1)}</sup>`;
      el('div', 'kr-row-c', row);
      el('div', 'kr-row-n', row, k.stats.name);
      const t = this.finishTimes.get(k.id);
      const gap = player ? k.raceDistance - player.raceDistance : 0;
      el('div', 'kr-row-t', row,
        t !== undefined ? formatClock(t)
          : k === player ? formatClock(race.raceTime)
            : `${gap >= 0 ? '+' : '−'}${Math.abs(Math.round(gap))} m`);
    });

    // lap times + best-lap callout
    this.lapsEl.textContent = '';
    const laps = race.lapTimes;
    let best = -1;
    for (let i = 0; i < laps.length; i++) if (best < 0 || laps[i] < laps[best]) best = i;

    const callout = el('div', 'kr-best', this.lapsEl);
    el('b', undefined, callout, 'Best lap');
    el('em', undefined, callout, best >= 0 ? formatClock(laps[best], 3) : '—:—.———');

    for (let i = 0; i < race.totalLaps; i++) {
      const line = el('div', 'kr-lapline' + (i === best ? ' best' : ''), this.lapsEl);
      el('b', undefined, line, `Lap ${i + 1}`);
      el('em', undefined, line, i < laps.length ? formatClock(laps[i], 3) : '—');
    }
    const total = el('div', 'kr-lapline kr-lapline-total', this.lapsEl);
    el('b', undefined, total, 'Total');
    el('em', undefined, total,
      formatClock(player ? (this.finishTimes.get(player.id) ?? race.raceTime) : race.raceTime, 3));
  }
}
