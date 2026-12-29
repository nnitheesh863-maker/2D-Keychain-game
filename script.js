/* ==========================================================================
   KEY CHAIN — 2D Grid-Based Escape-Room Puzzle Game
   Pure Vanilla ES6+ JavaScript (zero frameworks, zero external dependencies)

   Architecture Overview:
   1. CONFIG         — Palette, layout constants, timing & storage keys
   2. UTILS          — Pure math, easing, formatting & score helpers
   3. Storage        — Safe localStorage persistence for progress, score & prefs
   4. SoundEngine    — Procedural Web Audio API metallic sound effects
   5. ParticleSystem — Lightweight Canvas 2D particles & ripples
   6. KEY_STYLES     — Accessible color + emblem definitions for keys & gates
   7. LEVELS         — Structured ASCII grid-based puzzle configurations
   8. PuzzleEngine   — Grid state, keys, gates, crates, pressure plates & exit
   9. PlayerCharacter— Smooth WASD/Arrow movement, idle/walk anims & AABB collision
   10. Renderer      — High-DPI Canvas 2D tile, obstacle, key, exit & player layer
   11. InputHandler  — Unified Keyboard (WASD/Arrows) + Pointer tap-to-move
   12. UIManager     — Screen state machine, HUD, Exit Gate & Key Inventory
   13. GameApp       — Main loop (requestAnimationFrame) & orchestrator
   ========================================================================== */

