/* ==========================================================================
   KEY CHAIN — 2D Puzzle Game Foundation
   Pure Vanilla ES6+ JavaScript (zero frameworks, zero external dependencies)

   Architecture Overview:
   1. CONFIG         — Palette, layout constants, timing & storage keys
   2. UTILS          — Pure math, easing & geometry helpers
   3. Storage        — Safe localStorage persistence for progress & prefs
   4. SoundEngine    — Procedural Web Audio API metallic sound effects
   5. ParticleSystem — Lightweight pooled Canvas 2D particles & ripples
   6. KEY_STYLES     — Accessible color + emblem definitions for keys/locks
   7. LEVELS         — Data-driven, scalable array of puzzle definitions
   8. PuzzleEngine   — Core state, move validation, undo stack & win check
   9. Renderer       — High-DPI Canvas 2D drawing layer
   10. InputHandler  — Unified Pointer Events & keyboard shortcuts
   11. UIManager     — Screen state machine, HUD bindings & level cards
   12. GameApp       — Main loop (requestAnimationFrame) & orchestrator
   ========================================================================== */

(() => {
  'use strict';

  /* ------------------------------------------------------------------------
     1. CONFIG
     ------------------------------------------------------------------------ */
  const CONFIG = {
    STORAGE_KEY: 'keychain_puzzle_progress_v1',
    MAX_DT: 0.05,            // Clamp frame delta to prevent tunneling
    MOVE_ANIM_DURATION: 0.22, // Seconds for key slide animation
    WIN_DELAY_MS: 620,        // Pause before showing completion overlay
    NODE_RADIUS_RATIO: 0.082, // Relative to board min dimension
    MIN_NODE_RADIUS: 28,
    MAX_NODE_RADIUS: 44,
    BOARD_PADDING_RATIO: 0.14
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
    easeInOutQuad(t) {
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    },
    /** Creates an undirected adjacency map from edge pairs */
    buildAdjacency(nodeCount, edges) {
      const adj = Array.from({ length: nodeCount }, () => new Set());
      for (const [a, b] of edges) {
        adj[a].add(b);
        adj[b].add(a);
      }
      return adj;
    },
    /** Calculates star rating (1–3) relative to level par */
    computeStars(moves, par) {
      if (moves <= par) return 3;
      if (moves <= Math.ceil(par * 1.5)) return 2;
      return 1;
    },
    /** Formats seconds as MM:SS */
    formatTime(totalSeconds) {
      const secs = Math.max(0, Math.floor(totalSeconds));
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    },
    /** Computes level score from par efficiency and speed */
    computeScore(moves, par, elapsedSeconds) {
      const parBonus = Math.max(0, par - moves) * 100;
      const timePenalty = Math.min(250, Math.floor(elapsedSeconds * 2));
      return Math.max(150, 500 + parBonus - timePenalty);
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
        particlesEnabled: true,
        hintsEnabled: true,
        records: {} // { [levelId]: { bestMoves, stars } }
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

    resetProgress() {
      this.data.unlockedIndex = 0;
      this.data.totalScore = 0;
      this.data.records = {};
      this._save();
    }

    getUnlockedIndex() {
      return this.data.unlockedIndex || 0;
    }

    getRecord(levelId) {
      return this.data.records[levelId] || null;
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
     4. SoundEngine (Zero-dependency Web Audio API synthesizer)
     ------------------------------------------------------------------------ */
  class SoundEngine {
    constructor(muted = false) {
      this.muted = muted;
      this.ctx = null;
    }

    unlock() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
      } catch {
        this.ctx = null;
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
    }

    _playTone({ freq, endFreq = null, type = 'triangle', duration = 0.12, gain = 0.12, delay = 0 }) {
      if (this.muted || !this.ctx) return;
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
      amp.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    click() {
      this._playTone({ freq: 520, endFreq: 380, type: 'sine', duration: 0.055, gain: 0.07 });
    }

    pickup() {
      this._playTone({ freq: 640, endFreq: 860, type: 'triangle', duration: 0.09, gain: 0.08 });
      this._playTone({ freq: 1280, endFreq: 1180, type: 'sine', duration: 0.06, gain: 0.035, delay: 0.01 });
    }

    slide() {
      this._playTone({ freq: 420, endFreq: 600, type: 'triangle', duration: 0.11, gain: 0.09 });
      this._playTone({ freq: 1050, endFreq: 900, type: 'sine', duration: 0.07, gain: 0.04, delay: 0.04 });
    }

    match() {
      this._playTone({ freq: 587.33, type: 'triangle', duration: 0.18, gain: 0.11 });
      this._playTone({ freq: 880, type: 'sine', duration: 0.24, gain: 0.09, delay: 0.055 });
      this._playTone({ freq: 1174.66, type: 'sine', duration: 0.28, gain: 0.06, delay: 0.1 });
    }

    invalid() {
      this._playTone({ freq: 185, endFreq: 125, type: 'sawtooth', duration: 0.13, gain: 0.06 });
    }

    win() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => {
        this._playTone({ freq: n, type: 'triangle', duration: 0.34, gain: 0.1, delay: i * 0.085 });
        this._playTone({ freq: n * 2, type: 'sine', duration: 0.26, gain: 0.035, delay: i * 0.085 + 0.02 });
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
    }

    clear() {
      this.particles.length = 0;
      this.ripples.length = 0;
    }

    spawnBurst(x, y, color, count = 14) {
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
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

    spawnRipple(x, y, color, maxRadius = 62) {
      this.ripples.push({
        x,
        y,
        color,
        radius: 14,
        maxRadius,
        life: 0,
        maxLife: 0.46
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
        r.radius = Utils.lerp(16, r.maxRadius, t);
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
        ctx.lineWidth = 2.5;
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
      label: 'Gold',
      light: '#fae2a5',
      mid: '#d4a656',
      dark: '#7a551c',
      glow: 'rgba(212, 166, 86, 0.58)',
      symbol: 'circle',
      teeth: [1, 0.65]
    },
    teal: {
      id: 'teal',
      label: 'Teal',
      light: '#a3f5eb',
      mid: '#37bfb2',
      dark: '#145e57',
      glow: 'rgba(55, 191, 178, 0.55)',
      symbol: 'diamond',
      teeth: [0.7, 1, 0.5]
    },
    coral: {
      id: 'coral',
      label: 'Coral',
      light: '#ffbfb5',
      mid: '#e06155',
      dark: '#822820',
      glow: 'rgba(224, 97, 85, 0.55)',
      symbol: 'triangle',
      teeth: [1, 1]
    },
    violet: {
      id: 'violet',
      label: 'Violet',
      light: '#d8c8ff',
      mid: '#9576eb',
      dark: '#4b3194',
      glow: 'rgba(149, 118, 235, 0.55)',
      symbol: 'square',
      teeth: [0.55, 0.85, 1]
    }
  };

  /* ------------------------------------------------------------------------
     7. LEVELS (Data-driven & easily extensible)
     Coordinates are normalized [0..1] inside the padded board area.
     ------------------------------------------------------------------------ */
  const LEVELS = [
    {
      id: 'lvl-1',
      name: 'First Link',
      par: 2,
      hint: 'Slide the gold key across the chain to the matching gold ring.',
      nodes: [
        { x: 0.16, y: 0.5, target: null },
        { x: 0.50, y: 0.5, target: null },
        { x: 0.84, y: 0.5, target: 'gold' }
      ],
      edges: [
        [0, 1],
        [1, 2]
      ],
      startKeys: ['gold', null, null]
    },
    {
      id: 'lvl-2',
      name: 'Brass Trio',
      par: 4,
      hint: 'Use the open rings to let the Gold and Teal keys pass each other.',
      nodes: [
        { x: 0.22, y: 0.42, target: 'gold' },
        { x: 0.78, y: 0.42, target: 'teal' },
        { x: 0.50, y: 0.18, target: null },
        { x: 0.50, y: 0.80, target: null }
      ],
      edges: [
        [0, 1],
        [1, 2],
        [2, 0],
        [0, 3],
        [1, 3]
      ],
      startKeys: ['teal', 'gold', null, null]
    },
    {
      id: 'lvl-3',
      name: 'The Loop',
      par: 5,
      hint: 'Rotate keys around the outer ring to line up all three locks.',
      nodes: [
        { x: 0.50, y: 0.12, target: 'gold' },
        { x: 0.86, y: 0.40, target: 'teal' },
        { x: 0.72, y: 0.84, target: null },
        { x: 0.28, y: 0.84, target: null },
        { x: 0.14, y: 0.40, target: 'coral' }
      ],
      edges: [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4],
        [4, 0]
      ],
      startKeys: ['coral', 'gold', 'teal', null, null]
    },
    {
      id: 'lvl-4',
      name: 'Twin Bridges',
      par: 6,
      hint: 'The center bridge connects both clusters — park keys on open rings to swap.',
      nodes: [
        { x: 0.16, y: 0.24, target: 'gold' },
        { x: 0.16, y: 0.76, target: 'teal' },
        { x: 0.40, y: 0.50, target: null },
        { x: 0.60, y: 0.50, target: null },
        { x: 0.84, y: 0.24, target: 'coral' },
        { x: 0.84, y: 0.76, target: 'violet' }
      ],
      edges: [
        [0, 1],
        [0, 2],
        [1, 2],
        [2, 3],
        [3, 4],
        [3, 5],
        [4, 5]
      ],
      startKeys: ['teal', 'gold', null, null, 'violet', 'coral']
    },
    {
      id: 'lvl-5',
      name: 'Master Ring',
      par: 7,
      hint: 'Use the central hub ring wisely to untangle all four keys.',
      nodes: [
        { x: 0.50, y: 0.50, target: null },
        { x: 0.50, y: 0.10, target: 'gold' },
        { x: 0.88, y: 0.50, target: 'teal' },
        { x: 0.50, y: 0.90, target: 'coral' },
        { x: 0.12, y: 0.50, target: 'violet' },
        { x: 0.76, y: 0.20, target: null }
      ],
      edges: [
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
        [1, 5],
        [5, 2],
        [2, 3],
        [3, 4],
        [4, 1]
      ],
      startKeys: [null, 'coral', 'violet', 'gold', 'teal', null]
    }
  ];

  /* ------------------------------------------------------------------------
     8. PuzzleEngine (Pure game state & rules)
     ------------------------------------------------------------------------ */
  class PuzzleEngine {
    constructor(levels) {
      this.levels = levels;
      this.levelIndex = 0;
      this.level = levels[0];
      this.adjacency = [];
      this.keys = [];
      this.moves = 0;
      this.history = [];
      this.completed = false;
      this.loadLevel(0);
    }

    loadLevel(index) {
      this.levelIndex = Utils.clamp(index, 0, this.levels.length - 1);
      this.level = this.levels[this.levelIndex];
      this.adjacency = Utils.buildAdjacency(this.level.nodes.length, this.level.edges);
      this.keys = this.level.startKeys.slice();
      this.moves = 0;
      this.history = [];
      this.completed = false;
      return this.level;
    }

    restart() {
      return this.loadLevel(this.levelIndex);
    }

    getValidTargets(fromIndex) {
      if (this.completed || fromIndex < 0 || fromIndex >= this.keys.length) return [];
      if (!this.keys[fromIndex]) return [];
      const targets = [];
      for (const neighbor of this.adjacency[fromIndex]) {
        if (this.keys[neighbor] === null) {
          targets.push(neighbor);
        }
      }
      return targets;
    }

    canMove(fromIndex, toIndex) {
      if (this.completed) return false;
      if (fromIndex === toIndex) return false;
      if (!this.keys[fromIndex]) return false;
      if (this.keys[toIndex] !== null) return false;
      return this.adjacency[fromIndex].has(toIndex);
    }

    move(fromIndex, toIndex) {
      if (!this.canMove(fromIndex, toIndex)) {
        return { ok: false };
      }

      const keyId = this.keys[fromIndex];
      this.history.push(this.keys.slice());
      this.keys[toIndex] = keyId;
      this.keys[fromIndex] = null;
      this.moves += 1;

      const matched = this.level.nodes[toIndex].target === keyId;
      const isSolved = this.checkSolved();
      if (isSolved) {
        this.completed = true;
      }

      return { ok: true, keyId, from: fromIndex, to: toIndex, matched, isSolved };
    }

    undo() {
      if (this.completed || this.history.length === 0) return false;
      this.keys = this.history.pop();
      this.moves = Math.max(0, this.moves - 1);
      return true;
    }

    getMatchProgress() {
      let totalTargets = 0;
      let matched = 0;
      for (let i = 0; i < this.level.nodes.length; i++) {
        const target = this.level.nodes[i].target;
        if (target) {
          totalTargets += 1;
          if (this.keys[i] === target) matched += 1;
        }
      }
      return { matched, totalTargets };
    }

    checkSolved() {
      const { matched, totalTargets } = this.getMatchProgress();
      return totalTargets > 0 && matched === totalTargets;
    }

    canUndo() {
      return !this.completed && this.history.length > 0;
    }
  }

  /* ------------------------------------------------------------------------
     8b. PlayerCharacter (Playable Vault Explorer with Physics & Collision)
     ------------------------------------------------------------------------ */
  class PlayerCharacter {
    constructor() {
      this.x = 0;
      this.y = 0;
      this.vx = 0;
      this.vy = 0;
      this.radius = 16;
      this.speed = 235;
      this.facingX = 0;
      this.facingY = 1;
      this.walkPhase = 0;
      this.idlePhase = 0;
      this.isMoving = false;
      this.nearbyNode = -1;
      this.initialized = false;
    }

    spawn(bounds, obstacles, nodeRadius) {
      this.radius = Utils.clamp(nodeRadius * 0.42, 13, 20);
      this.vx = 0;
      this.vy = 0;
      this.facingX = 0;
      this.facingY = -1;
      this.isMoving = false;
      this.x = bounds.w * 0.5;
      this.y = Math.max(bounds.minY, bounds.maxY - this.radius - 14);
      this.initialized = true;
      this._resolveCollisions(bounds, obstacles, nodeRadius);
    }

    update(dt, inputVec, bounds, obstacles, nodeRadius) {
      if (!this.initialized) return;
      this.radius = Utils.clamp(nodeRadius * 0.42, 13, 20);

      let ix = inputVec.x;
      let iy = inputVec.y;
      const mag = Math.hypot(ix, iy);
      if (mag > 0) {
        ix /= mag;
        iy /= mag;
      }

      const targetVx = ix * this.speed;
      const targetVy = iy * this.speed;
      const smoothing = 1 - Math.exp(-15 * dt);
      this.vx = Utils.lerp(this.vx, targetVx, smoothing);
      this.vy = Utils.lerp(this.vy, targetVy, smoothing);

      if (Math.hypot(this.vx, this.vy) < 2 && mag === 0) {
        this.vx = 0;
        this.vy = 0;
      }

      this.x += this.vx * dt;
      this.y += this.vy * dt;

      this._resolveCollisions(bounds, obstacles, nodeRadius);

      const speedNow = Math.hypot(this.vx, this.vy);
      this.isMoving = speedNow > 14;

      if (mag > 0) {
        const turnSmooth = 1 - Math.exp(-14 * dt);
        this.facingX = Utils.lerp(this.facingX, ix, turnSmooth);
        this.facingY = Utils.lerp(this.facingY, iy, turnSmooth);
        const fLen = Math.hypot(this.facingX, this.facingY) || 1;
        this.facingX /= fLen;
        this.facingY /= fLen;
      }

      if (this.isMoving) {
        this.walkPhase += dt * (speedNow / this.speed) * 11;
      } else {
        this.idlePhase += dt * 3.1;
      }

      // Detect nearest ring within interaction reach
      this.nearbyNode = -1;
      let bestDist = nodeRadius * 0.92 + this.radius + 22;
      for (let i = 0; i < obstacles.length; i++) {
        const d = Utils.dist(this.x, this.y, obstacles[i].x, obstacles[i].y);
        if (d < bestDist) {
          bestDist = d;
          this.nearbyNode = i;
        }
      }
    }

    _resolveCollisions(bounds, obstacles, nodeRadius) {
      const obstacleR = nodeRadius * 0.92;
      const minSep = obstacleR + this.radius + 2;

      // Two iterative passes prevent corner/multi-ring jitter
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < obstacles.length; i++) {
          const ob = obstacles[i];
          const dx = this.x - ob.x;
          const dy = this.y - ob.y;
          const d = Math.hypot(dx, dy);

          if (d < minSep) {
            if (d > 0.0001) {
              const overlap = minSep - d;
              this.x += (dx / d) * overlap;
              this.y += (dy / d) * overlap;
            } else {
              this.y += minSep;
            }
          }
        }

        // Clamp strictly inside playable arena boundaries
        this.x = Utils.clamp(this.x, bounds.minX + this.radius, bounds.maxX - this.radius);
        this.y = Utils.clamp(this.y, bounds.minY + this.radius, bounds.maxY - this.radius);
      }
    }
  }

  /* ------------------------------------------------------------------------
     9. Renderer (High-DPI Canvas 2D)
     ------------------------------------------------------------------------ */
  class Renderer {
    constructor(canvas, particles) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.particles = particles;
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.boardRect = { x: 0, y: 0, w: 0, h: 0 };
      this.nodeRadius = 36;
      this.nodePositions = [];
      this.time = 0;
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
      this._computeBoardLayout();
    }

    _computeBoardLayout() {
      const padX = Math.max(48, this.width * CONFIG.BOARD_PADDING_RATIO);
      const padTop = Math.max(48, this.height * 0.13);
      const padBottom = Math.max(76, this.height * 0.16);
      const availW = Math.max(180, this.width - padX * 2);
      const availH = Math.max(180, this.height - padTop - padBottom);
      const sizeW = Math.min(availW, availH * 1.45, 760);
      const sizeH = Math.min(availH, sizeW * 0.85, 500);

      this.boardRect = {
        x: (this.width - sizeW) / 2,
        y: padTop + (availH - sizeH) / 2,
        w: sizeW,
        h: sizeH
      };

      const minDim = Math.min(sizeW, sizeH);
      this.nodeRadius = Utils.clamp(
        minDim * CONFIG.NODE_RADIUS_RATIO,
        CONFIG.MIN_NODE_RADIUS,
        CONFIG.MAX_NODE_RADIUS
      );
    }

    getArenaBounds() {
      const margin = 14;
      const bottomMargin = 46; // Keep clear of bottom hint bar
      return {
        minX: margin,
        maxX: Math.max(margin + 60, this.width - margin),
        minY: margin,
        maxY: Math.max(margin + 60, this.height - bottomMargin),
        w: this.width,
        h: this.height
      };
    }

    syncNodePositions(level) {
      const { x, y, w, h } = this.boardRect;
      this.nodePositions = level.nodes.map((node) => ({
        x: x + node.x * w,
        y: y + node.y * h
      }));
    }

    hitTestNode(px, py) {
      const hitRadius = this.nodeRadius * 1.24;
      let closest = -1;
      let closestDist = hitRadius;
      for (let i = 0; i < this.nodePositions.length; i++) {
        const p = this.nodePositions[i];
        const d = Utils.dist(px, py, p.x, p.y);
        if (d < closestDist) {
          closestDist = d;
          closest = i;
        }
      }
      return closest;
    }

    render(dt, state) {
      this.time += dt;
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);

      // Background subtle ambient rings, floating keys & dust motes
      if (state.particlesEnabled) {
        this._drawAmbientBackdrop(ctx, state.isMenuScreen);
      }

      if (!state.level) return;
      this.syncNodePositions(state.level);

      // Draw soft board vignette pedestal
      this._drawBoardHalo(ctx);

      // Draw chain links between connected rings
      this._drawChains(ctx, state);

      // Draw rings & target emblems
      this._drawNodes(ctx, state);

      // Draw particles & ripples behind dragged key
      this.particles.draw(ctx);

      // Draw keys (stationary, sliding, and dragged on top)
      this._drawKeys(ctx, state);

      // Draw playable Vault Explorer character
      if (state.player && state.player.initialized && !state.isMenuScreen) {
        this._drawPlayer(ctx, state.player, state.heldKeyId);
      }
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

      // Floating relic keys (stronger presence on menu screens, subtle during gameplay)
      const keyAlphaMult = isMenuScreen ? 1.35 : 0.45;
      for (const fk of this.floatingKeys) {
        const kx = (((fk.x + this.time * fk.vx) % 1.14) + 1.14) % 1.14 - 0.07;
        const ky = (((fk.y + this.time * fk.vy) % 1.14) + 1.14) % 1.14 - 0.07;
        const bobX = Math.sin(this.time * 0.9 + fk.phase) * 8;
        const angle = fk.rot + this.time * fk.rotSpeed;
        const style = KEY_STYLES[fk.styleId];

        ctx.save();
        ctx.globalAlpha = fk.alpha * keyAlphaMult;
        this._drawKey(
          ctx,
          fk.styleId,
          kx * this.width + bobX,
          ky * this.height,
          fk.scale,
          angle,
          false,
          false
        );
        // Soft ambient rim glint
        ctx.beginPath();
        ctx.arc(kx * this.width + bobX, ky * this.height, 2, 0, Math.PI * 2);
        ctx.fillStyle = style.light;
        ctx.fill();
        ctx.restore();
      }

      // Drifting candlelit dust motes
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

    _drawBoardHalo(ctx) {
      const cx = this.boardRect.x + this.boardRect.w / 2;
      const cy = this.boardRect.y + this.boardRect.h / 2;
      const rad = Math.max(this.boardRect.w, this.boardRect.h) * 0.68;

      // Candlelit chamber spotlight
      const grad = ctx.createRadialGradient(cx, cy, 12, cx, cy, rad);
      grad.addColorStop(0, 'rgba(38, 49, 72, 0.34)');
      grad.addColorStop(0.55, 'rgba(19, 26, 39, 0.16)');
      grad.addColorStop(1, 'rgba(6, 8, 13, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, this.width, this.height);

      // Subtle engraved vault dial & compass ticks behind the chain mechanism
      const dialRadius = Math.min(this.boardRect.w, this.boardRect.h) * 0.56;
      ctx.save();
      ctx.translate(cx, cy);

      ctx.beginPath();
      ctx.arc(0, 0, dialRadius, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(212, 166, 86, 0.1)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, dialRadius * 0.84, 0, Math.PI * 2);
      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = 'rgba(212, 166, 86, 0.12)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      // 12 subtle horological tick marks
      for (let i = 0; i < 12; i++) {
        const a = (Math.PI * 2 * i) / 12 + this.time * 0.015;
        const inner = dialRadius - 5;
        const outer = dialRadius + 3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
        ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
        ctx.strokeStyle = i % 3 === 0 ? 'rgba(247, 217, 146, 0.22)' : 'rgba(212, 166, 86, 0.1)';
        ctx.lineWidth = i % 3 === 0 ? 1.6 : 1;
        ctx.stroke();
      }

      ctx.restore();
    }

    _drawChains(ctx, state) {
      const validSet = state.validTargetSet;
      for (const [a, b] of state.level.edges) {
        const pa = this.nodePositions[a];
        const pb = this.nodePositions[b];
        const isHighlighted =
          (state.selectedNode === a && validSet.has(b)) ||
          (state.selectedNode === b && validSet.has(a));

        this._drawChainSegment(ctx, pa.x, pa.y, pb.x, pb.y, isHighlighted);
      }
    }

    _drawChainSegment(ctx, x1, y1, x2, y2, highlighted) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const length = Math.hypot(dx, dy);
      if (length < 1) return;
      const angle = Math.atan2(dy, dx);
      const linkSpacing = 18;
      const count = Math.max(2, Math.floor((length - this.nodeRadius * 1.4) / linkSpacing));

      ctx.save();
      ctx.translate(x1, y1);
      ctx.rotate(angle);

      // Subtle base shadow line
      ctx.beginPath();
      ctx.moveTo(this.nodeRadius * 0.72, 2);
      ctx.lineTo(length - this.nodeRadius * 0.72, 2);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Core steel cable under links
      ctx.beginPath();
      ctx.moveTo(this.nodeRadius * 0.72, 0);
      ctx.lineTo(length - this.nodeRadius * 0.72, 0);
      ctx.strokeStyle = highlighted ? 'rgba(248, 223, 162, 0.55)' : 'rgba(130, 146, 173, 0.25)';
      ctx.lineWidth = highlighted ? 5 : 4;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Individual oval chain links
      const startOffset = this.nodeRadius * 0.85;
      const usable = length - startOffset * 2;
      for (let i = 0; i <= count; i++) {
        const lx = startOffset + (usable * i) / count;
        const isFlat = i % 2 === 0;
        ctx.beginPath();
        if (isFlat) {
          ctx.ellipse(lx, 0, 8.5, 4.4, 0, 0, Math.PI * 2);
          ctx.strokeStyle = highlighted ? '#f8dfa2' : '#7a879e';
          ctx.lineWidth = 2.4;
        } else {
          ctx.moveTo(lx - 6.5, 0);
          ctx.lineTo(lx + 6.5, 0);
          ctx.strokeStyle = highlighted ? '#e8b95b' : '#aeb9cc';
          ctx.lineWidth = 3.2;
          ctx.lineCap = 'round';
        }
        ctx.stroke();
      }

      ctx.restore();
    }

    _drawNodes(ctx, state) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5.2);

      for (let i = 0; i < state.level.nodes.length; i++) {
        const node = state.level.nodes[i];
        const pos = this.nodePositions[i];
        const targetStyle = node.target ? KEY_STYLES[node.target] : null;
        const isMatched = Boolean(targetStyle && state.keys[i] === node.target);
        const isValidDest = state.validTargetSet.has(i);
        const isHoveredDest = isValidDest && state.hoverNode === i;
        const isSelected = state.selectedNode === i;
        const r = this.nodeRadius;

        ctx.save();
        ctx.translate(pos.x, pos.y);

        // Drop shadow under ring plate
        ctx.beginPath();
        ctx.arc(0, 5, r + 2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
        ctx.fill();

        // Pulsing ring halo for valid empty destinations
        if (isValidDest) {
          ctx.beginPath();
          ctx.arc(0, 0, r + 7 + pulse * 5, 0, Math.PI * 2);
          ctx.strokeStyle = isHoveredDest ? 'rgba(248, 223, 162, 0.92)' : 'rgba(232, 185, 91, 0.58)';
          ctx.lineWidth = isHoveredDest ? 3.5 : 2.5;
          ctx.stroke();
        }

        // Glow when key matches its lock ring
        if (isMatched && targetStyle) {
          const glowGrad = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r + 18);
          glowGrad.addColorStop(0, targetStyle.glow);
          glowGrad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = glowGrad;
          ctx.beginPath();
          ctx.arc(0, 0, r + 18, 0, Math.PI * 2);
          ctx.fill();
        }

        // Recessed velvet well inside ring
        const wellGrad = ctx.createRadialGradient(0, -r * 0.25, 4, 0, 0, r);
        wellGrad.addColorStop(0, isHoveredDest ? '#2a3954' : '#1b2435');
        wellGrad.addColorStop(1, '#0e141e');
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = wellGrad;
        ctx.fill();

        // Outer metallic ring bezel
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        if (isMatched && targetStyle) {
          ctx.strokeStyle = targetStyle.light;
          ctx.lineWidth = 5;
        } else if (targetStyle) {
          ctx.strokeStyle = targetStyle.mid;
          ctx.lineWidth = 4.2;
        } else if (isSelected || isHoveredDest) {
          ctx.strokeStyle = '#f8dfa2';
          ctx.lineWidth = 4;
        } else {
          ctx.strokeStyle = '#607089';
          ctx.lineWidth = 3.5;
        }
        ctx.stroke();

        // Inner dashed brass accent on spare (non-target) rings
        if (!targetStyle) {
          ctx.beginPath();
          ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
          ctx.setLineDash([4, 5]);
          ctx.strokeStyle = isValidDest ? 'rgba(248, 223, 162, 0.55)' : 'rgba(130, 148, 178, 0.26)';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          // Subtle target emblem etched inside the lock ring
          ctx.globalAlpha = isMatched ? 0.35 : 0.78;
          this._drawSymbol(ctx, targetStyle.symbol, 0, 0, r * 0.36, targetStyle.mid);
          ctx.globalAlpha = 1;
        }

        ctx.restore();
      }
    }

    _drawKeys(ctx, state) {
      let draggedEntry = null;

      for (let i = 0; i < state.keys.length; i++) {
        const keyId = state.keys[i];
        if (!keyId) continue;

        const basePos = this.nodePositions[i];
        let x = basePos.x;
        let y = basePos.y;
        let scale = 1;
        let angle = -0.35;

        // Check active slide animation
        const anim = state.slideAnim;
        if (anim && anim.to === i) {
          const fromPos = this.nodePositions[anim.from];
          const t = Utils.easeOutCubic(Utils.clamp(anim.elapsed / anim.duration, 0, 1));
          x = Utils.lerp(fromPos.x, basePos.x, t);
          y = Utils.lerp(fromPos.y, basePos.y, t);
          scale = 1 + Math.sin(t * Math.PI) * 0.14;
        }

        // Handle active pointer drag on top layer
        if (state.dragNode === i && state.dragPos) {
          draggedEntry = { keyId, x: state.dragPos.x, y: state.dragPos.y, scale: 1.15, angle: -0.2 };
          continue;
        }

        const isSelected = state.selectedNode === i;
        const isMatched = state.level.nodes[i].target === keyId;
        if (isSelected) {
          scale = 1.1 + Math.sin(this.time * 6) * 0.03;
          angle = -0.22 + Math.sin(this.time * 4) * 0.06;
        } else if (state.hoverNode === i && !state.completed) {
          scale = 1.06;
        }

        this._drawKey(ctx, keyId, x, y, scale, angle, isSelected, isMatched);
      }

      if (draggedEntry) {
        this._drawKey(
          ctx,
          draggedEntry.keyId,
          draggedEntry.x,
          draggedEntry.y,
          draggedEntry.scale,
          draggedEntry.angle,
          true,
          false
        );
      }
    }

    _drawKey(ctx, keyId, x, y, scale, angle, selected, matched) {
      const style = KEY_STYLES[keyId];
      if (!style) return;
      const r = this.nodeRadius * 0.72;

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);

      // Selection aura
      if (selected) {
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(248, 223, 162, 0.85)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
      }

      ctx.rotate(angle);

      // Shadow
      ctx.save();
      ctx.translate(0, 5);
      this._traceKeyShape(ctx, r, style);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
      ctx.fill();
      ctx.restore();

      // Metallic gradient fill
      const grad = ctx.createLinearGradient(-r * 0.8, -r * 0.6, r * 0.9, r * 0.6);
      grad.addColorStop(0, style.light);
      grad.addColorStop(0.5, style.mid);
      grad.addColorStop(1, style.dark);

      this._traceKeyShape(ctx, r, style);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = matched ? 2.2 : 1.6;
      ctx.strokeStyle = matched ? '#ffffff' : 'rgba(15, 18, 24, 0.55)';
      ctx.stroke();

      // Key bow center cutout + emblem
      ctx.beginPath();
      ctx.arc(-r * 0.46, 0, r * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = '#121926';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      this._drawSymbol(ctx, style.symbol, -r * 0.46, 0, r * 0.19, style.light);

      ctx.restore();
    }

    _traceKeyShape(ctx, r, style) {
      const bowX = -r * 0.46;
      const bowR = r * 0.62;
      const bladeStart = bowX + bowR * 0.72;
      const bladeEnd = r * 1.15;
      const bladeHalfH = r * 0.16;

      ctx.beginPath();
      // Key bow (circular head)
      ctx.arc(bowX, 0, bowR, 0, Math.PI * 2);
      // Key shaft
      ctx.rect(bladeStart, -bladeHalfH, bladeEnd - bladeStart, bladeHalfH * 2);
      // Key teeth
      const toothCount = style.teeth.length;
      const toothSpan = (bladeEnd - bladeStart) * 0.58;
      const toothStart = bladeEnd - toothSpan - r * 0.04;
      const toothW = (toothSpan / toothCount) * 0.62;
      for (let i = 0; i < toothCount; i++) {
        const tx = toothStart + (i * toothSpan) / toothCount;
        const th = r * 0.36 * style.teeth[i];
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

    _drawPlayer(ctx, player, heldKeyId) {
      const r = player.radius;
      const bob = player.isMoving
        ? Math.abs(Math.sin(player.walkPhase)) * -3.5
        : Math.sin(player.idlePhase) * 1.8;
      const leanX = player.isMoving ? player.facingX * 2.2 : 0;
      const leanY = player.isMoving ? player.facingY * 1.5 : 0;

      ctx.save();
      ctx.translate(player.x, player.y);

      // Soft brass lantern aura on the arena floor
      const aura = ctx.createRadialGradient(0, 2, 2, 0, 2, r * 2.3);
      aura.addColorStop(0, 'rgba(247, 217, 146, 0.24)');
      aura.addColorStop(1, 'rgba(247, 217, 146, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 2, r * 2.3, 0, Math.PI * 2);
      ctx.fill();

      // Ground shadow (scales slightly with walk bob)
      const shadowScale = 1 - Math.abs(bob) * 0.03;
      ctx.beginPath();
      ctx.ellipse(0, r * 0.85, r * 0.86 * shadowScale, r * 0.36 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
      ctx.fill();

      // Apply idle/walk bob & directional lean
      ctx.translate(leanX, bob + leanY);

      // Subtle directional facing indicator ring on floor
      const faceAngle = Math.atan2(player.facingY, player.facingX);
      ctx.save();
      ctx.rotate(faceAngle);
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.16, -0.55, 0.55);
      ctx.strokeStyle = 'rgba(247, 217, 146, 0.45)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      // Explorer cloak / body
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

      // Inner hood / brass collar rim
      ctx.beginPath();
      ctx.arc(0, -r * 0.06, r * 0.68, 0, Math.PI * 2);
      ctx.fillStyle = '#0c121b';
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = 'rgba(247, 217, 146, 0.42)';
      ctx.stroke();

      // Directional glowing visor eyes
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

      // Held-key gem badge on satchel if a key is currently selected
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
     10. InputHandler (Pointer + Keyboard)
     ------------------------------------------------------------------------ */
  class InputHandler {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.cb = callbacks;
      this.activePointerId = null;
      this.startPos = null;
      this.dragging = false;
      this.keysDown = new Set();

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
    }

    _getCanvasPoint(ev) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: ev.clientX - rect.left,
        y: ev.clientY - rect.top
      };
    }

    _onPointerDown(ev) {
      if (this.activePointerId !== null) return;
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      this.activePointerId = ev.pointerId;
      const pt = this._getCanvasPoint(ev);
      this.startPos = pt;
      this.dragging = false;
      this.cb.onPointerDown(pt.x, pt.y);
    }

    _onPointerMove(ev) {
      const pt = this._getCanvasPoint(ev);
      if (this.activePointerId === ev.pointerId && this.startPos) {
        if (!this.dragging && Utils.dist(this.startPos.x, this.startPos.y, pt.x, pt.y) > 8) {
          this.dragging = true;
        }
        this.cb.onPointerDrag(pt.x, pt.y, this.dragging);
      } else {
        this.cb.onPointerHover(pt.x, pt.y);
      }
    }

    _onPointerUp(ev) {
      if (this.activePointerId !== ev.pointerId) return;
      const pt = this._getCanvasPoint(ev);
      const wasDragging = this.dragging;
      this.activePointerId = null;
      this.startPos = null;
      this.dragging = false;
      this.cb.onPointerUp(pt.x, pt.y, wasDragging);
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
    }

    getMovementVector() {
      let x = 0;
      let y = 0;
      if (this.keysDown.has('w') || this.keysDown.has('arrowup')) y -= 1;
      if (this.keysDown.has('s') || this.keysDown.has('arrowdown')) y += 1;
      if (this.keysDown.has('a') || this.keysDown.has('arrowleft')) x -= 1;
      if (this.keysDown.has('d') || this.keysDown.has('arrowright')) x += 1;
      return { x, y };
    }
  }

  /* ------------------------------------------------------------------------
     11. UIManager (Overlays, HUD & Level Select)
     ------------------------------------------------------------------------ */
  class UIManager {
    constructor() {
      this.app = document.getElementById('app');
      this.overlays = {
        title: document.getElementById('screenTitle'),
        levels: document.getElementById('screenLevels'),
        paused: document.getElementById('screenPaused'),
        complete: document.getElementById('screenComplete')
      };
      this.modals = {
        howto: document.getElementById('modalHowTo'),
        settings: document.getElementById('modalSettings'),
        credits: document.getElementById('modalCredits')
      };
      this.settingsEls = {
        sound: document.getElementById('toggleSound'),
        particles: document.getElementById('toggleParticles'),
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
        progressFill: document.getElementById('hudProgressFill'),
        score: document.getElementById('hudScore'),
        timer: document.getElementById('hudTimer'),
        moves: document.getElementById('hudMoves'),
        par: document.getElementById('hudPar'),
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

    closeAllModals() {
      for (const name of Object.keys(this.modals)) {
        this.setModal(name, false);
      }
    }

    syncSettings({ soundEnabled, particlesEnabled, hintsEnabled }) {
      this.settingsEls.sound.setAttribute('aria-checked', soundEnabled ? 'true' : 'false');
      this.settingsEls.particles.setAttribute('aria-checked', particlesEnabled ? 'true' : 'false');
      this.settingsEls.hints.setAttribute('aria-checked', hintsEnabled ? 'true' : 'false');
      this.app.classList.toggle('hints-hidden', !hintsEnabled);
    }

    setResetConfirmState(confirming) {
      const btn = this.settingsEls.resetBtn;
      btn.classList.toggle('is-confirm', confirming);
      btn.textContent = confirming ? 'Confirm?' : 'Reset';
    }

    updateHUD(engine, score = null) {
      const { matched, totalTargets } = engine.getMatchProgress();
      const pct = totalTargets > 0 ? Math.round((matched / totalTargets) * 100) : 0;
      this.hud.levelNum.textContent = `LVL ${engine.levelIndex + 1}`;
      this.hud.levelName.textContent = engine.level.name;
      this.hud.matched.textContent = `${matched}/${totalTargets}`;
      this.hud.progressFill.style.width = `${pct}%`;
      if (score !== null) {
        this.hud.score.textContent = String(score);
      }
      this.hud.moves.textContent = String(engine.moves);
      this.hud.par.textContent = String(engine.level.par);
      this.hud.btnUndo.disabled = !engine.canUndo();
      this.hintBar.textContent = engine.level.hint || 'Drag or tap a key to slide it along a chain.';
    }

    updateTimer(seconds) {
      this.hud.timer.textContent = Utils.formatTime(seconds);
    }

    updateArenaPanel(engine, selectedNode, onSelectKeyNode) {
      const { matched, totalTargets } = engine.getMatchProgress();
      const isUnlocked = engine.completed || (totalTargets > 0 && matched === totalTargets);

      // 1. Locked Exit Gate & Seal Pins
      this.arena.exitGate.classList.toggle('is-unlocked', isUnlocked);
      this.arena.exitBadge.textContent = isUnlocked ? 'UNLOCKED' : 'SEALED';
      this.arena.exitDesc.textContent = isUnlocked
        ? 'All seals aligned. Chamber vault is open!'
        : `Align ${totalTargets - matched} more ${totalTargets - matched === 1 ? 'key' : 'keys'} to unseal the exit.`;

      this.arena.exitPins.innerHTML = '';
      engine.level.nodes.forEach((node, idx) => {
        if (!node.target) return;
        const style = KEY_STYLES[node.target];
        const lit = engine.keys[idx] === node.target;
        const pin = document.createElement('span');
        pin.className = `exit-pin${lit ? ' is-lit' : ''}`;
        pin.title = `${style.label} Lock: ${lit ? 'Unlocked' : 'Sealed'}`;
        if (lit) {
          pin.style.backgroundColor = style.mid;
          pin.style.borderColor = style.light;
          pin.style.boxShadow = `0 0 10px ${style.glow}`;
        } else {
          pin.style.borderColor = style.mid;
        }
        this.arena.exitPins.appendChild(pin);
      });

      // 2. Key Collection & Inventory
      this.arena.invCount.textContent = `${matched}/${totalTargets}`;
      this.arena.invList.innerHTML = '';

      const symbolGlyph = {
        circle: '●',
        diamond: '◆',
        triangle: '▲',
        square: '■'
      };

      for (let i = 0; i < engine.keys.length; i++) {
        const keyId = engine.keys[i];
        if (!keyId) continue;
        const style = KEY_STYLES[keyId];
        const isMatched = engine.level.nodes[i].target === keyId;
        const isSelected = selectedNode === i;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `inv-key${isMatched ? ' is-locked' : ''}${isSelected ? ' is-selected' : ''}`;
        btn.setAttribute('role', 'listitem');
        btn.innerHTML = `
          <span class="inv-key__swatch" style="background: linear-gradient(135deg, ${style.light}, ${style.mid}); box-shadow: 0 0 8px ${style.glow};">${symbolGlyph[style.symbol] || '●'}</span>
          <span class="inv-key__info">
            <span class="inv-key__name">${style.label} Key</span>
            <span class="inv-key__state">${isMatched ? 'Locked ✓' : isSelected ? 'Held' : 'On Chain'}</span>
          </span>
        `;
        btn.addEventListener('click', () => onSelectKeyNode(i));
        this.arena.invList.appendChild(btn);
      }

      // 3. Player Area (Active Selection)
      const heldKeyId = selectedNode !== -1 ? engine.keys[selectedNode] : null;
      if (heldKeyId && KEY_STYLES[heldKeyId]) {
        const style = KEY_STYLES[heldKeyId];
        const validMoves = engine.getValidTargets(selectedNode).length;
        this.arena.playerCap.textContent = `${validMoves} ${validMoves === 1 ? 'link' : 'links'}`;
        this.arena.playerIcon.textContent = symbolGlyph[style.symbol] || '●';
        this.arena.playerIcon.style.background = `linear-gradient(135deg, ${style.light}, ${style.mid})`;
        this.arena.playerIcon.style.color = '#0b0e14';
        this.arena.playerIcon.style.borderColor = style.light;
        this.arena.playerName.textContent = `${style.label} Relic Key`;
        this.arena.playerHint.textContent = validMoves > 0
          ? 'Tap a highlighted empty ring to slide'
          : 'No open adjacent rings — move another key first';
      } else {
        this.arena.playerCap.textContent = isUnlocked ? 'Cleared' : 'Ready';
        this.arena.playerIcon.textContent = '—';
        this.arena.playerIcon.style.background = '';
        this.arena.playerIcon.style.color = '';
        this.arena.playerIcon.style.borderColor = '';
        this.arena.playerName.textContent = isUnlocked ? 'Chamber Unsealed' : 'No Key Held';
        this.arena.playerHint.textContent = isUnlocked
          ? 'Proceeding to next chamber...'
          : 'Tap a key on the chain or in your collection';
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
        const isUnlocked = idx <= unlocked;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `level-card${record ? ' is-complete' : ''}`;
        card.disabled = !isUnlocked;
        card.setAttribute('role', 'listitem');

        const stars = record ? record.stars : 0;
        let starHtml = '';
        for (let s = 1; s <= 3; s++) {
          starHtml += `<span class="star-glyph${s <= stars ? ' is-earned' : ''}">★</span>`;
        }

        card.innerHTML = `
          <span class="level-card__num">${isUnlocked ? idx + 1 : '🔒'}</span>
          <span class="level-card__name">${lvl.name}</span>
          <span class="level-card__stars" aria-label="${stars} of 3 stars">${starHtml}</span>
          <span class="level-card__meta">${record ? `Best: ${record.bestMoves} · Par ${lvl.par}` : `Par ${lvl.par}`}</span>
        `;

        if (isUnlocked) {
          card.addEventListener('click', () => onSelect(idx));
        }

        this.levelGrid.appendChild(card);
      });
    }

    showComplete({ level, moves, stars, record, hasNext }) {
      this.complete.badge.textContent = hasNext ? 'UNLOCKED' : 'ALL COMPLETE';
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
     12. GameApp (Main Controller & Loop)
     ------------------------------------------------------------------------ */
  class GameApp {
    constructor() {
      this.storage = new Storage(CONFIG.STORAGE_KEY);
      this.sound = new SoundEngine(this.storage.isMuted());
      this.particles = new ParticleSystem();
      this.engine = new PuzzleEngine(LEVELS);
      this.player = new PlayerCharacter();
      this.canvas = document.getElementById('gameCanvas');
      this.stage = document.getElementById('stage');
      this.renderer = new Renderer(this.canvas, this.particles);
      this.ui = new UIManager();

      this.screen = 'title';
      this.previousScreen = 'title';
      this.selectedNode = -1;
      this.hoverNode = -1;
      this.dragNode = -1;
      this.dragPos = null;
      this.slideAnim = null;
      this.winTimer = null;
      this.elapsedSeconds = 0;
      this.lastDisplayedSec = -1;
      this.lastTimestamp = 0;

      this._bindControls();
      this._initInput();
      this._handleResize();

      this.ui.setMuted(this.storage.isMuted());
      this.ui.syncSettings({
        soundEnabled: !this.storage.isMuted(),
        particlesEnabled: this.storage.areParticlesEnabled(),
        hintsEnabled: this.storage.areHintsEnabled()
      });
      this.ui.updateHUD(this.engine, this.storage.getScore());
      this.ui.updateTimer(0);
      this.ui.updateArenaPanel(this.engine, this.selectedNode, (idx) => this._selectKeyFromInventory(idx));
      this.ui.setScreen('title');
      this.resetConfirmTimer = null;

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
      this.renderer.syncNodePositions(this.engine.level);
      if (this.player.initialized) {
        this.player._resolveCollisions(
          this.renderer.getArenaBounds(),
          this.renderer.nodePositions,
          this.renderer.nodeRadius
        );
      }
    }

    _goTo(screen) {
      this.previousScreen = this.screen;
      this.screen = screen;
      this.ui.setScreen(screen);
      if (screen === 'levels') {
        this.ui.buildLevelGrid(LEVELS, this.storage, (idx) => {
          this.sound.unlock();
          this.sound.click();
          this.startLevel(idx);
        });
      }
      this._clearSelection();
    }

    _clearSelection() {
      this.selectedNode = -1;
      this.dragNode = -1;
      this.dragPos = null;
      this.canvas.style.cursor = 'default';
      if (this.ui) {
        this.ui.updateArenaPanel(this.engine, this.selectedNode, (idx) => this._selectKeyFromInventory(idx));
      }
    }

    _selectKeyFromInventory(nodeIdx) {
      if (this.screen !== 'playing' || this.engine.completed) return;
      if (!this.engine.keys[nodeIdx]) return;
      this.sound.unlock();
      this.selectedNode = nodeIdx;
      this.sound.pickup();
      this.ui.updateArenaPanel(this.engine, this.selectedNode, (idx) => this._selectKeyFromInventory(idx));
    }

    startLevel(index) {
      if (this.winTimer) {
        window.clearTimeout(this.winTimer);
        this.winTimer = null;
      }
      this.engine.loadLevel(index);
      this.particles.clear();
      this.slideAnim = null;
      this.elapsedSeconds = 0;
      this.lastDisplayedSec = 0;
      this._clearSelection();
      this.renderer.syncNodePositions(this.engine.level);
      this.player.spawn(
        this.renderer.getArenaBounds(),
        this.renderer.nodePositions,
        this.renderer.nodeRadius
      );
      this.ui.updateHUD(this.engine, this.storage.getScore());
      this.ui.updateTimer(0);
      this._goTo('playing');
    }

    restartLevel() {
      this.sound.unlock();
      this.sound.click();
      this.startLevel(this.engine.levelIndex);
      this.ui.showToast('Level reset');
    }

    undoMove() {
      if (this.screen !== 'playing') return;
      this.sound.unlock();
      if (this.engine.undo()) {
        this.sound.click();
        this.slideAnim = null;
        this._clearSelection();
        this.ui.updateHUD(this.engine, this.storage.getScore());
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
        soundEnabled: !this.storage.isMuted(),
        particlesEnabled: this.storage.areParticlesEnabled(),
        hintsEnabled: this.storage.areHintsEnabled()
      });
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
      this.ui.updateHUD(this.engine, this.storage.getScore());
      this.ui.updateTimer(0);
      this.ui.updateArenaPanel(this.engine, -1, (idx) => this._selectKeyFromInventory(idx));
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
      on('toggleSound', () => this.toggleMute());
      on('toggleParticles', () => this._toggleParticles());
      on('toggleHints', () => this._toggleHints());
      on('btnResetProgress', () => this._handleResetProgress());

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
      on('btnPauseLevels', () => {
        this.sound.click();
        this._goTo('levels');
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
    }

    _initInput() {
      this.input = new InputHandler(this.canvas, {
        onPointerDown: (x, y) => this._handlePointerDown(x, y),
        onPointerDrag: (x, y, isDragging) => this._handlePointerDrag(x, y, isDragging),
        onPointerHover: (x, y) => this._handlePointerHover(x, y),
        onPointerUp: (x, y, wasDragging) => this._handlePointerUp(x, y, wasDragging),
        onKeyDown: (key) => this._handleKeyDown(key),
        shouldPreventDefault: () => this.screen === 'playing' && !this.ui.getOpenModal()
      });
    }

    _handlePointerHover(x, y) {
      if (this.screen !== 'playing' || this.engine.completed) {
        this.hoverNode = -1;
        this.canvas.style.cursor = 'default';
        return;
      }
      const idx = this.renderer.hitTestNode(x, y);
      this.hoverNode = idx;
      if (idx !== -1 && (this.engine.keys[idx] || this.engine.canMove(this.selectedNode, idx))) {
        this.canvas.style.cursor = 'pointer';
      } else {
        this.canvas.style.cursor = 'default';
      }
    }

    _handlePointerDown(x, y) {
      if (this.screen !== 'playing' || this.engine.completed) return;
      this.sound.unlock();
      const idx = this.renderer.hitTestNode(x, y);

      if (idx === -1) {
        this._clearSelection();
        return;
      }

      // If a key is already selected and player taps a valid empty ring, move immediately
      if (this.selectedNode !== -1 && this.engine.canMove(this.selectedNode, idx)) {
        this._executeMove(this.selectedNode, idx);
        return;
      }

      // Otherwise select / prepare drag if this ring has a key
      if (this.engine.keys[idx]) {
        this.selectedNode = idx;
        this.dragNode = idx;
        this.dragPos = { x, y };
        this.canvas.style.cursor = 'grabbing';
        this.sound.pickup();
        this.ui.updateArenaPanel(this.engine, this.selectedNode, (i) => this._selectKeyFromInventory(i));
      } else {
        this._clearSelection();
      }
    }

    _handlePointerDrag(x, y, isDragging) {
      if (this.screen !== 'playing' || this.dragNode === -1) return;
      this.hoverNode = this.renderer.hitTestNode(x, y);
      if (isDragging) {
        this.dragPos = { x, y };
      }
    }

    _handlePointerUp(x, y, wasDragging) {
      if (this.screen !== 'playing') return;
      const from = this.dragNode;
      this.dragNode = -1;
      this.dragPos = null;
      this.canvas.style.cursor = 'default';

      if (from === -1) return;
      if (!wasDragging) return; // Keep key selected for tap-to-move

      const to = this.renderer.hitTestNode(x, y);
      if (to === from) return;
      if (to !== -1 && this.engine.canMove(from, to)) {
        this._executeMove(from, to);
      } else {
        this.sound.invalid();
        this.selectedNode = from;
      }
    }

    _executeMove(from, to) {
      const result = this.engine.move(from, to);
      if (!result.ok) {
        this.sound.invalid();
        return;
      }

      this._clearSelection();
      this.slideAnim = {
        from,
        to,
        elapsed: 0,
        duration: CONFIG.MOVE_ANIM_DURATION
      };

      const targetPos = this.renderer.nodePositions[to];
      const style = KEY_STYLES[result.keyId];

      if (result.matched) {
        this.sound.match();
        this.particles.spawnBurst(targetPos.x, targetPos.y, style.light, 16);
        this.particles.spawnRipple(targetPos.x, targetPos.y, style.mid, this.renderer.nodeRadius * 1.9);
      } else {
        this.sound.slide();
        this.particles.spawnRipple(targetPos.x, targetPos.y, 'rgba(248, 223, 162, 0.7)', this.renderer.nodeRadius * 1.45);
      }

      this.ui.updateHUD(this.engine, this.storage.getScore());
      this.ui.updateArenaPanel(this.engine, this.selectedNode, (idx) => this._selectKeyFromInventory(idx));

      if (result.isSolved) {
        const stars = Utils.computeStars(this.engine.moves, this.engine.level.par);
        const earnedPoints = Utils.computeScore(this.engine.moves, this.engine.level.par, this.elapsedSeconds);
        const totalScore = this.storage.addScore(earnedPoints);
        this.ui.updateHUD(this.engine, totalScore);

        const record = this.storage.recordCompletion(
          this.engine.level.id,
          this.engine.levelIndex,
          this.engine.moves,
          stars,
          LEVELS.length
        );
        const hasNext = this.engine.levelIndex < LEVELS.length - 1;

        this.sound.win();
        this.renderer.nodePositions.forEach((p, idx) => {
          const k = this.engine.keys[idx];
          const color = k ? KEY_STYLES[k].light : '#f8dfa2';
          this.particles.spawnBurst(p.x, p.y, color, 10);
        });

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
        if (key === 'e' || key === ' ') this._interactWithNearbyRing();
      } else if (this.screen === 'title' && (key === 'enter' || key === ' ')) {
        this.sound.unlock();
        this.startLevel(this.storage.getUnlockedIndex());
      }
    }

    _interactWithNearbyRing() {
      if (this.engine.completed) return;
      const idx = this.player.nearbyNode;
      if (idx === -1) return;
      this.sound.unlock();

      if (this.selectedNode !== -1 && this.engine.canMove(this.selectedNode, idx)) {
        this._executeMove(this.selectedNode, idx);
        return;
      }

      if (this.engine.keys[idx]) {
        this.selectedNode = idx;
        this.sound.pickup();
        this.ui.updateArenaPanel(this.engine, this.selectedNode, (i) => this._selectKeyFromInventory(i));
      } else if (this.selectedNode !== -1) {
        this.sound.invalid();
      }
    }

    _loop(timestamp) {
      if (!this.lastTimestamp) this.lastTimestamp = timestamp;
      const dt = Math.min((timestamp - this.lastTimestamp) / 1000, CONFIG.MAX_DT);
      this.lastTimestamp = timestamp;

      if (this.slideAnim) {
        this.slideAnim.elapsed += dt;
        if (this.slideAnim.elapsed >= this.slideAnim.duration) {
          this.slideAnim = null;
        }
      }

      if (this.screen === 'playing' && !this.ui.getOpenModal() && !this.engine.completed) {
        this.elapsedSeconds += dt;
        const wholeSec = Math.floor(this.elapsedSeconds);
        if (wholeSec !== this.lastDisplayedSec) {
          this.lastDisplayedSec = wholeSec;
          this.ui.updateTimer(wholeSec);
        }

        this.renderer.syncNodePositions(this.engine.level);
        this.player.update(
          dt,
          this.input.getMovementVector(),
          this.renderer.getArenaBounds(),
          this.renderer.nodePositions,
          this.renderer.nodeRadius
        );
      } else if (this.player.initialized && !this.engine.completed) {
        this.player.idlePhase += dt * 2.4;
      }

      this.particles.update(dt);

      const validTargetSet = new Set(
        this.screen === 'playing' && this.selectedNode !== -1
          ? this.engine.getValidTargets(this.selectedNode)
          : []
      );

      this.renderer.render(dt, {
        level: this.engine.level,
        keys: this.engine.keys,
        completed: this.engine.completed,
        selectedNode: this.selectedNode,
        hoverNode: this.hoverNode,
        dragNode: this.dragNode,
        dragPos: this.dragPos,
        slideAnim: this.slideAnim,
        validTargetSet,
        player: this.player,
        heldKeyId: this.selectedNode !== -1 ? this.engine.keys[this.selectedNode] : null,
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