(() => {
  'use strict';

  /* ------------------------------------------------------------------------
     1. CONFIG
     ------------------------------------------------------------------------ */
  const CONFIG = {
    STORAGE_KEY: 'keychain_puzzle_progress_v2',
    MAX_DT: 0.05,
    WIN_DELAY_MS: 580,
    FAIL_DELAY_MS: 420,
    MAX_LIVES: 3,
    PUSH_COOLDOWN: 0.22,
    BOARD_PADDING: 28,
    SCORE: {
      KEY_COLLECT: 100,
      GATE_UNLOCK: 150,
      PLATE_ACTIVATE: 75,
      COMPLETE_BASE: 250
    }
  };

  /* ------------------------------------------------------------------------
     2. UTILS
     ------------------------------------------------------------------------ */
  const Utils = {
    clamp(value, min, max) {
      return Math.max(min, Math.min(max, value));
    },
    lerp(a, b, t) {
      return a + (b - a) * t;
    },
    dist(ax, ay, bx, by) {
      return Math.hypot(bx - ax, by - ay);
    },
    easeOutCubic(t) {
      const inv = 1 - t;
      return 1 - inv * inv * inv;
    },
    computeStars(moves, par) {
      if (moves <= par) return 3;
      if (moves <= Math.ceil(par * 1.5)) return 2;
      return 1;
    },
    formatTime(totalSeconds) {
      const secs = Math.max(0, Math.floor(totalSeconds));
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    },
    computeScore(moves, par, elapsedSeconds) {
      const parBonus = Math.max(0, par - moves) * 25;
      const timePenalty = Math.min(120, Math.floor(elapsedSeconds * 1.5));
      return Math.max(100, CONFIG.SCORE.COMPLETE_BASE + parBonus - timePenalty);
    }
  };

  /* ------------------------------------------------------------------------
     3. Storage
     ------------------------------------------------------------------------ */
  class Storage {
    constructor(key) {
      this.key = key;
      this.data = this._load();
    }

    _defaultState() {
      return {
        unlockedIndex: 0,
        totalScore: 0,
        muted: false,
        sfxEnabled: true,
        musicVolume: 0.65,
        particlesEnabled: true,
        hintsEnabled: true,
        controlScheme: 'both',
        records: {}
      };
    }

    _load() {
      try {
        const raw = window.localStorage.getItem(this.key);
        if (!raw) return this._defaultState();
        const parsed = JSON.parse(raw);
        return {
          ...this._defaultState(),
          ...parsed,
          records: parsed && typeof parsed.records === 'object' ? parsed.records : {}
        };
      } catch {
        return this._defaultState();
      }
    }

    _save() {
      try {
        window.localStorage.setItem(this.key, JSON.stringify(this.data));
      } catch {
        // Ignore storage quota or private-mode errors gracefully
      }
    }

    isMuted() {
      return Boolean(this.data.muted);
    }

    setMuted(muted) {
      this.data.muted = Boolean(muted);
      this._save();
    }

    isSfxEnabled() {
      return this.data.sfxEnabled !== false;
    }

    setSfxEnabled(enabled) {
      this.data.sfxEnabled = Boolean(enabled);
      this._save();
    }

    getMusicVolume() {
      return typeof this.data.musicVolume === 'number' ? Utils.clamp(this.data.musicVolume, 0, 1) : 0.65;
    }

    setMusicVolume(vol) {
      this.data.musicVolume = Utils.clamp(vol, 0, 1);
      this._save();
    }

    getControlScheme() {
      return ['both', 'wasd', 'arrows'].includes(this.data.controlScheme) ? this.data.controlScheme : 'both';
    }

    setControlScheme(scheme) {
      this.data.controlScheme = scheme;
      this._save();
    }

    areParticlesEnabled() {
      return this.data.particlesEnabled !== false;
    }

    setParticlesEnabled(enabled) {
      this.data.particlesEnabled = Boolean(enabled);
      this._save();
    }

    areHintsEnabled() {
      return this.data.hintsEnabled !== false;
    }

    setHintsEnabled(enabled) {
      this.data.hintsEnabled = Boolean(enabled);
      this._save();
    }

    getScore() {
      return this.data.totalScore || 0;
    }

    addScore(points) {
      this.data.totalScore = (this.data.totalScore || 0) + Math.max(0, Math.round(points));
      this._save();
      return this.data.totalScore;
    }

    getUnlockedIndex() {
      return this.data.unlockedIndex || 0;
    }

    getRecord(levelId) {
      return this.data.records[levelId] || null;
    }

    resetProgress() {
      this.data.unlockedIndex = 0;
      this.data.totalScore = 0;
      this.data.records = {};
      this._save();
    }

    recordCompletion(levelId, levelIndex, moves, stars, totalLevels) {
      const prev = this.data.records[levelId];
      if (!prev) {
        this.data.records[levelId] = { bestMoves: moves, stars };
      } else {
        this.data.records[levelId] = {
          bestMoves: Math.min(prev.bestMoves, moves),
          stars: Math.max(prev.stars, stars)
        };
      }
      const nextUnlock = Math.min(totalLevels - 1, levelIndex + 1);
      if (nextUnlock > this.data.unlockedIndex) {
        this.data.unlockedIndex = nextUnlock;
      }
      this._save();
      return this.data.records[levelId];
    }
  }

  /* ------------------------------------------------------------------------
     4. SoundEngine (Web Audio API: Ambient Vault Music + Procedural SFX)
     ------------------------------------------------------------------------ */
  class SoundEngine {
    constructor(muted = false, musicVolume = 0.65, sfxEnabled = true) {
      this.muted = muted;
      this.musicVolume = Utils.clamp(musicVolume, 0, 1);
      this.sfxEnabled = Boolean(sfxEnabled);
      this.ctx = null;
      this.masterGain = null;
      this.sfxGain = null;
      this.musicGain = null;
      this.musicTimer = null;
      this.musicStep = 0;
      this.musicPlaying = false;
    }

    unlock() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        this._startMusicLoop();
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.sfxGain = this.ctx.createGain();
        this.musicGain = this.ctx.createGain();

        this.masterGain.gain.value = this.muted ? 0 : 1;
        this.sfxGain.gain.value = this.sfxEnabled ? 0.9 : 0;
        this.musicGain.gain.value = this.musicVolume * 0.42;

        this.sfxGain.connect(this.masterGain);
        this.musicGain.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this._startMusicLoop();
      } catch {
        this.ctx = null;
      }
    }

    _syncGains() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      if (this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, now, 0.03);
      }
      if (this.sfxGain) {
        this.sfxGain.gain.setTargetAtTime(this.sfxEnabled ? 0.9 : 0, now, 0.03);
      }
      if (this.musicGain) {
        this.musicGain.gain.setTargetAtTime(this.musicVolume * 0.42, now, 0.03);
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this._syncGains();
    }

    setSfxEnabled(enabled) {
      this.sfxEnabled = Boolean(enabled);
      this._syncGains();
    }

    setMusicVolume(vol) {
      this.musicVolume = Utils.clamp(vol, 0, 1);
      this._syncGains();
    }

    _startMusicLoop() {
      if (this.musicPlaying || !this.ctx) return;
      this.musicPlaying = true;
      // Mysterious D-minor / Dorian escape-room arpeggio & warm pad
      const motif = [293.66, 349.23, 440.0, 523.25, 440.0, 392.0, 329.63, 293.66];
      const bass = [146.83, 146.83, 130.81, 130.81, 116.54, 116.54, 130.81, 146.83];

      const scheduleNote = () => {
        if (!this.ctx || this.ctx.state !== 'running') return;
        const idx = this.musicStep % motif.length;
        const now = this.ctx.currentTime;

        // Soft bell chime
        const osc = this.ctx.createOscillator();
        const amp = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(motif[idx], now);
        amp.gain.setValueAtTime(0.0001, now);
        amp.gain.linearRampToValueAtTime(0.075, now + 0.06);
        amp.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
        osc.connect(amp);
        amp.connect(this.musicGain);
        osc.start(now);
        osc.stop(now + 1.0);

        // Deep ambient drone on every 2nd beat
        if (idx % 2 === 0) {
          const pad = this.ctx.createOscillator();
          const padAmp = this.ctx.createGain();
          pad.type = 'triangle';
          pad.frequency.setValueAtTime(bass[idx], now);
          padAmp.gain.setValueAtTime(0.0001, now);
          padAmp.gain.linearRampToValueAtTime(0.055, now + 0.35);
          padAmp.gain.exponentialRampToValueAtTime(0.0001, now + 1.65);
          pad.connect(padAmp);
          padAmp.connect(this.musicGain);
          pad.start(now);
          pad.stop(now + 1.7);
        }

        this.musicStep += 1;
      };

      scheduleNote();
      this.musicTimer = window.setInterval(scheduleNote, 780);
    }

    _playTone({ freq, endFreq = null, type = 'triangle', duration = 0.12, gain = 0.12, delay = 0 }) {
      if (this.muted || !this.sfxEnabled || !this.ctx || !this.sfxGain) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const amp = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
      }

      amp.gain.setValueAtTime(0.0001, now);
      amp.gain.linearRampToValueAtTime(gain, now + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(amp);
      amp.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    click() {
      this._playTone({ freq: 520, endFreq: 380, type: 'sine', duration: 0.055, gain: 0.07 });
    }

    step() {
      this._playTone({ freq: 155, endFreq: 95, type: 'triangle', duration: 0.045, gain: 0.032 });
    }

    pickup() {
      this._playTone({ freq: 640, endFreq: 960, type: 'triangle', duration: 0.11, gain: 0.095 });
      this._playTone({ freq: 1280, endFreq: 1420, type: 'sine', duration: 0.08, gain: 0.045, delay: 0.03 });
    }

    push() {
      this._playTone({ freq: 210, endFreq: 145, type: 'triangle', duration: 0.09, gain: 0.08 });
    }

    plate() {
      this._playTone({ freq: 440, endFreq: 660, type: 'sine', duration: 0.1, gain: 0.08 });
    }

    barrierOpen() {
      this._playTone({ freq: 320, endFreq: 620, type: 'triangle', duration: 0.14, gain: 0.09 });
      this._playTone({ freq: 760, type: 'sine', duration: 0.12, gain: 0.05, delay: 0.04 });
    }

    barrierClose() {
      this._playTone({ freq: 240, endFreq: 130, type: 'triangle', duration: 0.14, gain: 0.08 });
    }

    match() {
      this._playTone({ freq: 587.33, type: 'triangle', duration: 0.18, gain: 0.11 });
      this._playTone({ freq: 880, type: 'sine', duration: 0.24, gain: 0.09, delay: 0.055 });
      this._playTone({ freq: 1174.66, type: 'sine', duration: 0.28, gain: 0.06, delay: 0.1 });
    }

    invalid() {
      this._playTone({ freq: 175, endFreq: 120, type: 'sawtooth', duration: 0.09, gain: 0.05 });
      this._playTone({ freq: 150, endFreq: 110, type: 'sawtooth', duration: 0.09, gain: 0.045, delay: 0.08 });
    }

    win() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => {
        this._playTone({ freq: n, type: 'triangle', duration: 0.34, gain: 0.1, delay: i * 0.085 });
        this._playTone({ freq: n * 2, type: 'sine', duration: 0.26, gain: 0.035, delay: i * 0.085 + 0.02 });
      });
    }

    fail() {
      const notes = [329.63, 293.66, 246.94, 196.0];
      notes.forEach((n, i) => {
        this._playTone({ freq: n, type: 'sawtooth', duration: 0.24, gain: 0.06, delay: i * 0.1 });
      });
    }
  }

  /* ------------------------------------------------------------------------
     5. ParticleSystem
     ------------------------------------------------------------------------ */
  class ParticleSystem {
    constructor() {
      this.particles = [];
      this.ripples = [];
      this.maxParticles = 140;
    }

    clear() {
      this.particles.length = 0;
      this.ripples.length = 0;
    }

    spawnBurst(x, y, color, count = 14) {
      const allowed = Math.min(count, Math.max(0, this.maxParticles - this.particles.length));
      for (let i = 0; i < allowed; i++) {
        const angle = (Math.PI * 2 * i) / Math.max(1, allowed) + (Math.random() - 0.5) * 0.4;
        const speed = 55 + Math.random() * 145;
        this.particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 20,
          size: 2.5 + Math.random() * 3.5,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.35,
          color
        });
      }
    }

    spawnFootstep(x, y) {
      if (this.particles.length >= this.maxParticles) return;
      this.particles.push({
        x: x + (Math.random() - 0.5) * 6,
        y: y + 4,
        vx: (Math.random() - 0.5) * 18,
        vy: -8 - Math.random() * 12,
        size: 1.8 + Math.random() * 1.4,
        life: 0,
        maxLife: 0.32,
        color: 'rgba(212, 166, 86, 0.55)'
      });
    }

    spawnRipple(x, y, color, maxRadius = 48) {
      this.ripples.push({
        x,
        y,
        color,
        radius: 10,
        maxRadius,
        life: 0,
        maxLife: 0.42
      });
    }

    update(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.94;
        p.vy = p.vy * 0.94 + 120 * dt;
      }

      for (let i = this.ripples.length - 1; i >= 0; i--) {
        const r = this.ripples[i];
        r.life += dt;
        if (r.life >= r.maxLife) {
          this.ripples.splice(i, 1);
          continue;
        }
        const t = Utils.easeOutCubic(r.life / r.maxLife);
        r.radius = Utils.lerp(10, r.maxRadius, t);
      }
    }

    draw(ctx) {
      for (const r of this.ripples) {
        const alpha = (1 - r.life / r.maxLife) * 0.65;
        ctx.save();
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
        ctx.strokeStyle = r.color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
      }

      for (const p of this.particles) {
        const alpha = 1 - p.life / p.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  /* ------------------------------------------------------------------------
     6. KEY_STYLES (Color + distinct emblem shapes for accessibility)
     ------------------------------------------------------------------------ */
  const KEY_STYLES = {
    gold: {
      id: 'gold',
      code: 'g',
      gateCode: 'G',
      label: 'Gold',
      light: '#fae2a5',
      mid: '#d4a656',
      dark: '#7a551c',
      glow: 'rgba(212, 166, 86, 0.58)',
      symbol: 'circle',
      glyph: '●',
      teeth: [1, 0.65]
    },
    teal: {
      id: 'teal',
      code: 't',
      gateCode: 'T',
      label: 'Teal',
      light: '#a3f5eb',
      mid: '#37bfb2',
      dark: '#145e57',
      glow: 'rgba(55, 191, 178, 0.55)',
      symbol: 'diamond',
      glyph: '◆',
      teeth: [0.7, 1, 0.5]
    },
    coral: {
      id: 'coral',
      code: 'c',
      gateCode: 'C',
      label: 'Coral',
      light: '#ffbfb5',
      mid: '#e06155',
      dark: '#822820',
      glow: 'rgba(224, 97, 85, 0.55)',
      symbol: 'triangle',
      glyph: '▲',
      teeth: [1, 1]
    },
    violet: {
      id: 'violet',
      code: 'v',
      gateCode: 'V',
      label: 'Violet',
      light: '#d8c8ff',
      mid: '#9576eb',
      dark: '#4b3194',
      glow: 'rgba(149, 118, 235, 0.55)',
      symbol: 'square',
      glyph: '■',
      teeth: [0.55, 0.85, 1]
    }
  };

  const KEY_BY_CHAR = { g: 'gold', t: 'teal', c: 'coral', v: 'violet' };
  const GATE_BY_CHAR = { G: 'gold', T: 'teal', C: 'coral', V: 'violet' };

  /* ------------------------------------------------------------------------
     7. LEVELS (Structured Grid-Based Map System)
     Legend:
       # = Wall (solid)
       . = Pathway (walkable)
       P = Player spawn
       X = Vault Exit (unseals when all chamber gates are unlocked)
       g/t/c/v = Collectible Keys (Gold, Teal, Coral, Violet)
       G/T/C/V = Locked Color Gates (opened by matching key)
       B = Pushable Brass Crate
       ^ = Pressure Plate (opens '=' mechanical barriers while pressed)
       = = Mechanical Barrier (walkable when any '^' plate is active)
       H = Timed Ember Trap (safe when dim, active on crimson cycle)
       * = Electrified Shock Pillar (solid obstacle; zaps on contact)
     ------------------------------------------------------------------------ */
  const LEVELS = [
    {
      id: 'lvl-1',
      name: 'First Link (Tutorial)',
      par: 18,
      hint: 'Collect Gold, use the safe lower path or time the Ember Trap (H), then unlock Teal & EXIT.',
      keyDependencies: {
        teal: ['gold']
      },
      grid: [
        '###########',
        '#P..g#...X#',
        '#.##H#.#T##',
        '#....G.t..#',
        '#.###.#####',
        '#..*......#',
        '###########'
      ]
    },
    {
      id: 'lvl-2',
      name: 'Chamber of Seals',
      par: 60,
      hint: 'Collect Gold, push crate onto (^), time Ember Traps (H), avoid Shock Pillars (*), unlock Teal & Coral.',
      keyDependencies: {
        teal: ['gold'],
        coral: ['gold', 'teal']
      },
      grid: [
        '#############',
        '#P..#...#..X#',
        '#.#.#H#.#.#C#',
        '#g..B.^.=..T#',
        '#####.###H#.#',
        '#...G...#t..#',
        '#.###*#.#.#.#',
        '#c..#...#...#',
        '#############'
      ]
    },
    {
      id: 'lvl-3',
      name: 'Twin Seals',
      par: 28,
      hint: 'Collect the Gold Key first to unseal the Teal Key, then push the crate onto the plate.',
      keyDependencies: {
        teal: ['gold']
      },
      grid: [
        '###########',
        '#P..#..t..#',
        '#.#.#.###=#',
        '#g..B..^..#',
        '###.###.#.#',
        '#..G....T.#',
        '#...###..X#',
        '###########'
      ]
    },
    {
      id: 'lvl-4',
      name: 'Triad Vault',
      par: 38,
      hint: 'Follow the key seal order: Gold unlocks Teal, and Teal unseals Coral.',
      keyDependencies: {
        teal: ['gold'],
        coral: ['teal']
      },
      grid: [
        '############',
        '#P..#c....##',
        '#.#.#.#.#T##',
        '#g..B.^.=..#',
        '###.#.###.##',
        '#t.G..#...C#',
        '#...#...##X#',
        '############'
      ]
    },
    {
      id: 'lvl-5',
      name: 'Grand Cipher',
      par: 48,
      hint: 'Follow the relic seal order and use the brass crate switch to reach every chamber.',
      keyDependencies: {
        teal: ['gold'],
        violet: ['teal'],
        coral: ['violet']
      },
      grid: [
        '#############',
        '#P..#...#..X#',
        '#.#.#.#.#.#V#',
        '#g..B.^.=..C#',
        '###.#.###.#.#',
        '#t.G#...#c..#',
        '#.#.#.#.#.#.#',
        '#.....v..T..#',
        '#############'
      ]
    }
  ];

  /* ------------------------------------------------------------------------
     8. PuzzleEngine (Structured Grid State & Mechanics)
     ------------------------------------------------------------------------ */
  class PuzzleEngine {
    constructor(levels) {
      this.levels = levels;
      this.levelIndex = 0;
      this.level = levels[0];
      this.rows = 0;
      this.cols = 0;
      this.baseGrid = [];     // Static terrain: '#', '.', '^', '=', 'X', 'H'
      this.spawnTile = { r: 1, c: 1 };
      this.exitTile = { r: 1, c: 1 };
      this.plates = [];       // [{ r, c }]
      this.hazards = [];      // [{ r, c }]
      this.keysOnFloor = [];  // [{ uid, id, r, c, collected, used }]
      this.gates = [];        // [{ id, r, c, unlocked }]
      this.crates = [];       // [{ r, c, drawR, drawC }]
      this.collectedKeys = new Set();
      this.collectedKeyUids = new Set();
      this.activeKeyId = null;
      this.platesActive = false;
      this.plateBonusAwarded = false;
      this.levelScore = 0;
      this.moves = 0;
      this.lives = CONFIG.MAX_LIVES;
      this.history = [];
      this.completed = false;
      this.failed = false;
      this.loadLevel(0);
    }

    loadLevel(index) {
      this.levelIndex = Utils.clamp(index, 0, this.levels.length - 1);
      this.level = this.levels[this.levelIndex];
      const raw = this.level.grid;
      this.rows = raw.length;
      this.cols = raw[0].length;

      this.baseGrid = [];
      this.plates = [];
      this.hazards = [];
      this.keysOnFloor = [];
      this.gates = [];
      this.crates = [];
      this.collectedKeys = new Set();
      this.collectedKeyUids = new Set();
      this.activeKeyId = null;
      this.platesActive = false;
      this.plateBonusAwarded = false;
      this.levelScore = 0;
      this.moves = 0;
      this.lives = CONFIG.MAX_LIVES;
      this.history = [];
      this.completed = false;
      this.failed = false;

      let keySeq = 0;
      for (let r = 0; r < this.rows; r++) {
        const rowArr = [];
        for (let c = 0; c < this.cols; c++) {
          const ch = raw[r][c];
          if (ch === '#' || ch === '=' || ch === 'X' || ch === '^' || ch === 'H' || ch === '*') {
            rowArr.push(ch);
            if (ch === '^') this.plates.push({ r, c });
            if (ch === 'H') this.hazards.push({ r, c });
            if (ch === 'X') this.exitTile = { r, c };
          } else {
            rowArr.push('.');
            if (ch === 'P') {
              this.spawnTile = { r, c };
            } else if (KEY_BY_CHAR[ch]) {
              keySeq += 1;
              this.keysOnFloor.push({
                uid: `${this.level.id}-key-${keySeq}-${ch}`,
                id: KEY_BY_CHAR[ch],
                r,
                c,
                collected: false,
                used: false
              });
            } else if (GATE_BY_CHAR[ch]) {
              this.gates.push({ id: GATE_BY_CHAR[ch], r, c, unlocked: false, openAnim: 0 });
            } else if (ch === 'B') {
              this.crates.push({ r, c, drawR: r, drawC: c });
            }
          }
        }
        this.baseGrid.push(rowArr);
      }

      this.recomputePlates();
      return this.level;
    }

    restart() {
      return this.loadLevel(this.levelIndex);
    }

    _snapshot(playerTile) {
      return {
        playerTile: { ...playerTile },
        moves: this.moves,
        levelScore: this.levelScore,
        plateBonusAwarded: this.plateBonusAwarded,
        collectedKeys: Array.from(this.collectedKeys),
        collectedKeyUids: Array.from(this.collectedKeyUids),
        activeKeyId: this.activeKeyId,
        keysOnFloor: this.keysOnFloor.map((k) => ({ ...k })),
        gates: this.gates.map((g) => ({ ...g })),
        crates: this.crates.map((b) => ({ r: b.r, c: b.c }))
      };
    }

    pushHistory(playerTile) {
      this.history.push(this._snapshot(playerTile));
      if (this.history.length > 80) this.history.shift();
    }

    undo() {
      if (this.completed || this.history.length === 0) return null;
      const snap = this.history.pop();
      this.moves = snap.moves;
      this.levelScore = snap.levelScore || 0;
      this.plateBonusAwarded = Boolean(snap.plateBonusAwarded);
      this.collectedKeys = new Set(snap.collectedKeys);
      this.collectedKeyUids = new Set(snap.collectedKeyUids || []);
      this.activeKeyId = snap.activeKeyId;
      this.keysOnFloor = snap.keysOnFloor.map((k) => ({ ...k }));
      this.gates = snap.gates.map((g) => ({ ...g }));
      this.crates = snap.crates.map((b) => ({ r: b.r, c: b.c, drawR: b.r, drawC: b.c }));
      this.recomputePlates();
      return snap.playerTile;
    }

    loseLife() {
      this.lives = Math.max(0, this.lives - 1);
      if (this.lives <= 0) {
        this.failed = true;
      }
      return this.lives;
    }

    canUndo() {
      return !this.completed && !this.failed && this.history.length > 0;
    }

    recomputePlates(playerTile = null) {
      if (this.plates.length === 0) {
        this.platesActive = false;
        return { changed: false, active: false };
      }
      const prev = this.platesActive;
      let active = false;
      for (const p of this.plates) {
        if (this.crates.some((b) => b.r === p.r && b.c === p.c)) {
          active = true;
          break;
        }
        if (playerTile && playerTile.r === p.r && playerTile.c === p.c) {
          active = true;
          break;
        }
      }
      this.platesActive = active;
      return { changed: active !== prev, active };
    }

    getCrateAt(r, c) {
      return this.crates.find((b) => b.r === r && b.c === c) || null;
    }

    getGateAt(r, c) {
      return this.gates.find((g) => g.r === r && g.c === c) || null;
    }

    getKeyAt(r, c) {
      return this.keysOnFloor.find((k) => !k.collected && k.r === r && k.c === c) || null;
    }

    areAllDependenciesSatisfied() {
      const deps = this.level.keyDependencies || {};
      for (const [keyId, reqs] of Object.entries(deps)) {
        if (this.collectedKeys.has(keyId)) {
          for (const reqId of reqs) {
            if (!this.collectedKeys.has(reqId)) return false;
          }
        }
      }
      return true;
    }

    getRemainingObjectives() {
      const uncollectedKeys = this.keysOnFloor.filter((k) => !k.collected).length;
      const lockedGates = this.gates.filter((g) => !g.unlocked).length;
      return {
        uncollectedKeys,
        lockedGates,
        totalRemaining: uncollectedKeys + lockedGates
      };
    }

    validateExitObjectives() {
      const allKeysCollected = this.keysOnFloor.every((k) => k.collected);
      const allGatesUnlocked = this.gates.every((g) => g.unlocked);
      const depsValid = this.areAllDependenciesSatisfied();
      return allKeysCollected && allGatesUnlocked && depsValid;
    }

    isExitUnlocked() {
      return this.validateExitObjectives();
    }

    getHazardPhase(time) {
      // 3.4s cycle: 0..2.0s safe, 2.0..2.4s warning, 2.4..3.4s active
      const t = time % 3.4;
      if (t >= 2.4) return 'active';
      if (t >= 2.0) return 'warning';
      return 'safe';
    }

    isHazardTile(r, c) {
      return r >= 0 && r < this.rows && c >= 0 && c < this.cols && this.baseGrid[r][c] === 'H';
    }

    isTileSolid(r, c) {
      if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return true;
      const cell = this.baseGrid[r][c];
      if (cell === '#' || cell === '*') return true;
      if (cell === '=' && !this.platesActive) return true;
      if (cell === 'X' && !this.isExitUnlocked()) return true;
      if (this.getCrateAt(r, c)) return true;
      const gate = this.getGateAt(r, c);
      if (gate && !gate.unlocked) return true;
      return false;
    }

    canCrateOccupy(r, c) {
      if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return false;
      const cell = this.baseGrid[r][c];
      if (cell === '#' || cell === 'X' || cell === '*' || cell === 'H') return false;
      if (cell === '=' && !this.platesActive) return false;
      if (this.getCrateAt(r, c)) return false;
      const gate = this.getGateAt(r, c);
      if (gate && !gate.unlocked) return false;
      if (this.getKeyAt(r, c)) return false;
      return true;
    }

    tryPushCrate(crate, dr, dc, playerTile) {
      const nr = crate.r + dr;
      const nc = crate.c + dc;
      if (!this.canCrateOccupy(nr, nc)) {
        return { ok: false, blocked: true, crate };
      }
      this.pushHistory(playerTile);
      crate.r = nr;
      crate.c = nc;
      this.moves += 1;
      const plateState = this.recomputePlates(playerTile);
      let pointsEarned = 0;
      if (plateState.active && !this.plateBonusAwarded) {
        this.plateBonusAwarded = true;
        pointsEarned = CONFIG.SCORE.PLATE_ACTIVATE;
        this.levelScore += pointsEarned;
      }
      return { ok: true, plateChanged: plateState.changed, plateActive: plateState.active, pointsEarned, crate };
    }

    tryUnlockGate(gate, playerTile) {
      if (gate.unlocked) return { ok: false };
      const missingPrereqs = this.getMissingPrerequisites(gate.id);
      if (missingPrereqs.length > 0) {
        return {
          ok: false,
          reason: 'missing_prereq',
          missingKeyId: gate.id,
          missingPrereqs
        };
      }
      if (!this.collectedKeys.has(gate.id)) {
        return {
          ok: false,
          reason: 'missing_key',
          missingKeyId: gate.id,
          missingPrereqs: []
        };
      }
      this.pushHistory(playerTile);
      gate.unlocked = true;
      this.moves += 1;
      this.levelScore += CONFIG.SCORE.GATE_UNLOCK;
      const keyObj = this.keysOnFloor.find((k) => k.id === gate.id && k.collected && !k.used);
      if (keyObj) keyObj.used = true;
      if (this.activeKeyId === gate.id) {
        this.activeKeyId = null;
      }
      return { ok: true, gateId: gate.id, pointsEarned: CONFIG.SCORE.GATE_UNLOCK, exitUnlocked: this.isExitUnlocked() };
    }

    getMissingPrerequisites(keyId) {
      const deps = (this.level.keyDependencies && this.level.keyDependencies[keyId]) || [];
      return deps.filter((reqId) => !this.collectedKeys.has(reqId));
    }

    getKeyAccessState(keyObj) {
      if (keyObj.used) return 'used';
      if (keyObj.collected) return 'collected';
      return this.getMissingPrerequisites(keyObj.id).length > 0 ? 'locked' : 'available';
    }

    getKeyOrderChain() {
      const deps = this.level.keyDependencies || {};
      const keys = this.keysOnFloor.map((k) => k.id);
      if (Object.keys(deps).length === 0 || keys.length < 2) return [];
      // Topological sort of key IDs for clean order display
      const ordered = [];
      const visited = new Set();
      const visit = (id) => {
        if (visited.has(id)) return;
        visited.add(id);
        for (const req of deps[id] || []) {
          if (keys.includes(req)) visit(req);
        }
        ordered.push(id);
      };
      keys.forEach(visit);
      return ordered;
    }

    collectKeyAt(r, c, playerTile) {
      const keyObj = this.getKeyAt(r, c);
      if (!keyObj || keyObj.collected || this.collectedKeyUids.has(keyObj.uid)) {
        return null;
      }
      const missing = this.getMissingPrerequisites(keyObj.id);
      if (missing.length > 0) {
        return { blocked: true, keyObj, missing };
      }
      this.pushHistory(playerTile);
      keyObj.collected = true;
      this.collectedKeyUids.add(keyObj.uid);
      this.collectedKeys.add(keyObj.id);
      this.activeKeyId = keyObj.id;
      this.levelScore += CONFIG.SCORE.KEY_COLLECT;
      return { blocked: false, keyObj, pointsEarned: CONFIG.SCORE.KEY_COLLECT };
    }

    getMatchProgress() {
      const keysCollected = this.collectedKeyUids.size;
      const totalKeys = this.keysOnFloor.length;
      const gatesUnlocked = this.gates.filter((g) => g.unlocked).length;
      const totalGates = this.gates.length;
      return {
        matched: keysCollected + gatesUnlocked,
        totalTargets: totalKeys + totalGates,
        keysCollected,
        totalKeys,
        gatesUnlocked,
        totalGates
      };
    }
  }

  /* ------------------------------------------------------------------------
     9. PlayerCharacter (Smooth WASD / Arrow Movement & AABB Tile Collision)
     ------------------------------------------------------------------------ */
  class PlayerCharacter {
    constructor() {
      this.x = 0;
      this.y = 0;
      this.vx = 0;
      this.vy = 0;
      this.radius = 14;
      this.facingX = 0;
      this.facingY = 1;
      this.walkPhase = 0;
      this.idlePhase = 0;
      this.isMoving = false;
      this.pushCooldown = 0;
      this.bumpCooldown = 0;
      this.lastTile = { r: 0, c: 0 };
      this.lastSafeTile = { r: 0, c: 0 };
      this.initialized = false;
    }

    spawnAtTile(r, c, layout) {
      this.radius = layout.tileSize * 0.31;
      this.x = layout.originX + (c + 0.5) * layout.tileSize;
      this.y = layout.originY + (r + 0.5) * layout.tileSize;
      this.vx = 0;
      this.vy = 0;
      this.facingX = 0;
      this.facingY = 1;
      this.isMoving = false;
      this.pushCooldown = 0;
      this.bumpCooldown = 0;
      this.lastTile = { r, c };
      this.lastSafeTile = { r, c };
      this.initialized = true;
    }

    getTile(layout) {
      const c = Utils.clamp(Math.floor((this.x - layout.originX) / layout.tileSize), 0, layout.cols - 1);
      const r = Utils.clamp(Math.floor((this.y - layout.originY) / layout.tileSize), 0, layout.rows - 1);
      return { r, c };
    }

    update(dt, inputVec, layout, engine, callbacks) {
      if (!this.initialized) return;
      this.radius = layout.tileSize * 0.31;
      const moveSpeed = layout.tileSize * 4.35;

      if (this.pushCooldown > 0) this.pushCooldown -= dt;
      if (this.bumpCooldown > 0) this.bumpCooldown -= dt;

      let ix = inputVec.x;
      let iy = inputVec.y;
      const mag = Math.hypot(ix, iy);
      if (mag > 0) {
        ix /= mag;
        iy /= mag;
      }

      const smoothing = 1 - Math.exp(-16 * dt);
      this.vx = Utils.lerp(this.vx, ix * moveSpeed, smoothing);
      this.vy = Utils.lerp(this.vy, iy * moveSpeed, smoothing);

      if (Math.hypot(this.vx, this.vy) < 2 && mag === 0) {
        this.vx = 0;
        this.vy = 0;
      }

      // Sub-step movement on X then Y for crisp, glitch-free corner sliding
      const dx = this.vx * dt;
      const dy = this.vy * dt;

      this.x += dx;
      this._resolveTileCollisions(layout, engine);

      this.y += dy;
      this._resolveTileCollisions(layout, engine);

      // Clamp strictly within the playable grid bounds
      const minX = layout.originX + this.radius;
      const maxX = layout.originX + layout.cols * layout.tileSize - this.radius;
      const minY = layout.originY + this.radius;
      const maxY = layout.originY + layout.rows * layout.tileSize - this.radius;
      this.x = Utils.clamp(this.x, minX, maxX);
      this.y = Utils.clamp(this.y, minY, maxY);

      // Handle intentional interactions when pushing against adjacent tiles
      const curTile = this.getTile(layout);
      if (mag > 0 && this.pushCooldown <= 0) {
        const dirR = Math.abs(iy) >= Math.abs(ix) ? Math.sign(iy) : 0;
        const dirC = Math.abs(ix) > Math.abs(iy) ? Math.sign(ix) : 0;
        const targetR = curTile.r + dirR;
        const targetC = curTile.c + dirC;

        const targetCenterX = layout.originX + (targetC + 0.5) * layout.tileSize;
        const targetCenterY = layout.originY + (targetR + 0.5) * layout.tileSize;
        const touchingDist = layout.tileSize * 0.5 + this.radius + 5;

        if (Utils.dist(this.x, this.y, targetCenterX, targetCenterY) <= touchingDist) {
          const crate = engine.getCrateAt(targetR, targetC);
          if (crate) {
            const pushed = engine.tryPushCrate(crate, dirR, dirC, curTile);
            if (pushed && pushed.ok) {
              this.pushCooldown = CONFIG.PUSH_COOLDOWN;
              callbacks.onCratePushed(pushed);
            } else if (pushed && pushed.blocked && this.bumpCooldown <= 0) {
              this.bumpCooldown = 0.85;
              callbacks.onCrateBlocked(targetR, targetC);
            }
          } else {
            const gate = engine.getGateAt(targetR, targetC);
            if (gate && !gate.unlocked) {
              const unlocked = engine.tryUnlockGate(gate, curTile);
              if (unlocked.ok) {
                this.pushCooldown = CONFIG.PUSH_COOLDOWN;
                callbacks.onGateUnlocked(gate, unlocked.exitUnlocked);
              } else if (unlocked.missingKeyId && this.bumpCooldown <= 0) {
                this.bumpCooldown = 0.85;
                callbacks.onGateLocked(unlocked, targetR, targetC);
              }
            } else if (
              targetR >= 0 && targetR < engine.rows &&
              targetC >= 0 && targetC < engine.cols &&
              engine.baseGrid[targetR][targetC] === '*' &&
              this.bumpCooldown <= 0
            ) {
              this.bumpCooldown = 0.85;
              callbacks.onShockPillarHit(targetR, targetC);
            } else if (
              targetR >= 0 && targetR < engine.rows &&
              targetC >= 0 && targetC < engine.cols &&
              engine.baseGrid[targetR][targetC] === '=' &&
              !engine.platesActive &&
              this.bumpCooldown <= 0
            ) {
              this.bumpCooldown = 0.85;
              callbacks.onBarrierLocked(targetR, targetC);
            } else if (
              targetR === engine.exitTile.r &&
              targetC === engine.exitTile.c &&
              !engine.isExitUnlocked() &&
              this.bumpCooldown <= 0
            ) {
              this.bumpCooldown = 0.9;
              callbacks.onExitSealed(targetR, targetC);
            }
          }
        }
      }

      // Check proximity pickup for any uncollected key on the floor
      for (const k of engine.keysOnFloor) {
        if (k.collected) continue;
        const kx = layout.originX + (k.c + 0.5) * layout.tileSize;
        const ky = layout.originY + (k.r + 0.5) * layout.tileSize;
        if (Utils.dist(this.x, this.y, kx, ky) <= this.radius + layout.tileSize * 0.28) {
          callbacks.onKeyTouch(k.r, k.c);
        }
      }

      // Check tile-entry events (step count, pressure plates, exit)
      const nowTile = this.getTile(layout);
      if (nowTile.r !== this.lastTile.r || nowTile.c !== this.lastTile.c) {
        this.lastTile = nowTile;
        callbacks.onTileStep(nowTile);
      }

      const speedNow = Math.hypot(this.vx, this.vy);
      this.isMoving = speedNow > 12;

      if (mag > 0) {
        const turnSmooth = 1 - Math.exp(-15 * dt);
        this.facingX = Utils.lerp(this.facingX, ix, turnSmooth);
        this.facingY = Utils.lerp(this.facingY, iy, turnSmooth);
        const fLen = Math.hypot(this.facingX, this.facingY) || 1;
        this.facingX /= fLen;
        this.facingY /= fLen;
      }

      if (this.isMoving) {
        this.walkPhase += dt * (speedNow / moveSpeed) * 11;
      } else {
        this.idlePhase += dt * 3.1;
      }
    }

    _resolveTileCollisions(layout, engine) {
      const ts = layout.tileSize;
      const minC = Math.max(0, Math.floor((this.x - this.radius - layout.originX) / ts));
      const maxC = Math.min(layout.cols - 1, Math.floor((this.x + this.radius - layout.originX) / ts));
      const minR = Math.max(0, Math.floor((this.y - this.radius - layout.originY) / ts));
      const maxR = Math.min(layout.rows - 1, Math.floor((this.y + this.radius - layout.originY) / ts));

      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          if (!engine.isTileSolid(r, c)) continue;

          const rx = layout.originX + c * ts;
          const ry = layout.originY + r * ts;
          const closestX = Utils.clamp(this.x, rx, rx + ts);
          const closestY = Utils.clamp(this.y, ry, ry + ts);
          const dx = this.x - closestX;
          const dy = this.y - closestY;
          const distSq = dx * dx + dy * dy;

          if (distSq < this.radius * this.radius) {
            const d = Math.sqrt(distSq);
            if (d > 0.0001) {
              const overlap = this.radius - d;
              this.x += (dx / d) * overlap;
              this.y += (dy / d) * overlap;
            } else {
              // Fallback push out along nearest edge
              const leftPen = this.x - rx;
              const rightPen = rx + ts - this.x;
              const topPen = this.y - ry;
              const botPen = ry + ts - this.y;
              const minPen = Math.min(leftPen, rightPen, topPen, botPen);
              if (minPen === leftPen) this.x = rx - this.radius;
              else if (minPen === rightPen) this.x = rx + ts + this.radius;
              else if (minPen === topPen) this.y = ry - this.radius;
              else this.y = ry + ts + this.radius;
            }
          }
        }
      }
    }
  }

  /* ------------------------------------------------------------------------
     10. Renderer (High-DPI Canvas 2D Grid Environment)
     ------------------------------------------------------------------------ */
  class Renderer {
    constructor(canvas, particles) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.particles = particles;
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.time = 0;
      this.layout = { originX: 0, originY: 0, tileSize: 48, cols: 9, rows: 7 };
      this.tileFeedback = new Map(); // "r,c" -> { timer, duration }
      this.exitOpenAnim = 0;
      this.ambientRings = this._createAmbientRings();
      this.ambientMotes = this._createAmbientMotes();
      this.floatingKeys = this._createFloatingKeys();
    }

    _createAmbientRings() {
      return Array.from({ length: 6 }, (_, i) => ({
        x: 0.12 + ((i * 0.19) % 0.78),
        y: 0.15 + ((i * 0.27) % 0.7),
        radius: 22 + (i % 3) * 18,
        speed: 0.003 + (i % 4) * 0.0015,
        phase: i * 1.1,
        alpha: 0.035 + (i % 3) * 0.015
      }));
    }

    _createAmbientMotes() {
      return Array.from({ length: 28 }, () => ({
        x: Math.random(),
        y: Math.random(),
        r: 0.9 + Math.random() * 1.8,
        vx: (Math.random() - 0.5) * 0.007,
        vy: -0.005 - Math.random() * 0.009,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.16 + Math.random() * 0.3
      }));
    }

    _createFloatingKeys() {
      const styleIds = Object.keys(KEY_STYLES);
      return Array.from({ length: 9 }, (_, i) => ({
        styleId: styleIds[i % styleIds.length],
        x: 0.08 + ((i * 0.115) % 0.86),
        y: 0.1 + ((i * 0.23) % 0.82),
        vx: (i % 2 === 0 ? 1 : -1) * (0.003 + (i % 3) * 0.0015),
        vy: -0.004 - (i % 4) * 0.0012,
        rot: (i * 0.7) % (Math.PI * 2),
        rotSpeed: (i % 2 === 0 ? 1 : -1) * (0.12 + (i % 3) * 0.05),
        scale: 0.52 + (i % 4) * 0.14,
        alpha: 0.12 + (i % 3) * 0.05,
        phase: i * 0.9
      }));
    }

    resize(width, height) {
      this.width = Math.max(1, width);
      this.height = Math.max(1, height);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    computeGridLayout(rows, cols) {
      const compact = this.width < 520 || this.height < 420;
      const padX = compact ? 14 : CONFIG.BOARD_PADDING;
      const padTop = compact ? 12 : 22;
      const padBottom = compact ? 16 : 52;
      const availW = Math.max(140, this.width - padX * 2);
      const availH = Math.max(140, this.height - padTop - padBottom);
      const tileSize = Math.floor(Utils.clamp(Math.min(availW / cols, availH / rows), 18, 66));
      const boardW = tileSize * cols;
      const boardH = tileSize * rows;

      this.layout = {
        originX: Math.round((this.width - boardW) / 2),
        originY: Math.round(padTop + (availH - boardH) / 2),
        tileSize,
        cols,
        rows
      };
      return this.layout;
    }

    triggerTileShake(r, c, duration = 0.28) {
      this.tileFeedback.set(`${r},${c}`, { timer: duration, duration });
    }

    _getTileShakeOffset(r, c) {
      const fb = this.tileFeedback.get(`${r},${c}`);
      if (!fb || fb.timer <= 0) return 0;
      const t = fb.timer / fb.duration;
      return Math.sin(t * Math.PI * 6) * 4 * t;
    }

    render(dt, state) {
      this.time += dt;
      for (const [key, fb] of this.tileFeedback.entries()) {
        fb.timer -= dt;
        if (fb.timer <= 0) this.tileFeedback.delete(key);
      }
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);

      if (state.particlesEnabled) {
        this._drawAmbientBackdrop(ctx, state.isMenuScreen);
      }

      const engine = state.engine;
      if (!engine) return;

      const layout = this.computeGridLayout(engine.rows, engine.cols);
      this._updateDoorTransitions(dt, engine, state.animationsEnabled);
      this._drawBoardFrame(ctx, layout);
      this._drawTiles(ctx, layout, engine, state.hazardTime);
      this._drawCrates(ctx, dt, layout, engine);
      this._drawCollectibleKeys(ctx, layout, engine);
      this.particles.draw(ctx);

      if (state.player && state.player.initialized && !state.isMenuScreen) {
        this._drawPlayer(ctx, state.player, engine.activeKeyId);
      }

      this._drawLightingOverlay(ctx, layout, state);
    }

    _drawLightingOverlay(ctx, layout, state) {
      const bw = layout.cols * layout.tileSize;
      const bh = layout.rows * layout.tileSize;
      const cx = layout.originX + bw * 0.5;
      const cy = layout.originY + bh * 0.5;

      // Subtle warm lantern pool centered on the player during gameplay
      if (state.player && state.player.initialized && !state.isMenuScreen) {
        const px = state.player.x;
        const py = state.player.y;
        const lantern = ctx.createRadialGradient(px, py, 8, px, py, layout.tileSize * 3.4);
        lantern.addColorStop(0, 'rgba(247, 217, 146, 0.09)');
        lantern.addColorStop(0.5, 'rgba(217, 122, 56, 0.03)');
        lantern.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = lantern;
        ctx.fillRect(layout.originX, layout.originY, bw, bh);
      }

      // Soft chamber edge vignette for depth
      const rad = Math.max(bw, bh) * 0.72;
      const vig = ctx.createRadialGradient(cx, cy, rad * 0.45, cx, cy, rad);
      vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(1, 'rgba(4, 6, 10, 0.28)');
      ctx.fillStyle = vig;
      ctx.fillRect(layout.originX, layout.originY, bw, bh);
    }

    _updateDoorTransitions(dt, engine, animationsEnabled = true) {
      const rate = animationsEnabled ? 1 - Math.exp(-9 * dt) : 1;
      for (const gate of engine.gates) {
        if (typeof gate.openAnim !== 'number') gate.openAnim = gate.unlocked ? 1 : 0;
        const target = gate.unlocked ? 1 : 0;
        gate.openAnim = Utils.lerp(gate.openAnim, target, rate);
        if (Math.abs(gate.openAnim - target) < 0.005) gate.openAnim = target;
      }
      const exitTarget = engine.isExitUnlocked() ? 1 : 0;
      this.exitOpenAnim = Utils.lerp(this.exitOpenAnim, exitTarget, rate);
      if (Math.abs(this.exitOpenAnim - exitTarget) < 0.005) this.exitOpenAnim = exitTarget;
    }

    _drawAmbientBackdrop(ctx, isMenuScreen = false) {
      ctx.save();
      for (const r of this.ambientRings) {
        const cx = ((r.x + Math.sin(this.time * r.speed * 10 + r.phase) * 0.025) % 1) * this.width;
        const cy = ((r.y + Math.cos(this.time * r.speed * 8 + r.phase) * 0.025) % 1) * this.height;
        ctx.beginPath();
        ctx.arc(cx, cy, r.radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(212, 166, 86, ${r.alpha})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const keyAlphaMult = isMenuScreen ? 1.35 : 0.32;
      for (const fk of this.floatingKeys) {
        const kx = (((fk.x + this.time * fk.vx) % 1.14) + 1.14) % 1.14 - 0.07;
        const ky = (((fk.y + this.time * fk.vy) % 1.14) + 1.14) % 1.14 - 0.07;
        const bobX = Math.sin(this.time * 0.9 + fk.phase) * 8;
        const angle = fk.rot + this.time * fk.rotSpeed;

        ctx.save();
        ctx.globalAlpha = fk.alpha * keyAlphaMult;
        this._drawKeyIcon(ctx, fk.styleId, kx * this.width + bobX, ky * this.height, 20 * fk.scale, angle, false);
        ctx.restore();
      }

      for (const m of this.ambientMotes) {
        const mx = (((m.x + this.time * m.vx) % 1) + 1) % 1 * this.width;
        const my = (((m.y + this.time * m.vy) % 1) + 1) % 1 * this.height;
        const flicker = 0.55 + 0.45 * Math.sin(this.time * 1.8 + m.phase);
        ctx.beginPath();
        ctx.arc(mx, my, m.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(247, 217, 146, ${m.alpha * flicker})`;
        ctx.fill();
      }
      ctx.restore();
    }

    _drawBoardFrame(ctx, layout) {
      const bw = layout.cols * layout.tileSize;
      const bh = layout.rows * layout.tileSize;
      const pad = 10;

      ctx.save();
      // Chamber drop shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
      this._roundRect(ctx, layout.originX - pad, layout.originY - pad + 6, bw + pad * 2, bh + pad * 2, 14);
      ctx.fill();

      // Brass outer bezel
      ctx.fillStyle = '#0a0e16';
      ctx.strokeStyle = 'rgba(212, 166, 86, 0.34)';
      ctx.lineWidth = 2;
      this._roundRect(ctx, layout.originX - pad, layout.originY - pad, bw + pad * 2, bh + pad * 2, 14);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    _drawTiles(ctx, layout, engine, hazardTime = 0) {
      const ts = layout.tileSize;
      const exitUnlocked = engine.isExitUnlocked();

      for (let r = 0; r < engine.rows; r++) {
        for (let c = 0; c < engine.cols; c++) {
          const x = layout.originX + c * ts;
          const y = layout.originY + r * ts;
          const cell = engine.baseGrid[r][c];

          if (cell === '#') {
            this._drawWallTile(ctx, x, y, ts);
            continue;
          }

          // Walkable slate pathway
          this._drawFloorTile(ctx, x, y, ts, (r + c) % 2 === 0);

          if (cell === '^') {
            this._drawPressurePlate(ctx, x, y, ts, engine.platesActive);
          } else if (cell === 'H') {
            const phase = engine.getHazardPhase(hazardTime);
            this._drawHazardTile(ctx, x, y, ts, phase);
          } else if (cell === '*') {
            const shake = this._getTileShakeOffset(r, c);
            this._drawShockPillar(ctx, x + shake, y, ts, shake !== 0);
          } else if (cell === '=') {
            const shake = this._getTileShakeOffset(r, c);
            this._drawMechanicalBarrier(ctx, x + shake, y, ts, engine.platesActive, shake !== 0);
          } else if (cell === 'X') {
            const shake = this._getTileShakeOffset(r, c);
            this._drawExitTile(ctx, x + shake, y, ts, exitUnlocked);
          }

          const gate = engine.getGateAt(r, c);
          if (gate) {
            const shake = this._getTileShakeOffset(r, c);
            const hasKey = engine.collectedKeys.has(gate.id);
            this._drawGateTile(ctx, x + shake, y, ts, gate, hasKey, shake !== 0);
          }
        }
      }
    }

    _drawFloorTile(ctx, x, y, ts, alt) {
      ctx.fillStyle = alt ? '#141c2b' : '#101724';
      ctx.fillRect(x, y, ts, ts);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, ts - 1, ts - 1);

      // Subtle inner flagstone bevel
      ctx.fillStyle = alt ? 'rgba(247, 217, 146, 0.018)' : 'rgba(0, 0, 0, 0.08)';
      ctx.fillRect(x + 3, y + 3, ts - 6, ts - 6);
    }

    _drawWallTile(ctx, x, y, ts) {
      const grad = ctx.createLinearGradient(x, y, x + ts, y + ts);
      grad.addColorStop(0, '#2a364c');
      grad.addColorStop(0.6, '#1c2435');
      grad.addColorStop(1, '#111622');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, ts, ts);

      // Chiseled 3D top highlight & bottom shadow
      ctx.fillStyle = 'rgba(247, 217, 146, 0.1)';
      ctx.fillRect(x + 1, y + 1, ts - 2, 3);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.fillRect(x + 1, y + ts - 4, ts - 2, 3);

      // Subtle masonry seam
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 3, y + ts * 0.5);
      ctx.lineTo(x + ts - 3, y + ts * 0.5);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(212, 166, 86, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 1.5, y + 1.5, ts - 3, ts - 3);
    }

    _drawPressurePlate(ctx, x, y, ts, active) {
      const cx = x + ts * 0.5;
      const cy = y + ts * 0.5;
      const r = ts * 0.34;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = active ? 'rgba(79, 209, 157, 0.25)' : 'rgba(212, 166, 86, 0.12)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = active ? '#4fd19d' : '#d4a656';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#4fd19d' : '#7a551c';
      ctx.fill();
      ctx.restore();
    }

    _drawHazardTile(ctx, x, y, ts, phase) {
      const cx = x + ts * 0.5;
      const cy = y + ts * 0.5;
      ctx.save();

      if (phase === 'active') {
        ctx.fillStyle = 'rgba(224, 97, 85, 0.34)';
        ctx.fillRect(x + 3, y + 3, ts - 6, ts - 6);
        ctx.strokeStyle = '#ff9a8f';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 4, y + 4, ts - 8, ts - 8);

        // Glowing ember diamond
        const s = ts * 0.24;
        ctx.fillStyle = '#ff6b57';
        ctx.shadowColor = 'rgba(224, 97, 85, 0.9)';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(cx, cy - s);
        ctx.lineTo(cx + s, cy);
        ctx.lineTo(cx, cy + s);
        ctx.lineTo(cx - s, cy);
        ctx.closePath();
        ctx.fill();
      } else if (phase === 'warning') {
        ctx.fillStyle = 'rgba(217, 122, 56, 0.24)';
        ctx.fillRect(x + 4, y + 4, ts - 8, ts - 8);
        ctx.strokeStyle = '#f7d992';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(x + 4, y + 4, ts - 8, ts - 8);
        ctx.setLineDash([]);
      } else {
        // Safe inactive grate
        ctx.strokeStyle = 'rgba(217, 122, 56, 0.24)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x + 5, y + 5, ts - 10, ts - 10);
      }
      ctx.restore();
    }

    _drawShockPillar(ctx, x, y, ts, flashing = false) {
      const cx = x + ts * 0.5;
      const cy = y + ts * 0.5;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 7.5);
      ctx.save();

      // Electric aura
      const aura = ctx.createRadialGradient(cx, cy, 3, cx, cy, ts * 0.56);
      aura.addColorStop(0, flashing ? 'rgba(255, 160, 140, 0.5)' : 'rgba(149, 118, 235, 0.36)');
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = aura;
      ctx.fillRect(x - 4, y - 4, ts + 8, ts + 8);

      // Base pedestal
      const grad = ctx.createLinearGradient(x, y, x + ts, y + ts);
      grad.addColorStop(0, '#2a224a');
      grad.addColorStop(1, '#120f21');
      ctx.fillStyle = grad;
      this._roundRect(ctx, x + 5, y + 5, ts - 10, ts - 10, 8);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = flashing ? '#ffb3ab' : '#9576eb';
      ctx.stroke();

      // Electrified core & lightning arc
      ctx.beginPath();
      ctx.arc(cx, cy, ts * (0.16 + pulse * 0.04), 0, Math.PI * 2);
      ctx.fillStyle = flashing ? '#ffbfb5' : '#d8c8ff';
      ctx.shadowColor = 'rgba(149, 118, 235, 0.9)';
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = '#d8c8ff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - ts * 0.24, cy - ts * 0.14);
      ctx.lineTo(cx - ts * 0.05, cy - ts * 0.04);
      ctx.lineTo(cx + ts * 0.06, cy + ts * 0.06);
      ctx.lineTo(cx + ts * 0.24, cy + ts * 0.14);
      ctx.stroke();
      ctx.restore();
    }

    _drawMechanicalBarrier(ctx, x, y, ts, open, flashing = false) {
      ctx.save();
      if (open) {
        // Retracted floor slots
        ctx.strokeStyle = 'rgba(79, 209, 157, 0.35)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(x + 5, y + 5, ts - 10, ts - 10);
        ctx.setLineDash([]);
      } else {
        // Solid iron laser/barricade
        ctx.fillStyle = flashing ? 'rgba(224, 97, 85, 0.36)' : 'rgba(224, 97, 85, 0.16)';
        ctx.fillRect(x + 3, y + 3, ts - 6, ts - 6);
        ctx.strokeStyle = flashing ? '#ffb3ab' : '#e06155';
        ctx.lineWidth = 2.4;
        for (let i = 1; i <= 3; i++) {
          const ly = y + (ts * i) / 4;
          ctx.beginPath();
          ctx.moveTo(x + 6, ly);
          ctx.lineTo(x + ts - 6, ly);
          ctx.stroke();
        }
        ctx.strokeRect(x + 4, y + 4, ts - 8, ts - 8);
      }
      ctx.restore();
    }

    _drawGateTile(ctx, x, y, ts, gate, hasMatchingKey = false, flashing = false) {
      const style = KEY_STYLES[gate.id];
      const cx = x + ts * 0.5;
      const cy = y + ts * 0.5;
      const openAmt = typeof gate.openAnim === 'number' ? gate.openAnim : (gate.unlocked ? 1 : 0);

      ctx.save();
      // Open archway floor trim
      ctx.strokeStyle = style.mid;
      ctx.globalAlpha = 0.25 + openAmt * 0.2;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 4, y + 4, ts - 8, ts - 8);
      ctx.globalAlpha = 1;

      if (openAmt >= 0.98) {
        ctx.restore();
        return;
      }

      // Subtle ready-to-unlock aura when player carries matching key
      if (!gate.unlocked && hasMatchingKey) {
        const pulse = 0.5 + 0.5 * Math.sin(this.time * 5.5);
        const aura = ctx.createRadialGradient(cx, cy, 4, cx, cy, ts * 0.68);
        aura.addColorStop(0, style.glow);
        aura.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = aura;
        ctx.globalAlpha = 0.55 + pulse * 0.35;
        ctx.fillRect(x - 6, y - 6, ts + 12, ts + 12);
        ctx.globalAlpha = 1;
      }

      // Sliding double-door panels that retract smoothly outward on unlock
      const innerX = x + 3;
      const innerY = y + 3;
      const innerW = ts - 6;
      const innerH = ts - 6;
      const halfW = innerW * 0.5 * (1 - openAmt);

      const grad = ctx.createLinearGradient(x, y, x + ts, y + ts);
      grad.addColorStop(0, flashing ? '#5c1f1a' : style.dark);
      grad.addColorStop(1, '#0d121c');

      ctx.beginPath();
      ctx.rect(innerX, innerY, innerW, innerH);
      ctx.clip();

      ctx.fillStyle = grad;
      ctx.strokeStyle = flashing ? '#ffb3ab' : hasMatchingKey ? style.light : style.mid;
      ctx.lineWidth = hasMatchingKey ? 2.6 : 2.2;

      // Left door leaf
      ctx.fillRect(innerX, innerY, halfW, innerH);
      ctx.strokeRect(innerX, innerY, halfW, innerH);
      // Right door leaf
      ctx.fillRect(innerX + innerW - halfW, innerY, halfW, innerH);
      ctx.strokeRect(innerX + innerW - halfW, innerY, halfW, innerH);

      // Emblem lock sigil fades/scales out as doors part
      if (openAmt < 0.7) {
        ctx.globalAlpha = 1 - openAmt / 0.7;
        this._drawSymbol(ctx, style.symbol, cx, cy, ts * 0.2 * (1 - openAmt * 0.4), style.light);
      }
      ctx.restore();
    }

    _drawExitTile(ctx, x, y, ts, unlocked) {
      const cx = x + ts * 0.5;
      const cy = y + ts * 0.5;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 4.5);
      const openAmt = this.exitOpenAnim;

      ctx.save();
      if (openAmt > 0.05) {
        const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, ts * (0.45 + openAmt * 0.25));
        glow.addColorStop(0, `rgba(79, 209, 157, ${0.48 * openAmt})`);
        glow.addColorStop(1, 'rgba(79, 209, 157, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(x - 6, y - 6, ts + 12, ts + 12);
      }

      ctx.fillStyle = unlocked ? 'rgba(79, 209, 157, 0.18)' : 'rgba(224, 97, 85, 0.12)';
      this._roundRect(ctx, x + 4, y + 4, ts - 8, ts - 8, 8);
      ctx.fill();

      ctx.lineWidth = unlocked ? 2.5 + pulse : 2;
      ctx.strokeStyle = unlocked ? '#4fd19d' : '#d4a656';
      ctx.stroke();

      // Portal arch icon
      ctx.beginPath();
      ctx.arc(cx, cy - ts * 0.02, ts * 0.2, Math.PI, 0);
      ctx.lineTo(cx + ts * 0.2, cy + ts * 0.16);
      ctx.lineTo(cx - ts * 0.2, cy + ts * 0.16);
      ctx.closePath();
      ctx.fillStyle = unlocked ? '#4fd19d' : 'rgba(212, 166, 86, 0.45)';
      ctx.fill();

      // Retracting brass shutters over sealed exit portal
      if (openAmt < 0.96) {
        const shutterW = ts * 0.2 * (1 - openAmt);
        ctx.fillStyle = 'rgba(18, 24, 36, 0.85)';
        ctx.fillRect(cx - ts * 0.2, cy - ts * 0.12, shutterW, ts * 0.28);
        ctx.fillRect(cx + ts * 0.2 - shutterW, cy - ts * 0.12, shutterW, ts * 0.28);
      }

      // Clear EXIT label
      ctx.font = `800 ${Math.max(8, Math.round(ts * 0.17))}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = unlocked ? '#aef7da' : '#e8c987';
      ctx.fillText('EXIT', cx, cy + ts * 0.31);
      ctx.restore();
    }

    _drawCrates(ctx, dt, layout, engine) {
      const ts = layout.tileSize;
      const speed = 1 - Math.exp(-18 * dt);

      for (const crate of engine.crates) {
        crate.drawR = Utils.lerp(crate.drawR, crate.r, speed);
        crate.drawC = Utils.lerp(crate.drawC, crate.c, speed);

        const shake = this._getTileShakeOffset(crate.r, crate.c);
        const x = layout.originX + crate.drawC * ts + 4 + shake;
        const y = layout.originY + crate.drawR * ts + 4;
        const s = ts - 8;

        ctx.save();
        // Ground shadow
        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        this._roundRect(ctx, x, y + 3, s, s, 6);
        ctx.fill();

        const grad = ctx.createLinearGradient(x, y, x + s, y + s);
        grad.addColorStop(0, '#d6a449');
        grad.addColorStop(0.55, '#8c6220');
        grad.addColorStop(1, '#4c320b');

        ctx.fillStyle = grad;
        this._roundRect(ctx, x, y, s, s, 6);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#fae2a5';
        ctx.stroke();

        // Cross-brace & brass corner rivets
        ctx.strokeStyle = 'rgba(20, 14, 5, 0.55)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x + 5, y + 5);
        ctx.lineTo(x + s - 5, y + s - 5);
        ctx.moveTo(x + s - 5, y + 5);
        ctx.lineTo(x + 5, y + s - 5);
        ctx.stroke();

        ctx.fillStyle = '#fae2a5';
        const inset = 5;
        [[x + inset, y + inset], [x + s - inset, y + inset], [x + inset, y + s - inset], [x + s - inset, y + s - inset]].forEach(([rx, ry]) => {
          ctx.beginPath();
          ctx.arc(rx, ry, 1.5, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }
    }

    _drawCollectibleKeys(ctx, layout, engine) {
      const ts = layout.tileSize;
      const bob = Math.sin(this.time * 3.8) * 3;

      for (const k of engine.keysOnFloor) {
        if (k.collected) continue;
        const missing = engine.getMissingPrerequisites(k.id);
        const isLocked = missing.length > 0;
        const shake = this._getTileShakeOffset(k.r, k.c);
        const cx = layout.originX + (k.c + 0.5) * ts + shake;
        const cy = layout.originY + (k.r + 0.5) * ts + (isLocked ? 0 : bob);
        const style = KEY_STYLES[k.id];

        ctx.save();
        if (isLocked) {
          // Frosted containment seal around locked key
          ctx.beginPath();
          ctx.arc(cx, cy, ts * 0.36, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(10, 14, 22, 0.72)';
          ctx.fill();
          ctx.lineWidth = 1.8;
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = 'rgba(224, 97, 85, 0.75)';
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.globalAlpha = 0.42;
          this._drawKeyIcon(ctx, k.id, cx, cy, ts * 0.28, -0.35, false);
          ctx.globalAlpha = 1;

          // Prerequisite color dot(s) on top rim of seal
          missing.forEach((reqId, idx) => {
            const reqStyle = KEY_STYLES[reqId];
            if (!reqStyle) return;
            const offset = (idx - (missing.length - 1) / 2) * 10;
            ctx.beginPath();
            ctx.arc(cx + offset, cy - ts * 0.34, 4.2, 0, Math.PI * 2);
            ctx.fillStyle = reqStyle.light;
            ctx.fill();
            ctx.lineWidth = 1.4;
            ctx.strokeStyle = '#090c12';
            ctx.stroke();
          });
        } else {
          const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, ts * 0.48);
          glow.addColorStop(0, style.glow);
          glow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(cx, cy, ts * 0.48, 0, Math.PI * 2);
          ctx.fill();

          this._drawKeyIcon(ctx, k.id, cx, cy, ts * 0.34, -0.35 + Math.sin(this.time * 2) * 0.08, true);
        }
        ctx.restore();
      }
    }

    _drawKeyIcon(ctx, keyId, x, y, r, angle, withGlow) {
      const style = KEY_STYLES[keyId];
      if (!style) return;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);

      const grad = ctx.createLinearGradient(-r * 0.8, -r * 0.6, r * 0.9, r * 0.6);
      grad.addColorStop(0, style.light);
      grad.addColorStop(0.5, style.mid);
      grad.addColorStop(1, style.dark);

      this._traceKeyShape(ctx, r, style);
      ctx.fillStyle = grad;
      if (withGlow) {
        ctx.shadowColor = style.glow;
        ctx.shadowBlur = 8;
      }
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(12, 16, 24, 0.7)';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(-r * 0.46, 0, r * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = '#0f1520';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.stroke();

      // Ornate collar ring & blade specular highlight
      ctx.fillStyle = style.light;
      ctx.fillRect(r * 0.04, -r * 0.22, r * 0.1, r * 0.44);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.fillRect(r * 0.18, -r * 0.09, r * 0.84, r * 0.07);

      this._drawSymbol(ctx, style.symbol, -r * 0.46, 0, r * 0.17, style.light);
      ctx.restore();
    }

    _traceKeyShape(ctx, r, style) {
      const bowX = -r * 0.46;
      const bowR = r * 0.62;
      const bladeStart = bowX + bowR * 0.72;
      const bladeEnd = r * 1.12;
      const bladeHalfH = r * 0.16;

      ctx.beginPath();
      ctx.arc(bowX, 0, bowR, 0, Math.PI * 2);
      ctx.rect(bladeStart, -bladeHalfH, bladeEnd - bladeStart, bladeHalfH * 2);

      const toothCount = style.teeth.length;
      const toothSpan = (bladeEnd - bladeStart) * 0.58;
      const toothStart = bladeEnd - toothSpan - r * 0.04;
      const toothW = (toothSpan / toothCount) * 0.62;
      for (let i = 0; i < toothCount; i++) {
        const tx = toothStart + (i * toothSpan) / toothCount;
        const th = r * 0.35 * style.teeth[i];
        ctx.rect(tx, bladeHalfH - 1, toothW, th);
      }
    }

    _drawSymbol(ctx, symbol, x, y, size, color) {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = color;
      ctx.beginPath();
      if (symbol === 'circle') {
        ctx.arc(0, 0, size, 0, Math.PI * 2);
      } else if (symbol === 'diamond') {
        ctx.moveTo(0, -size * 1.15);
        ctx.lineTo(size * 1.05, 0);
        ctx.lineTo(0, size * 1.15);
        ctx.lineTo(-size * 1.05, 0);
        ctx.closePath();
      } else if (symbol === 'triangle') {
        ctx.moveTo(0, -size * 1.1);
        ctx.lineTo(size * 1.05, size * 0.85);
        ctx.lineTo(-size * 1.05, size * 0.85);
        ctx.closePath();
      } else if (symbol === 'square') {
        const s = size * 0.88;
        ctx.rect(-s, -s, s * 2, s * 2);
      }
      ctx.fill();
      ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }

    _drawPlayer(ctx, player, heldKeyId) {
      const r = player.radius;
      const bob = player.isMoving
        ? Math.abs(Math.sin(player.walkPhase)) * -3.2
        : Math.sin(player.idlePhase) * 1.6;
      const leanX = player.isMoving ? player.facingX * 2 : 0;
      const leanY = player.isMoving ? player.facingY * 1.4 : 0;

      ctx.save();
      ctx.translate(player.x, player.y);

      const aura = ctx.createRadialGradient(0, 2, 2, 0, 2, r * 2.4);
      aura.addColorStop(0, 'rgba(247, 217, 146, 0.24)');
      aura.addColorStop(1, 'rgba(247, 217, 146, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 2, r * 2.4, 0, Math.PI * 2);
      ctx.fill();

      const shadowScale = 1 - Math.abs(bob) * 0.03;
      ctx.beginPath();
      ctx.ellipse(0, r * 0.85, r * 0.86 * shadowScale, r * 0.36 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
      ctx.fill();

      ctx.translate(leanX, bob + leanY);

      const faceAngle = Math.atan2(player.facingY, player.facingX);
      ctx.save();
      ctx.rotate(faceAngle);
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, -0.55, 0.55);
      ctx.strokeStyle = 'rgba(247, 217, 146, 0.5)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      const cloakGrad = ctx.createLinearGradient(-r, -r, r, r);
      cloakGrad.addColorStop(0, '#2a4d5c');
      cloakGrad.addColorStop(0.55, '#172b38');
      cloakGrad.addColorStop(1, '#0d1721');

      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = cloakGrad;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#d4a656';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, -r * 0.06, r * 0.68, 0, Math.PI * 2);
      ctx.fillStyle = '#0c121b';
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = 'rgba(247, 217, 146, 0.42)';
      ctx.stroke();

      const eyeOffsetX = player.facingX * (r * 0.28);
      const eyeOffsetY = player.facingY * (r * 0.24) - r * 0.04;
      const perpX = -player.facingY * (r * 0.2);
      const perpY = player.facingX * (r * 0.2);

      ctx.fillStyle = '#fae2a5';
      ctx.shadowColor = 'rgba(247, 217, 146, 0.85)';
      ctx.shadowBlur = 7;

      ctx.beginPath();
      ctx.arc(eyeOffsetX + perpX, eyeOffsetY + perpY, r * 0.13, 0, Math.PI * 2);
      ctx.arc(eyeOffsetX - perpX, eyeOffsetY - perpY, r * 0.13, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      if (heldKeyId && KEY_STYLES[heldKeyId]) {
        const style = KEY_STYLES[heldKeyId];
        ctx.beginPath();
        ctx.arc(r * 0.72, -r * 0.62, r * 0.3, 0, Math.PI * 2);
        ctx.fillStyle = style.light;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0c121b';
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------------
     11. InputHandler (WASD / Arrow Keys + Touch/Pointer Directional Support)
     ------------------------------------------------------------------------ */
  class InputHandler {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.cb = callbacks;
      this.keysDown = new Set();
      this.touchDirs = new Set();
      this.pointerDir = null;
      this.activePointerId = null;
      this.controlScheme = 'both';

      this._onPointerDown = this._onPointerDown.bind(this);
      this._onPointerMove = this._onPointerMove.bind(this);
      this._onPointerUp = this._onPointerUp.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
      this._onKeyUp = this._onKeyUp.bind(this);
      this._onBlur = this._onBlur.bind(this);

      canvas.addEventListener('pointerdown', this._onPointerDown);
      window.addEventListener('pointermove', this._onPointerMove);
      window.addEventListener('pointerup', this._onPointerUp);
      window.addEventListener('pointercancel', this._onPointerUp);
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('blur', this._onBlur);
      this._bindTouchDpad();
    }

    _bindTouchDpad() {
      const dpad = document.getElementById('touchControls');
      if (!dpad) return;
      const buttons = dpad.querySelectorAll('.dpad-btn[data-dir]');
      buttons.forEach((btn) => {
        const dir = btn.dataset.dir;
        const press = (ev) => {
          ev.preventDefault();
          this.touchDirs.add(dir);
          btn.classList.add('is-pressed');
          this.cb.onPointerStart();
        };
        const release = (ev) => {
          if (ev) ev.preventDefault();
          this.touchDirs.delete(dir);
          btn.classList.remove('is-pressed');
        };
        btn.addEventListener('pointerdown', press);
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
        btn.addEventListener('pointerleave', release);
      });
    }

    _getCanvasPoint(ev) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }

    _onPointerDown(ev) {
      if (this.activePointerId !== null) return;
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      this.activePointerId = ev.pointerId;
      this.pointerDir = this._getCanvasPoint(ev);
      this.cb.onPointerStart();
    }

    _onPointerMove(ev) {
      if (this.activePointerId === ev.pointerId) {
        this.pointerDir = this._getCanvasPoint(ev);
      }
    }

    _onPointerUp(ev) {
      if (this.activePointerId !== ev.pointerId) return;
      this.activePointerId = null;
      this.pointerDir = null;
    }

    _onKeyDown(ev) {
      const key = ev.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
        if (this.cb.shouldPreventDefault && this.cb.shouldPreventDefault(key)) {
          ev.preventDefault();
        }
      }
      this.keysDown.add(key);
      if (ev.repeat) return;
      this.cb.onKeyDown(key, ev);
    }

    _onKeyUp(ev) {
      this.keysDown.delete(ev.key.toLowerCase());
    }

    _onBlur() {
      this.keysDown.clear();
      this.pointerDir = null;
      this.activePointerId = null;
    }

    setControlScheme(scheme) {
      this.controlScheme = scheme;
    }

    clearHeldKeys() {
      this.keysDown.clear();
      this.touchDirs.clear();
      this.pointerDir = null;
      this.activePointerId = null;
      document.querySelectorAll('.dpad-btn.is-pressed').forEach((b) => b.classList.remove('is-pressed'));
    }

    getMovementVector(playerX, playerY) {
      let x = 0;
      let y = 0;
      const allowWasd = this.controlScheme === 'both' || this.controlScheme === 'wasd';
      const allowArrows = this.controlScheme === 'both' || this.controlScheme === 'arrows';

      if ((allowWasd && this.keysDown.has('w')) || (allowArrows && this.keysDown.has('arrowup')) || this.touchDirs.has('up')) y -= 1;
      if ((allowWasd && this.keysDown.has('s')) || (allowArrows && this.keysDown.has('arrowdown')) || this.touchDirs.has('down')) y += 1;
      if ((allowWasd && this.keysDown.has('a')) || (allowArrows && this.keysDown.has('arrowleft')) || this.touchDirs.has('left')) x -= 1;
      if ((allowWasd && this.keysDown.has('d')) || (allowArrows && this.keysDown.has('arrowright')) || this.touchDirs.has('right')) x += 1;

      if (x === 0 && y === 0 && this.pointerDir) {
        const dx = this.pointerDir.x - playerX;
        const dy = this.pointerDir.y - playerY;
        const d = Math.hypot(dx, dy);
        if (d > 10) {
          x = dx / d;
          y = dy / d;
        }
      }

      return { x, y };
    }
  }

  /* ------------------------------------------------------------------------
     12. UIManager (Overlays, HUD, Exit Gate & Key Inventory)
     ------------------------------------------------------------------------ */
  class UIManager {
    constructor() {
      this.app = document.getElementById('app');
      this.overlays = {
        title: document.getElementById('screenTitle'),
        levels: document.getElementById('screenLevels'),
        paused: document.getElementById('screenPaused'),
        complete: document.getElementById('screenComplete'),
        failed: document.getElementById('screenFailed')
      };
      this.modals = {
        howto: document.getElementById('modalHowTo'),
        settings: document.getElementById('modalSettings'),
        credits: document.getElementById('modalCredits')
      };
      this.settingsEls = {
        sound: document.getElementById('toggleSound'),
        musicVolume: document.getElementById('rangeMusicVolume'),
        musicVolumeVal: document.getElementById('musicVolumeValue'),
        particles: document.getElementById('toggleParticles'),
        controlsBtn: document.getElementById('btnControlScheme'),
        hints: document.getElementById('toggleHints'),
        resetBtn: document.getElementById('btnResetProgress')
      };
      this.toastEl = document.getElementById('toast');
      this.hintBar = document.getElementById('hintBar');
      this.levelGrid = document.getElementById('levelGrid');

      this.hud = {
        levelNum: document.getElementById('hudLevelNum'),
        levelName: document.getElementById('hudLevelName'),
        matched: document.getElementById('hudMatched'),
        keys: document.getElementById('hudKeys'),
        progressFill: document.getElementById('hudProgressFill'),
        score: document.getElementById('hudScore'),
        timer: document.getElementById('hudTimer'),
        moves: document.getElementById('hudMoves'),
        par: document.getElementById('hudPar'),
        lives: document.getElementById('hudLives'),
        btnUndo: document.getElementById('btnUndo'),
        btnMute: document.getElementById('btnMute')
      };

      this.arena = {
        exitGate: document.getElementById('exitGate'),
        exitBadge: document.getElementById('exitStatusBadge'),
        exitDesc: document.getElementById('exitGateDesc'),
        exitPins: document.getElementById('exitSealPins'),
        invCount: document.getElementById('inventoryCount'),
        invList: document.getElementById('keyInventoryList'),
        playerCap: document.getElementById('playerMoveCap'),
        playerIcon: document.getElementById('playerActiveIcon'),
        playerName: document.getElementById('playerActiveName'),
        playerHint: document.getElementById('playerActiveHint')
      };

      this.complete = {
        badge: document.getElementById('completeBadge'),
        title: document.getElementById('completeLevelTitle'),
        stars: document.getElementById('completeStars'),
        moves: document.getElementById('completeMoves'),
        par: document.getElementById('completePar'),
        best: document.getElementById('completeBest'),
        btnNext: document.getElementById('btnNextLevel')
      };

      this.failed = {
        title: document.getElementById('failedLevelTitle'),
        reason: document.getElementById('failedReason'),
        keys: document.getElementById('failedKeys'),
        moves: document.getElementById('failedMoves'),
        time: document.getElementById('failedTime')
      };

      this.toastTimer = null;
    }

    setScreen(screenName) {
      this.app.dataset.screen = screenName;
      for (const [name, el] of Object.entries(this.overlays)) {
        const active = name === screenName;
        if (active) {
          el.hidden = false;
          requestAnimationFrame(() => el.classList.add('is-active'));
        } else {
          el.classList.remove('is-active');
          window.setTimeout(() => {
            if (this.app.dataset.screen !== name) {
              el.hidden = true;
            }
          }, 260);
        }
      }
    }

    setModal(modalName, visible) {
      const el = this.modals[modalName];
      if (!el) return;
      if (visible) {
        for (const [name, other] of Object.entries(this.modals)) {
          if (name !== modalName && !other.hidden) {
            this.setModal(name, false);
          }
        }
        el.hidden = false;
        requestAnimationFrame(() => el.classList.add('is-active'));
      } else {
        el.classList.remove('is-active');
        window.setTimeout(() => {
          if (!el.classList.contains('is-active')) {
            el.hidden = true;
          }
        }, 320);
      }
    }

    getOpenModal() {
      for (const [name, el] of Object.entries(this.modals)) {
        if (!el.hidden && el.classList.contains('is-active')) return name;
      }
      return null;
    }

    syncSettings({ sfxEnabled, musicVolume, particlesEnabled, controlScheme, hintsEnabled }) {
      this.settingsEls.sound.setAttribute('aria-checked', sfxEnabled ? 'true' : 'false');
      if (typeof musicVolume === 'number' && this.settingsEls.musicVolume) {
        const pct = Math.round(musicVolume * 100);
        this.settingsEls.musicVolume.value = String(pct);
        this.settingsEls.musicVolumeVal.textContent = `${pct}%`;
      }
      this.settingsEls.particles.setAttribute('aria-checked', particlesEnabled ? 'true' : 'false');
      this.app.classList.toggle('reduce-motion', !particlesEnabled);

      const labels = {
        both: 'WASD + Arrows',
        wasd: 'WASD Only',
        arrows: 'Arrows Only'
      };
      if (this.settingsEls.controlsBtn) {
        this.settingsEls.controlsBtn.textContent = labels[controlScheme] || 'WASD + Arrows';
      }

      this.settingsEls.hints.setAttribute('aria-checked', hintsEnabled ? 'true' : 'false');
      this.app.classList.toggle('hints-hidden', !hintsEnabled);
    }

    setResetConfirmState(confirming) {
      const btn = this.settingsEls.resetBtn;
      btn.classList.toggle('is-confirm', confirming);
      btn.textContent = confirming ? 'Confirm?' : 'Reset';
    }

    updateHUD(engine, score = null) {
      const { matched, totalTargets, keysCollected, totalKeys } = engine.getMatchProgress();
      const pct = totalTargets > 0 ? Math.round((matched / totalTargets) * 100) : 0;
      this.hud.levelNum.textContent = `LVL ${engine.levelIndex + 1}`;
      this.hud.levelName.textContent = engine.level.name;
      this.hud.matched.textContent = `${matched}/${totalTargets}`;
      this.hud.keys.textContent = `${keysCollected}/${totalKeys}`;
      this.hud.progressFill.style.width = `${pct}%`;
      if (score !== null) {
        this.hud.score.textContent = String(score);
      }
      this.hud.moves.textContent = String(engine.moves);
      this.hud.par.textContent = String(engine.level.par);
      if (this.hud.lives) {
        this.hud.lives.textContent = `${engine.lives}/${CONFIG.MAX_LIVES}`;
      }
      this.hud.btnUndo.disabled = !engine.canUndo();
      this.hintBar.textContent = engine.level.hint || 'Use WASD or Arrow keys to navigate the chamber.';
    }

    updateTimer(seconds) {
      this.hud.timer.textContent = Utils.formatTime(seconds);
    }

    updateArenaPanel(engine, onSelectActiveKey, justCollectedUid = null) {
      const { gatesUnlocked, totalGates } = engine.getMatchProgress();
      const isUnlocked = engine.isExitUnlocked();

      // 1. Locked Exit Gate
      this.arena.exitGate.classList.toggle('is-unlocked', isUnlocked);
      this.arena.exitBadge.textContent = isUnlocked ? 'UNLOCKED' : 'SEALED';
      this.arena.exitDesc.textContent = isUnlocked
        ? 'Exit unsealed! Walk into the portal to escape.'
        : `Unlock ${totalGates - gatesUnlocked} more ${totalGates - gatesUnlocked === 1 ? 'gate' : 'gates'} to open the exit.`;

      this.arena.exitPins.innerHTML = '';
      engine.gates.forEach((gate) => {
        const style = KEY_STYLES[gate.id];
        const pin = document.createElement('span');
        pin.className = `exit-pin${gate.unlocked ? ' is-lit' : ''}`;
        pin.title = `${style.label} Gate: ${gate.unlocked ? 'Unlocked' : 'Locked'}`;
        if (gate.unlocked) {
          pin.style.backgroundColor = style.mid;
          pin.style.borderColor = style.light;
          pin.style.boxShadow = `0 0 10px ${style.glow}`;
        } else {
          pin.style.borderColor = style.mid;
        }
        this.arena.exitPins.appendChild(pin);
      });

      // 2. Key Collection & Inventory (with dependency order & per-key state)
      this.arena.invCount.textContent = `${engine.collectedKeyUids.size}/${engine.keysOnFloor.length}`;
      this.arena.invList.innerHTML = '';

      const orderChain = engine.getKeyOrderChain();
      if (orderChain.length > 1) {
        const orderEl = document.createElement('div');
        orderEl.className = 'key-order-strip';
        orderEl.setAttribute('aria-label', 'Required key collection order');
        const nodesHtml = orderChain
          .map((id) => {
            const s = KEY_STYLES[id];
            const done = engine.collectedKeys.has(id);
            return `<span class="order-node${done ? ' is-done' : ''}" title="${s.label} Key" style="color:${s.light}; border-color:${done ? s.light : s.mid};">${s.glyph}</span>`;
          })
          .join('<span class="order-arrow" aria-hidden="true">→</span>');
        orderEl.innerHTML = `<span class="order-label">Order</span><span class="order-chain">${nodesHtml}</span>`;
        this.arena.invList.appendChild(orderEl);
      }

      engine.keysOnFloor.forEach((k) => {
        const style = KEY_STYLES[k.id];
        const accessState = engine.getKeyAccessState(k);
        const missing = engine.getMissingPrerequisites(k.id);
        const isHeld = accessState === 'collected';
        const isUsed = accessState === 'used';
        const isDepLocked = accessState === 'locked';
        const isSelected = engine.activeKeyId === k.id && isHeld;
        const justCollected = justCollectedUid === k.uid;

        let stateText = 'Available';
        if (isUsed) stateText = 'Used ✓';
        else if (isHeld) stateText = 'Collected ✓';
        else if (isDepLocked) {
          const reqNames = missing.map((id) => KEY_STYLES[id].label).join(' + ');
          stateText = `Needs ${reqNames}`;
        }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.keyUid = k.uid;
        btn.className = `inv-key${isUsed ? ' is-locked' : isHeld ? ' is-collected' : isDepLocked ? ' is-dep-locked' : ' is-available'}${isSelected ? ' is-selected' : ''}${justCollected ? ' is-just-collected' : ''}`;
        btn.setAttribute('role', 'listitem');
        btn.disabled = !isHeld;
        btn.innerHTML = `
          <span class="inv-key__swatch" style="background: linear-gradient(135deg, ${style.light}, ${style.mid}); box-shadow: 0 0 8px ${style.glow};">${isDepLocked ? '🔒' : style.glyph}</span>
          <span class="inv-key__info">
            <span class="inv-key__name">${style.label} Key</span>
            <span class="inv-key__state">${stateText}</span>
          </span>
        `;
        if (isHeld) {
          btn.addEventListener('click', () => onSelectActiveKey(k.id));
        }
        this.arena.invList.appendChild(btn);
      });

      // 3. Player Area
      const activeStyle = engine.activeKeyId ? KEY_STYLES[engine.activeKeyId] : null;
      if (activeStyle) {
        this.arena.playerCap.textContent = 'Equipped';
        this.arena.playerIcon.textContent = activeStyle.glyph;
        this.arena.playerIcon.style.background = `linear-gradient(135deg, ${activeStyle.light}, ${activeStyle.mid})`;
        this.arena.playerIcon.style.color = '#0b0e14';
        this.arena.playerIcon.style.borderColor = activeStyle.light;
        this.arena.playerName.textContent = `${activeStyle.label} Relic Key`;
        this.arena.playerHint.textContent = `Walk into the ${activeStyle.label} Gate to unlock it`;
      } else {
        this.arena.playerCap.textContent = isUnlocked ? 'Escape!' : `${engine.collectedKeys.size} Keys`;
        this.arena.playerIcon.textContent = isUnlocked ? '✓' : '—';
        this.arena.playerIcon.style.background = '';
        this.arena.playerIcon.style.color = '';
        this.arena.playerIcon.style.borderColor = '';
        this.arena.playerName.textContent = isUnlocked ? 'Exit Unsealed' : 'Explorer Ready';
        this.arena.playerHint.textContent = isUnlocked
          ? 'Step onto the glowing green exit portal'
          : 'WASD / Arrows or tap-hold to explore';
      }
    }

    setMuted(muted) {
      this.hud.btnMute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }

    showToast(message, durationMs = 1700) {
      if (this.toastTimer) window.clearTimeout(this.toastTimer);
      this.toastEl.textContent = message;
      this.toastEl.classList.add('is-visible');
      this.toastTimer = window.setTimeout(() => {
        this.toastEl.classList.remove('is-visible');
      }, durationMs);
    }

    buildLevelGrid(levels, storage, onSelect) {
      this.levelGrid.innerHTML = '';
      const unlocked = storage.getUnlockedIndex();

      levels.forEach((lvl, idx) => {
        const record = storage.getRecord(lvl.id);
        const isCompleted = Boolean(record);
        const isUnlocked = idx <= unlocked;
        const statusClass = isCompleted ? 'is-complete' : isUnlocked ? 'is-available' : 'is-locked';
        const statusLabel = isCompleted ? 'Completed' : isUnlocked ? 'Available' : 'Locked';

        const card = document.createElement('button');
        card.type = 'button';
        card.className = `level-card ${statusClass}`;
        card.disabled = !isUnlocked;
        card.setAttribute('role', 'listitem');

        const stars = record ? record.stars : 0;
        let starHtml = '';
        for (let s = 1; s <= 3; s++) {
          starHtml += `<span class="star-glyph${s <= stars ? ' is-earned' : ''}">★</span>`;
        }

        card.innerHTML = `
          <span class="level-card__status">${statusLabel}</span>
          <span class="level-card__num">${isUnlocked ? idx + 1 : '🔒'}</span>
          <span class="level-card__name">${lvl.name}</span>
          <span class="level-card__stars" aria-label="${stars} of 3 stars">${starHtml}</span>
          <span class="level-card__meta">${record ? `Best: ${record.bestMoves} · Par ${lvl.par}` : isUnlocked ? `Par ${lvl.par}` : 'Clear previous'}</span>
        `;

        if (isUnlocked) {
          card.addEventListener('click', () => onSelect(idx));
        }

        this.levelGrid.appendChild(card);
      });
    }

    showFailed({ level, reason, keysCollected, totalKeys, moves, elapsedSeconds }) {
      this.failed.title.textContent = level.name;
      this.failed.reason.textContent = reason;
      this.failed.keys.textContent = `${keysCollected}/${totalKeys}`;
      this.failed.moves.textContent = String(moves);
      this.failed.time.textContent = Utils.formatTime(elapsedSeconds);
      this.setScreen('failed');
    }

    showComplete({ level, moves, stars, record, hasNext }) {
      this.complete.badge.textContent = hasNext ? 'CHAMBER CLEARED' : 'ALL CHAMBERS CLEARED';
      this.complete.title.textContent = level.name;
      this.complete.moves.textContent = String(moves);
      this.complete.par.textContent = String(level.par);
      this.complete.best.textContent = String(record.bestMoves);

      let starHtml = '';
      for (let s = 1; s <= 3; s++) {
        starHtml += `<span class="star-glyph${s <= stars ? ' is-earned' : ''}">★</span>`;
      }
      this.complete.stars.innerHTML = starHtml;
      this.complete.btnNext.textContent = hasNext ? 'Next Level' : 'Play Again';
      this.setScreen('complete');
    }
  }

  /* ------------------------------------------------------------------------
     13. GameApp (Main Controller & Loop)
     ------------------------------------------------------------------------ */
  class GameApp {
    constructor() {
      this.storage = new Storage(CONFIG.STORAGE_KEY);
      this.sound = new SoundEngine(
        this.storage.isMuted(),
        this.storage.getMusicVolume(),
        this.storage.isSfxEnabled()
      );
      this.particles = new ParticleSystem();
      this.engine = new PuzzleEngine(LEVELS);
      this.player = new PlayerCharacter();
      this.canvas = document.getElementById('gameCanvas');
      this.stage = document.getElementById('stage');
      this.renderer = new Renderer(this.canvas, this.particles);
      this.ui = new UIManager();

      this.screen = 'title';
      this.previousScreen = 'title';
      this.winTimer = null;
      this.resetConfirmTimer = null;
      this.elapsedSeconds = 0;
      this.hazardTime = 0;
      this.baseScore = this.storage.getScore();
      this.lastDisplayedSec = -1;
      this.lastBlockedWarnTime = 0;
      this.hazardCooldown = 0;
      this.lastTimestamp = 0;

      this._bindControls();
      this._initInput();
      this._handleResize();

      this.input.setControlScheme(this.storage.getControlScheme());
      this.ui.setMuted(this.storage.isMuted());
      this._syncSettingsUI();
      this.ui.updateHUD(this.engine, this.storage.getScore());
      this.ui.updateTimer(0);
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      this.ui.setScreen('title');

      if ('ResizeObserver' in window) {
        this.resizeObserver = new ResizeObserver(() => this._handleResize());
        this.resizeObserver.observe(this.stage);
      } else {
        window.addEventListener('resize', () => this._handleResize());
      }

      requestAnimationFrame((ts) => this._loop(ts));
    }

    _handleResize() {
      const rect = this.stage.getBoundingClientRect();
      this.renderer.resize(rect.width, rect.height);
      const prevTile = this.player.initialized ? this.player.getTile(this.renderer.layout) : this.engine.spawnTile;
      const layout = this.renderer.computeGridLayout(this.engine.rows, this.engine.cols);
      if (this.player.initialized) {
        this.player.spawnAtTile(prevTile.r, prevTile.c, layout);
      }
    }

    _goTo(screen) {
      this.previousScreen = this.screen;
      this.screen = screen;
      if (screen !== 'playing' && this.input) {
        this.input.clearHeldKeys();
      }
      this.ui.setScreen(screen);
      if (screen === 'levels') {
        this.ui.buildLevelGrid(LEVELS, this.storage, (idx) => {
          this.sound.unlock();
          this.sound.click();
          this.startLevel(idx);
        });
      }
    }

    _selectInventoryKey(keyId) {
      if (this.screen !== 'playing' || !this.engine.collectedKeys.has(keyId)) return;
      this.sound.unlock();
      this.sound.click();
      this.engine.activeKeyId = keyId;
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
    }

    getDisplayScore() {
      return this.baseScore + this.engine.levelScore;
    }

    startLevel(index) {
      if (this.winTimer) {
        window.clearTimeout(this.winTimer);
        this.winTimer = null;
      }
      this.engine.loadLevel(index);
      this.particles.clear();
      this.elapsedSeconds = 0;
      this.hazardTime = 0;
      this.lastDisplayedSec = 0;
      this.baseScore = this.storage.getScore();

      const layout = this.renderer.computeGridLayout(this.engine.rows, this.engine.cols);
      this.player.spawnAtTile(this.engine.spawnTile.r, this.engine.spawnTile.c, layout);

      this.ui.updateHUD(this.engine, this.getDisplayScore());
      this.ui.updateTimer(0);
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      this._goTo('playing');
    }

    restartLevel() {
      this.sound.unlock();
      this.sound.click();
      this.startLevel(this.engine.levelIndex);
      this.ui.showToast('Chamber reset');
    }

    undoMove() {
      if (this.screen !== 'playing') return;
      this.sound.unlock();
      const restoredTile = this.engine.undo();
      if (restoredTile) {
        this.sound.click();
        const layout = this.renderer.computeGridLayout(this.engine.rows, this.engine.cols);
        this.player.spawnAtTile(restoredTile.r, restoredTile.c, layout);
        this.ui.updateHUD(this.engine, this.getDisplayScore());
        this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      }
    }

    toggleMute() {
      this.sound.unlock();
      const next = !this.storage.isMuted();
      this.storage.setMuted(next);
      this.sound.setMuted(next);
      this.ui.setMuted(next);
      this._syncSettingsUI();
      if (!next) this.sound.click();
      this.ui.showToast(next ? 'Sound muted' : 'Sound enabled');
    }

    _syncSettingsUI() {
      this.ui.syncSettings({
        sfxEnabled: this.storage.isSfxEnabled(),
        musicVolume: this.storage.getMusicVolume(),
        particlesEnabled: this.storage.areParticlesEnabled(),
        controlScheme: this.storage.getControlScheme(),
        hintsEnabled: this.storage.areHintsEnabled()
      });
    }

    _toggleSfx() {
      this.sound.unlock();
      const next = !this.storage.isSfxEnabled();
      this.storage.setSfxEnabled(next);
      this.sound.setSfxEnabled(next);
      this._syncSettingsUI();
      if (next) this.sound.click();
      this.ui.showToast(next ? 'Sound effects on' : 'Sound effects off');
    }

    _setMusicVolume(pct) {
      this.sound.unlock();
      const vol = Utils.clamp(pct / 100, 0, 1);
      this.storage.setMusicVolume(vol);
      this.sound.setMusicVolume(vol);
      if (vol > 0 && this.storage.isMuted()) {
        this.storage.setMuted(false);
        this.sound.setMuted(false);
        this.ui.setMuted(false);
      }
      this._syncSettingsUI();
    }

    _cycleControlScheme() {
      this.sound.unlock();
      const order = ['both', 'wasd', 'arrows'];
      const cur = this.storage.getControlScheme();
      const next = order[(order.indexOf(cur) + 1) % order.length];
      this.storage.setControlScheme(next);
      this.input.setControlScheme(next);
      this._syncSettingsUI();
      this.sound.click();
    }

    _toggleParticles() {
      const next = !this.storage.areParticlesEnabled();
      this.storage.setParticlesEnabled(next);
      this._syncSettingsUI();
      this.sound.click();
    }

    _toggleHints() {
      const next = !this.storage.areHintsEnabled();
      this.storage.setHintsEnabled(next);
      this._syncSettingsUI();
      this.sound.click();
    }

    _handleResetProgress() {
      const btn = this.ui.settingsEls.resetBtn;
      if (!btn.classList.contains('is-confirm')) {
        this.sound.click();
        this.ui.setResetConfirmState(true);
        if (this.resetConfirmTimer) window.clearTimeout(this.resetConfirmTimer);
        this.resetConfirmTimer = window.setTimeout(() => {
          this.ui.setResetConfirmState(false);
        }, 3000);
        return;
      }

      if (this.resetConfirmTimer) window.clearTimeout(this.resetConfirmTimer);
      this.ui.setResetConfirmState(false);
      this.storage.resetProgress();
      this.engine.loadLevel(0);
      this.elapsedSeconds = 0;
      this.baseScore = 0;
      const layout = this.renderer.computeGridLayout(this.engine.rows, this.engine.cols);
      this.player.spawnAtTile(this.engine.spawnTile.r, this.engine.spawnTile.c, layout);
      this.ui.updateHUD(this.engine, 0);
      this.ui.updateTimer(0);
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      this.sound.click();
      this.ui.showToast('Progress reset');
    }

    _bindControls() {
      const on = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', () => {
          this.sound.unlock();
          fn();
        });
      };

      on('btnPlay', () => {
        this.sound.click();
        this.startLevel(this.storage.getUnlockedIndex());
      });
      on('btnTitleLevels', () => {
        this.sound.click();
        this._goTo('levels');
      });
      on('btnHowTo', () => {
        this.sound.click();
        this.ui.setModal('howto', true);
      });
      on('btnCloseHowTo', () => {
        this.sound.click();
        this.ui.setModal('howto', false);
      });
      on('btnSettings', () => {
        this.sound.click();
        this.ui.setResetConfirmState(false);
        this._syncSettingsUI();
        this.ui.setModal('settings', true);
      });
      on('btnCloseSettings', () => {
        this.sound.click();
        this.ui.setResetConfirmState(false);
        this.ui.setModal('settings', false);
      });
      on('btnCredits', () => {
        this.sound.click();
        this.ui.setModal('credits', true);
      });
      on('btnCloseCredits', () => {
        this.sound.click();
        this.ui.setModal('credits', false);
      });
      on('toggleSound', () => this._toggleSfx());
      on('toggleParticles', () => this._toggleParticles());
      on('btnControlScheme', () => this._cycleControlScheme());
      on('toggleHints', () => this._toggleHints());
      on('btnResetProgress', () => this._handleResetProgress());

      const volSlider = this.ui.settingsEls.musicVolume;
      if (volSlider) {
        volSlider.addEventListener('input', (ev) => {
          this._setMusicVolume(Number(ev.target.value));
        });
      }

      on('btnHome', () => {
        this.sound.click();
        this._goTo('title');
      });
      on('btnUndo', () => this.undoMove());
      on('btnRestart', () => this.restartLevel());
      on('btnLevels', () => {
        this.sound.click();
        this._goTo('levels');
      });
      on('btnMute', () => this.toggleMute());
      on('btnPause', () => {
        if (this.screen === 'playing') {
          this.sound.click();
          this._goTo('paused');
        }
      });

      on('btnLevelsBack', () => {
        this.sound.click();
        this._goTo(this.previousScreen === 'playing' ? 'playing' : 'title');
      });

      on('btnResume', () => {
        this.sound.click();
        this._goTo('playing');
      });
      on('btnPauseRestart', () => this.restartLevel());
      on('btnPauseSettings', () => {
        this.sound.click();
        this.ui.setResetConfirmState(false);
        this._syncSettingsUI();
        this.ui.setModal('settings', true);
      });
      on('btnPauseTitle', () => {
        this.sound.click();
        this._goTo('title');
      });

      on('btnNextLevel', () => {
        this.sound.click();
        const nextIdx = (this.engine.levelIndex + 1) % LEVELS.length;
        this.startLevel(nextIdx);
      });
      on('btnReplay', () => this.restartLevel());
      on('btnCompleteLevels', () => {
        this.sound.click();
        this._goTo('levels');
      });

      on('btnRetryFailed', () => this.restartLevel());
      on('btnFailedLevels', () => {
        this.sound.click();
        this._goTo('levels');
      });
      on('btnFailedTitle', () => {
        this.sound.click();
        this._goTo('title');
      });
    }

    _initInput() {
      this.input = new InputHandler(this.canvas, {
        onPointerStart: () => this.sound.unlock(),
        onKeyDown: (key) => this._handleKeyDown(key),
        shouldPreventDefault: () => this.screen === 'playing' && !this.ui.getOpenModal()
      });
    }

    _handleKeyDown(key) {
      const openModal = this.ui.getOpenModal();
      if (openModal && (key === 'escape' || key === 'enter')) {
        this.ui.setModal(openModal, false);
        return;
      }

      if (key === 'm') {
        this.toggleMute();
        return;
      }

      if (key === 'escape') {
        if (this.screen === 'playing') {
          this._goTo('paused');
        } else if (this.screen === 'paused') {
          this._goTo('playing');
        } else if (this.screen === 'levels') {
          this._goTo(this.previousScreen === 'playing' ? 'playing' : 'title');
        }
        return;
      }

      if (this.screen === 'playing') {
        if (key === 'r') this.restartLevel();
        if (key === 'z') this.undoMove();
      } else if (this.screen === 'title' && (key === 'enter' || key === ' ')) {
        this.sound.unlock();
        this.startLevel(this.storage.getUnlockedIndex());
      } else if (this.screen === 'complete' && key === 'enter') {
        this.sound.unlock();
        this.sound.click();
        this.startLevel((this.engine.levelIndex + 1) % LEVELS.length);
      } else if (this.screen === 'failed' && (key === 'enter' || key === 'r')) {
        this.restartLevel();
      }
    }

    _collectKeyAtPosition(r, c) {
      if (this.engine.completed) return null;
      const tile = this.player.getTile(this.renderer.layout);
      const res = this.engine.collectKeyAt(r, c, tile);
      if (!res) return null;

      if (res.blocked) {
        const now = performance.now();
        if (now - this.lastBlockedWarnTime > 950) {
          this.lastBlockedWarnTime = now;
          const reqLabels = res.missing.map((id) => KEY_STYLES[id].label).join(' & ');
          this.sound.invalid();
          this.renderer.triggerTileShake(r, c);
          this.ui.showToast(`Wrong order — collect ${reqLabels} Key before ${KEY_STYLES[res.keyObj.id].label}!`);
        }
        return null;
      }

      const collected = res.keyObj;
      const style = KEY_STYLES[collected.id];
      const layout = this.renderer.layout;
      const px = layout.originX + (c + 0.5) * layout.tileSize;
      const py = layout.originY + (r + 0.5) * layout.tileSize;

      this.sound.pickup();
      this.particles.spawnBurst(px, py, style.light, 16);
      this.particles.spawnRipple(px, py, style.mid, layout.tileSize * 0.9);
      this.ui.showToast(`${style.label} Key collected! (+${res.pointsEarned} pts)`);
      this.ui.updateHUD(this.engine, this.getDisplayScore());
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id), collected.uid);
      return collected;
    }

    _onTileStep(tile) {
      if (this.engine.completed) return;
      this.engine.moves += 1;
      this.sound.step();
      if (this.storage.areParticlesEnabled()) {
        this.particles.spawnFootstep(this.player.x, this.player.y + this.player.radius * 0.5);
      }

      const plateState = this.engine.recomputePlates(tile);
      if (plateState.changed) {
        if (plateState.active) {
          this.sound.barrierOpen();
          this.ui.showToast('Mechanical barrier lowered!');
        } else {
          this.sound.barrierClose();
          this.ui.showToast('Mechanical barrier locked!');
        }
      }

      const collected = this._collectKeyAtPosition(tile.r, tile.c);
      if (!collected) {
        this.ui.updateHUD(this.engine, this.getDisplayScore());
        this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      }

      // Check exit arrival
      if (
        tile.r === this.engine.exitTile.r &&
        tile.c === this.engine.exitTile.c &&
        this.engine.isExitUnlocked()
      ) {
        this._completeLevel();
      }
    }

    _completeLevel() {
      this.engine.completed = true;
      const stars = Utils.computeStars(this.engine.moves, this.engine.level.par);
      const completionBonus = Utils.computeScore(this.engine.moves, this.engine.level.par, this.elapsedSeconds);
      const earnedPoints = this.engine.levelScore + completionBonus;
      const totalScore = this.storage.addScore(earnedPoints);
      this.baseScore = totalScore;
      this.engine.levelScore = 0;
      const record = this.storage.recordCompletion(
        this.engine.level.id,
        this.engine.levelIndex,
        this.engine.moves,
        stars,
        LEVELS.length
      );
      const hasNext = this.engine.levelIndex < LEVELS.length - 1;

      this.ui.updateHUD(this.engine, totalScore);
      this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
      this.sound.win();

      const layout = this.renderer.layout;
      const ex = layout.originX + (this.engine.exitTile.c + 0.5) * layout.tileSize;
      const ey = layout.originY + (this.engine.exitTile.r + 0.5) * layout.tileSize;
      this.particles.spawnBurst(ex, ey, '#4fd19d', 22);

      this.winTimer = window.setTimeout(() => {
        this.ui.showComplete({
          level: this.engine.level,
          moves: this.engine.moves,
          stars,
          record,
          hasNext
        });
        this.screen = 'complete';
      }, CONFIG.WIN_DELAY_MS);
    }

    _failLevel(reason) {
      this.engine.failed = true;
      this.sound.fail();
      this.ui.updateHUD(this.engine, this.getDisplayScore());
      this.winTimer = window.setTimeout(() => {
        this.ui.showFailed({
          level: this.engine.level,
          reason,
          keysCollected: this.engine.collectedKeyUids.size,
          totalKeys: this.engine.keysOnFloor.length,
          moves: this.engine.moves,
          elapsedSeconds: this.elapsedSeconds
        });
        this.screen = 'failed';
      }, CONFIG.FAIL_DELAY_MS);
    }

    _loop(timestamp) {
      if (!this.lastTimestamp) this.lastTimestamp = timestamp;
      const dt = Math.min((timestamp - this.lastTimestamp) / 1000, CONFIG.MAX_DT);
      this.lastTimestamp = timestamp;

      const layout = this.renderer.computeGridLayout(this.engine.rows, this.engine.cols);

      if (this.hazardCooldown > 0) this.hazardCooldown -= dt;

      if (this.screen === 'playing' && !this.ui.getOpenModal() && !this.engine.completed && !this.engine.failed) {
        this.elapsedSeconds += dt;
        this.hazardTime += dt;
        const wholeSec = Math.floor(this.elapsedSeconds);
        if (wholeSec !== this.lastDisplayedSec) {
          this.lastDisplayedSec = wholeSec;
          this.ui.updateTimer(wholeSec);
        }

        const moveVec = this.input.getMovementVector(this.player.x, this.player.y);
        this.player.update(dt, moveVec, layout, this.engine, {
          onKeyTouch: (r, c) => this._collectKeyAtPosition(r, c),
          onTileStep: (tile) => this._onTileStep(tile),
          onCratePushed: (res) => {
            this.sound.push();
            if (res.plateChanged) {
              if (res.plateActive) {
                this.sound.barrierOpen();
                const bonusMsg = res.pointsEarned > 0 ? ` (+${res.pointsEarned} pts)` : '';
                this.ui.showToast(`Mechanical barrier lowered!${bonusMsg}`);
              } else {
                this.sound.barrierClose();
                this.ui.showToast('Mechanical barrier locked!');
              }
            }
            this.ui.updateHUD(this.engine, this.getDisplayScore());
            this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
          },
          onCrateBlocked: (r, c) => {
            this.sound.invalid();
            this.renderer.triggerTileShake(r, c);
            this.ui.showToast('Crate blocked — cannot push further!');
          },
          onGateUnlocked: (gate, exitUnlocked) => {
            const style = KEY_STYLES[gate.id];
            const gx = layout.originX + (gate.c + 0.5) * layout.tileSize;
            const gy = layout.originY + (gate.r + 0.5) * layout.tileSize;
            this.sound.match();
            if (exitUnlocked) {
              this.sound.barrierOpen();
            }
            this.particles.spawnBurst(gx, gy, style.light, 18);
            this.particles.spawnRipple(gx, gy, style.mid, layout.tileSize);
            this.ui.showToast(
              exitUnlocked
                ? `All objectives complete (+${CONFIG.SCORE.GATE_UNLOCK} pts) — Exit Unsealed!`
                : `${style.label} Gate Unlocked! (+${CONFIG.SCORE.GATE_UNLOCK} pts)`
            );
            this.ui.updateHUD(this.engine, this.getDisplayScore());
            this.ui.updateArenaPanel(this.engine, (id) => this._selectInventoryKey(id));
          },
          onGateLocked: (info, r, c) => {
            this.sound.invalid();
            this.renderer.triggerTileShake(r, c);
            if (info.reason === 'missing_prereq' && info.missingPrereqs.length > 0) {
              const reqNames = info.missingPrereqs.map((id) => KEY_STYLES[id].label).join(' & ');
              this.ui.showToast(`Dependency locked — collect ${reqNames} Key first!`);
            } else {
              this.ui.showToast(`Locked — need the ${KEY_STYLES[info.missingKeyId].label} Key!`);
            }
          },
          onBarrierLocked: (r, c) => {
            this.sound.invalid();
            this.renderer.triggerTileShake(r, c);
            this.ui.showToast('Barrier locked — activate the pressure plate (^)!');
          },
          onShockPillarHit: (r, c) => {
            const px = layout.originX + (c + 0.5) * layout.tileSize;
            const py = layout.originY + (r + 0.5) * layout.tileSize;
            this.sound.invalid();
            this.renderer.triggerTileShake(r, c);
            this.particles.spawnBurst(px, py, '#d8c8ff', 12);
            this.ui.showToast('Electrified Pillar — take a safe pathway around it!');
          },
          onExitSealed: (r, c) => {
            this.sound.invalid();
            this.renderer.triggerTileShake(r, c);
            const rem = this.engine.getRemainingObjectives();
            const parts = [];
            if (rem.uncollectedKeys > 0) parts.push(`${rem.uncollectedKeys} key${rem.uncollectedKeys > 1 ? 's' : ''}`);
            if (rem.lockedGates > 0) parts.push(`${rem.lockedGates} gate${rem.lockedGates > 1 ? 's' : ''}`);
            const detail = parts.length > 0 ? parts.join(' & ') : 'all objectives';
            this.ui.showToast(`Exit sealed — ${detail} remaining!`);
          }
        });
        const curTile = this.player.getTile(layout);
        if (!this.engine.isHazardTile(curTile.r, curTile.c)) {
          this.player.lastSafeTile = curTile;
        } else if (
          this.engine.getHazardPhase(this.hazardTime) === 'active' &&
          this.hazardCooldown <= 0
        ) {
          this.hazardCooldown = 0.85;
          this.particles.spawnBurst(this.player.x, this.player.y, '#ff6b57', 16);
          const remainingLives = this.engine.loseLife();
          this.ui.updateHUD(this.engine, this.getDisplayScore());

          if (remainingLives <= 0) {
            this._failLevel('Your integrity seals shattered on the Ember Traps.');
          } else {
            this.sound.invalid();
            this.player.spawnAtTile(this.player.lastSafeTile.r, this.player.lastSafeTile.c, layout);
            this.ui.showToast(`Scorched by Ember Trap! (${remainingLives} ${remainingLives === 1 ? 'seal' : 'seals'} left)`);
          }
        }
      } else if (this.player.initialized && !this.engine.completed && !this.engine.failed && this.screen === 'playing') {
        this.player.idlePhase += dt * 2.4;
      }

      if (this.screen !== 'paused') {
        this.particles.update(dt);
      }

      this.renderer.render(dt, {
        engine: this.engine,
        player: this.player,
        hazardTime: this.hazardTime,
        animationsEnabled: this.storage.areParticlesEnabled(),
        particlesEnabled: this.storage.areParticlesEnabled(),
        isMenuScreen: this.screen !== 'playing'
      });

      requestAnimationFrame((ts) => this._loop(ts));
    }
  }

  /* ------------------------------------------------------------------------
     Bootstrap on DOM ready
     ------------------------------------------------------------------------ */
  document.addEventListener('DOMContentLoaded', () => {
    window.keyChainGame = new GameApp();
  });
})();
