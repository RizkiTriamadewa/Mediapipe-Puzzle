/**
 * fruit_ninja.js — No MediaPipe. Mouse (PC) + Touch (HP/Tablet).
 * Performance: pre-rendered fruit cache, no shadowBlur in hot path,
 *              minimal save/restore, particle cap, trail throttle.
 */

(function () {
  'use strict';

  // ── LEVEL CONFIG ─────────────────────────────────────────────────
  // speed = multiplier VY lemparan. Level 1 pelan, naik bertahap ke level 10
  const LEVELS = [
    { scoreNeeded:   0, spawnMs: 2200, max:  4, bombChance: 0.05, speed: 0.55 }, // 1 santai
    { scoreNeeded:  10, spawnMs: 2000, max:  5, bombChance: 0.07, speed: 0.65 }, // 2
    { scoreNeeded:  22, spawnMs: 1800, max:  6, bombChance: 0.09, speed: 0.75 }, // 3
    { scoreNeeded:  38, spawnMs: 1600, max:  7, bombChance: 0.11, speed: 0.87 }, // 4
    { scoreNeeded:  58, spawnMs: 1400, max:  8, bombChance: 0.13, speed: 1.0  }, // 5 medium
    { scoreNeeded:  82, spawnMs: 1200, max:  9, bombChance: 0.15, speed: 1.15 }, // 6
    { scoreNeeded: 112, spawnMs: 1020, max: 10, bombChance: 0.18, speed: 1.3  }, // 7
    { scoreNeeded: 148, spawnMs:  840, max: 12, bombChance: 0.21, speed: 1.5  }, // 8
    { scoreNeeded: 190, spawnMs:  660, max: 13, bombChance: 0.24, speed: 1.72 }, // 9
    { scoreNeeded: 240, spawnMs:  500, max: 15, bombChance: 0.28, speed: 2.0  }, // 10 cepat
  ];
  const WIN_SCORE = 300;

  const FRUIT_DEFS = [
    { name: 'watermelon', emoji: '🍉', inner: '#f87171'  },
    { name: 'orange',     emoji: '🍊', inner: '#fde68a'  },
    { name: 'lemon',      emoji: '🍋', inner: '#fef9c3'  },
    { name: 'grape',      emoji: '🍇', inner: '#ddd6fe'  },
    { name: 'strawberry', emoji: '🍓', inner: '#fecdd3'  },
    { name: 'kiwi',       emoji: '🥝', inner: '#d9f99d'  },
    { name: 'mango',      emoji: '🥭', inner: '#fef3c7'  },
    { name: 'peach',      emoji: '🍑', inner: '#fde68a'  },
    { name: 'pineapple',  emoji: '🍍', inner: '#fef08a'  },
    { name: 'blueberry',  emoji: '🫐', inner: '#e0e7ff'  },
  ];

  // Physics (px / s)
  // Gravity rendah di level 1, naik per level lewat cfg.speed
  // Gravity efektif = GRAVITY_BASE * speed  → level 1 buah layang-layang pelan
  const GRAVITY_BASE     = 320;  // px/s² base (dikali speed per level)
  const THROW_TARGET_MIN = 0.50; // naik sampai 50% tinggi layar (minimum)
  const THROW_TARGET_MAX = 0.78; // naik sampai 78% tinggi layar (maximum, level tinggi)
  const THROW_VX_MAX     = 200;

  // Perf caps
  const MAX_PARTICLES = 120;
  const TRAIL_MIN_DIST = 6;   // px min move before adding trail point
  const TRAIL_TTL     = 100;  // ms

  // ── DOM ──────────────────────────────────────────────────────────
  const canvas        = document.getElementById('fn-canvas');
  const ctx           = canvas.getContext('2d', { alpha: true });
  const hudScore      = document.getElementById('fn-score');
  const hudLevelNum   = document.getElementById('fn-level-num');
  const hudLives      = document.getElementById('fn-lives');
  const levelBar      = document.getElementById('fn-level-bar');
  const lvlupEl       = document.getElementById('fn-lvlup');
  const countdownEl   = document.getElementById('fn-countdown');
  const countdownNum  = document.getElementById('fn-countdown-num');
  const overlayEl     = document.getElementById('fn-overlay');
  const overlayTitle  = document.getElementById('fn-overlay-title');
  const overlayReason = document.getElementById('fn-overlay-reason');
  const overlayScore  = document.getElementById('fn-overlay-score');
  const btnBack       = document.getElementById('fn-back');
  const btnRestart    = document.getElementById('fn-btn-restart');
  const btnHome2      = document.getElementById('fn-btn-home2');

  // ── FRUIT CACHE (pre-render to offscreen canvas) ─────────────────
  // Key: `${emoji}-${size}`, Value: HTMLCanvasElement
  const fruitCache = new Map();
  const bombCache  = new Map();

  function getFruitCanvas(fDef, r) {
    const key = `${fDef.name}-${r}`;
    if (fruitCache.has(key)) return fruitCache.get(key);

    const s  = Math.ceil(r * 2.4);
    const oc = document.createElement('canvas');
    oc.width = oc.height = s;
    const c  = oc.getContext('2d');
    const cx = s / 2, cy = s / 2;

    c.font         = `${Math.round(r * 1.8)}px serif`;
    c.textAlign    = 'center';
    c.textBaseline = 'middle';
    c.fillText(fDef.emoji, cx, cy + r * 0.05);

    fruitCache.set(key, oc);
    return oc;
  }

  function getBombCanvas(r) {
    const key = `bomb-${r}`;
    if (bombCache.has(key)) return bombCache.get(key);

    const s  = Math.ceil(r * 3.6); // extra space for fuse
    const oc = document.createElement('canvas');
    oc.width = oc.height = s;
    const oc2 = oc.getContext('2d');
    const cx = s / 2, cy = s * 0.62; // center body lower to fit fuse above

    // body gradient
    const bg = oc2.createRadialGradient(cx - r*0.3, cy - r*0.35, r*0.05, cx, cy, r);
    bg.addColorStop(0, '#777'); bg.addColorStop(1, '#111');
    oc2.beginPath(); oc2.arc(cx, cy, r, 0, Math.PI * 2);
    oc2.fillStyle = bg; oc2.fill();
    oc2.strokeStyle = '#2a2a2a'; oc2.lineWidth = 2; oc2.stroke();

    // highlight
    oc2.beginPath(); oc2.arc(cx - r*0.28, cy - r*0.3, r*0.18, 0, Math.PI*2);
    oc2.fillStyle = 'rgba(255,255,255,0.13)'; oc2.fill();

    // fuse
    oc2.save();
    oc2.strokeStyle = '#d97706'; oc2.lineWidth = 3; oc2.lineCap = 'round';
    oc2.beginPath();
    oc2.moveTo(cx + r*0.1, cy - r*0.92);
    oc2.bezierCurveTo(cx + r*0.5, cy - r*1.3, cx + r*0.8, cy - r*1.05, cx + r*0.65, cy - r*1.5);
    oc2.stroke();
    // spark (yellow dot, no shadow)
    oc2.fillStyle = '#fbbf24';
    oc2.beginPath(); oc2.arc(cx + r*0.65, cy - r*1.5, 5, 0, Math.PI*2); oc2.fill();
    // inner white
    oc2.fillStyle = '#fff9';
    oc2.beginPath(); oc2.arc(cx + r*0.65, cy - r*1.5, 2.5, 0, Math.PI*2); oc2.fill();
    oc2.restore();

    // emoji
    oc2.font = `${Math.round(r * 1.1)}px serif`;
    oc2.textAlign = 'center'; oc2.textBaseline = 'middle';
    oc2.fillText('💣', cx, cy + r*0.06);

    bombCache.set(key, oc);
    return oc;
  }

  // ── STATE ────────────────────────────────────────────────────────
  let gState     = 'idle';
  let score      = 0;
  let lives      = 3;
  let level      = 1;
  let objects    = [];
  let parts      = [];
  let spawnTid   = null;
  let animId     = null;
  let lastNow    = 0;
  let flashAlpha = 0;
  let flashColor = '#f87171';
  let gravity    = GRAVITY_BASE; // diupdate tiap getLvlCfg dipanggil

  // Per-pointer trails: Map<pointerId, {pts:[{x,y,t}], lastX, lastY}>
  const pointers = new Map();
  let cursorPos  = null;

  // ── RESIZE ───────────────────────────────────────────────────────
  function resize() {
    // canvas fills #fn-game-area which is flex:1 below the topbar
    const area = document.getElementById('fn-game-area');
    const w = area ? area.offsetWidth  : window.innerWidth;
    const h = area ? area.offsetHeight : window.innerHeight;
    canvas.width  = w || window.innerWidth;
    canvas.height = h || window.innerHeight;
    fruitCache.clear();
    bombCache.clear();
  }

  // ── PUBLIC API ───────────────────────────────────────────────────
  window.fnInit = function () {
    resize();
    resetAll();
    showCountdown();
  };

  window.fnStop = function () {
    gState = 'idle';
    clearTimeout(spawnTid);
    cancelAnimationFrame(animId);
    countdownEl.classList.remove('show');
    overlayEl.classList.remove('show');
    pointers.clear();
  };

  // ── RESET ────────────────────────────────────────────────────────
  function resetAll() {
    score = 0; lives = 3; level = 1;
    objects = []; parts = [];
    flashAlpha = 0; cursorPos = null;
    pointers.clear();
    clearTimeout(spawnTid);
    cancelAnimationFrame(animId);
    overlayEl.classList.remove('show');
    updateHUD();
  }

  // ── COUNTDOWN ────────────────────────────────────────────────────
  function showCountdown() {
    gState = 'countdown';
    countdownEl.classList.add('show');
    let n = 3;
    countdownNum.textContent = n;
    countdownNum.style.transition = 'transform .18s ease-out';

    const tick = () => {
      n--;
      if (n <= 0) { countdownEl.classList.remove('show'); beginPlaying(); return; }
      countdownNum.textContent = n;
      countdownNum.style.transform = 'scale(1.4)';
      setTimeout(() => { countdownNum.style.transform = 'scale(1)'; }, 180);
      setTimeout(tick, 900);
    };
    setTimeout(tick, 900);
  }

  function beginPlaying() {
    gState  = 'playing';
    lastNow = performance.now();
    scheduleSpawn();
    animId  = requestAnimationFrame(loop);
  }

  // ── SPAWN ────────────────────────────────────────────────────────
  function getLvlCfg() {
    const cfg = LEVELS[Math.min(level - 1, LEVELS.length - 1)];
    gravity = GRAVITY_BASE * cfg.speed; // gravity naik seiring level
    return cfg;
  }

  function spawnOne() {
    if (gState !== 'playing') return;
    const cfg  = getLvlCfg();
    if (objects.filter(o => !o.dead).length >= cfg.max) { scheduleSpawn(); return; }

    const isBomb = Math.random() < cfg.bombChance;
    const fDef   = isBomb ? null : FRUIT_DEFS[Math.floor(Math.random() * FRUIT_DEFS.length)];
    // snap radius to discrete sizes → reuse cache more
    const rRaw   = isBomb ? 30 : 26 + Math.floor(Math.random() * 5) * 4; // 26,30,34,38,42
    const r      = rRaw;
    const spd    = cfg.speed;
    const x      = r * 1.5 + Math.random() * (canvas.width - r * 3);
    // VY dihitung dari target ketinggian agar buah selalu naik ke tengah-atas layar.
    // speed hanya memperluas range target (level tinggi → naik lebih tinggi & lebih cepat).
    const targetMin = THROW_TARGET_MIN * canvas.height;
    const targetMax = (THROW_TARGET_MIN + (THROW_TARGET_MAX - THROW_TARGET_MIN) * spd) * canvas.height;
    const target = targetMin + Math.random() * (targetMax - targetMin);
    const vy     = -Math.sqrt(2 * gravity * target);
    const vx     = (Math.random() - 0.5) * 2 * THROW_VX_MAX * spd;

    objects.push({
      x, y: canvas.height + r + 10,
      vx, vy, r,
      fDef, isBomb,
      sliced: false, dead: false,
      rot: Math.random() * Math.PI * 2,
      rotV: (Math.random() - 0.5) * 3.5, // rad/s
      halfAlpha: 1,
      halves: null,
    });
    scheduleSpawn();
  }

  function scheduleSpawn() {
    clearTimeout(spawnTid);
    if (gState !== 'playing') return;
    const delay = getLvlCfg().spawnMs * (0.65 + Math.random() * 0.7);
    spawnTid = setTimeout(() => {
      spawnOne();
      if (Math.random() < 0.28) setTimeout(spawnOne, 260);
    }, delay);
  }

  // ── SLASH ────────────────────────────────────────────────────────
  function addPoint(pid, x, y) {
    const now = performance.now();
    let ptr = pointers.get(pid);
    if (!ptr) { ptr = { pts: [], lastX: x, lastY: y }; pointers.set(pid, ptr); }

    // distance throttle — skip tiny jitter
    const dx = x - ptr.lastX, dy = y - ptr.lastY;
    if (Math.hypot(dx, dy) < TRAIL_MIN_DIST && ptr.pts.length > 0) return;
    ptr.lastX = x; ptr.lastY = y;

    ptr.pts.push({ x, y, t: now });
    // trim old
    const cutoff = now - TRAIL_TTL;
    let i = 0; while (i < ptr.pts.length && ptr.pts[i].t < cutoff) i++;
    if (i) ptr.pts.splice(0, i);

    if (ptr.pts.length < 2) return;
    const a = ptr.pts[ptr.pts.length - 2];
    const b = ptr.pts[ptr.pts.length - 1];
    checkSlash(a, b);
  }

  function removePointer(pid) { pointers.delete(pid); }

  function checkSlash(a, b) {
    if (gState !== 'playing') return;
    for (const obj of objects) {
      if (obj.dead || obj.sliced) continue;
      if (segCircle(a, b, obj)) hitObj(obj);
    }
  }

  function segCircle(a, b, o) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const fx = a.x - o.x, fy = a.y - o.y;
    const A  = dx*dx + dy*dy;
    if (A < 1) return Math.hypot(fx, fy) <= o.r;
    const B  = 2*(fx*dx + fy*dy);
    const C  = fx*fx + fy*fy - o.r*o.r;
    const d  = B*B - 4*A*C;
    if (d < 0) return false;
    const sd = Math.sqrt(d);
    const t1 = (-B - sd)/(2*A), t2 = (-B + sd)/(2*A);
    return (t1 >= 0 && t1 <= 1) || (t2 >= 0 && t2 <= 1);
  }

  function hitObj(obj) {
    if (obj.isBomb) {
      obj.sliced = true; obj.dead = true;
      spawnExplosion(obj);
      endGame('bomb');
      return;
    }
    obj.sliced = true;
    spawnSplash(obj);
    score++;
    checkLevelUp();
    updateHUD();
  }

  // ── LEVEL ────────────────────────────────────────────────────────
  function checkLevelUp() {
    if (level >= 10) { if (score >= WIN_SCORE) endGame('win'); return; }
    if (score >= LEVELS[level].scoreNeeded) {
      level++;
      updateHUD();
      lvlupEl.textContent = `LEVEL ${Math.min(level,10)}!`;
      lvlupEl.style.opacity = '1';
      setTimeout(() => { lvlupEl.style.opacity = '0'; }, 1100);
      clearTimeout(spawnTid);
      scheduleSpawn();
    }
  }

  function endGame(reason) {
    gState = 'over';
    clearTimeout(spawnTid);
    overlayTitle.textContent  = reason === 'win' ? 'MENANG!' : 'GAME OVER';
    overlayTitle.className    = 'fn-overlay-title ' + (reason === 'win' ? 'win' : 'gameover');
    overlayReason.textContent = reason === 'bomb'  ? 'Kamu kena bom!'
                              : reason === 'lives' ? 'Nyawa habis!'
                              : 'Semua level selesai!';
    overlayScore.textContent  = score;
    overlayEl.classList.add('show');
  }

  // ── PARTICLES ────────────────────────────────────────────────────
  function spawnSplash(obj) {
    if (parts.length > MAX_PARTICLES - 20) parts.splice(0, 20);
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 130 + Math.random() * 280;
      parts.push({ x: obj.x, y: obj.y, vx: Math.cos(a)*s, vy: Math.sin(a)*s - 90,
        r: 3 + Math.random() * 6, color: obj.fDef.inner, life: 0.5 + Math.random() * 0.45 });
    }
    // halves animation
    obj.halves = [
      { ox: 0, oy: 0, vx: -190, vy: -70, rotOff: -0.55 },
      { ox: 0, oy: 0, vx:  190, vy: -70, rotOff:  0.55 },
    ];
    obj.halfAlpha = 1;
  }

  function spawnExplosion(obj) {
    if (parts.length > MAX_PARTICLES - 28) parts.splice(0, 28);
    for (let i = 0; i < 24; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 200 + Math.random() * 500;
      parts.push({ x: obj.x, y: obj.y, vx: Math.cos(a)*s, vy: Math.sin(a)*s - 110,
        r: 4 + Math.random() * 8,
        color: (i & 1) ? '#fbbf24' : '#f87171',
        life: 0.65 + Math.random() * 0.65 });
    }
    flashAlpha = 0.5; flashColor = '#f87171';
  }

  // ── HUD ──────────────────────────────────────────────────────────
  function updateHUD() {
    hudScore.textContent    = score;
    hudLevelNum.textContent = Math.min(level, 10);
    hudLives.innerHTML = '';
    for (let i = 0; i < 3; i++) {
      const h = document.createElement('span');
      h.className   = 'fn-heart' + (i >= lives ? ' lost' : '');
      h.textContent = '❤️';
      hudLives.appendChild(h);
    }
    const cfg  = getLvlCfg();
    const prev = cfg.scoreNeeded;
    const next = level < 10 ? LEVELS[level].scoreNeeded : WIN_SCORE;
    const pct  = prev === next ? 100 : Math.min(100, ((score - prev) / (next - prev)) * 100);
    levelBar.style.width = Math.max(0, pct) + '%';
  }

  // ── MAIN LOOP ────────────────────────────────────────────────────
  function loop(now) {
    if (gState !== 'playing') return;
    const dt = Math.min((now - lastNow) / 1000, 0.05);
    lastNow = now;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // bg ikut light/dark mode
    const isLight = document.body.classList.contains('light-mode');
    ctx.fillStyle = isLight ? '#e8edf8' : '#0d0d1f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    updateObjects(dt);
    updateParts(dt);
    drawObjects();
    drawParts();
    drawTrails();
    drawCursor();

    if (flashAlpha > 0) {
      ctx.globalAlpha = flashAlpha;
      ctx.fillStyle   = flashColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
      flashAlpha = Math.max(0, flashAlpha - dt * 4);
    }

    animId = requestAnimationFrame(loop);
  }

  // ── UPDATE ───────────────────────────────────────────────────────
  function updateObjects(dt) {
    let changed = false;
    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];

      if (obj.sliced && obj.halves) {
        obj.halfAlpha -= dt * 2.2;
        if (obj.halfAlpha <= 0) { obj.dead = true; obj.halves = null; changed = true; continue; }
        const h0 = obj.halves[0], h1 = obj.halves[1];
        h0.ox += h0.vx * dt; h0.oy += h0.vy * dt; h0.vy += gravity * dt;
        h1.ox += h1.vx * dt; h1.oy += h1.vy * dt; h1.vy += gravity * dt;
        continue;
      }
      if (obj.dead || obj.sliced) continue;

      obj.vy  += gravity * dt;
      obj.x   += obj.vx * dt;
      obj.y   += obj.vy * dt;
      obj.rot += obj.rotV * dt;

      // bounce off left / right walls
      if (obj.x - obj.r < 0) {
        obj.x  = obj.r;
        obj.vx = Math.abs(obj.vx) * 0.75;
        obj.rotV *= -0.8;
      } else if (obj.x + obj.r > canvas.width) {
        obj.x  = canvas.width - obj.r;
        obj.vx = -Math.abs(obj.vx) * 0.75;
        obj.rotV *= -0.8;
      }

      // bounce off top
      if (obj.y - obj.r < 0) {
        obj.y  = obj.r;
        obj.vy = Math.abs(obj.vy) * 0.6;
      }

      // fell off bottom → lose life
      if (obj.y > canvas.height + obj.r + 40) {
        obj.dead = true; changed = true;
        if (!obj.isBomb) {
          lives--;
          updateHUD();
          flashAlpha = 0.28; flashColor = '#f87171';
          if (lives <= 0) { endGame('lives'); return; }
        }
      }
    }
    if (changed) objects = objects.filter(o => !(o.dead && !o.halves));
  }

  function updateParts(dt) {
    for (const p of parts) {
      p.x   += p.vx * dt;
      p.y   += p.vy * dt;
      p.vy  += gravity * 0.4 * dt;
      p.life -= dt;
    }
    if (parts.length > MAX_PARTICLES) parts.splice(0, parts.length - MAX_PARTICLES);
    // remove dead (batch at end)
    let w = 0;
    for (let i = 0; i < parts.length; i++) { if (parts[i].life > 0) parts[w++] = parts[i]; }
    parts.length = w;
  }

  // ── DRAW OBJECTS ─────────────────────────────────────────────────
  function drawObjects() {
    for (const obj of objects) {
      if (obj.sliced && obj.halves) {
        ctx.globalAlpha = Math.max(0, obj.halfAlpha);
        // half 0
        ctx.save();
        ctx.translate(obj.x + obj.halves[0].ox, obj.y + obj.halves[0].oy);
        ctx.rotate(obj.rot + obj.halves[0].rotOff);
        drawHalf(obj, 0);
        ctx.restore();
        // half 1
        ctx.save();
        ctx.translate(obj.x + obj.halves[1].ox, obj.y + obj.halves[1].oy);
        ctx.rotate(obj.rot + obj.halves[1].rotOff);
        drawHalf(obj, 1);
        ctx.restore();
        ctx.globalAlpha = 1;
      } else if (!obj.sliced) {
        ctx.save();
        ctx.translate(obj.x, obj.y);
        ctx.rotate(obj.rot);
        // drawImage from cache — fastest path
        const oc = obj.isBomb ? getBombCanvas(obj.r) : getFruitCanvas(obj.fDef, obj.r);
        const hw = oc.width / 2, hh = oc.height / 2;
        ctx.drawImage(oc, -hw, -hh);
        ctx.restore();
      }
    }
  }

  function drawHalf(obj, idx) {
    const r = obj.r;
    ctx.save();
    ctx.beginPath();
    // clip left or right semi-circle
    if (idx === 0) ctx.arc(0, 0, r * 1.15, -Math.PI*0.5, Math.PI*0.5);
    else           ctx.arc(0, 0, r * 1.15,  Math.PI*0.5, Math.PI*1.5);
    ctx.closePath();
    ctx.clip();

    const oc = getFruitCanvas(obj.fDef, r);
    ctx.drawImage(oc, -oc.width/2, -oc.height/2);

    // inner juice tint (cheap, no shadow)
    ctx.fillStyle = obj.fDef.inner;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  // ── DRAW PARTICLES ───────────────────────────────────────────────
  function drawParts() {
    // batch by color to reduce fillStyle changes
    const byColor = new Map();
    for (const p of parts) {
      if (!byColor.has(p.color)) byColor.set(p.color, []);
      byColor.get(p.color).push(p);
    }
    for (const [color, ps] of byColor) {
      ctx.fillStyle = color;
      for (const p of ps) {
        const a = Math.max(0, Math.min(1, p.life));
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // ── DRAW TRAIL ───────────────────────────────────────────────────
  function drawTrails() {
    if (pointers.size === 0) return;
    const now = performance.now();
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';
    // no shadowBlur here — too expensive; use wide white line only
    for (const [, ptr] of pointers) {
      const pts = ptr.pts;
      if (pts.length < 2) continue;
      for (let i = 1; i < pts.length; i++) {
        const a   = pts[i-1], b = pts[i];
        const age = (now - b.t) / TRAIL_TTL;
        const frac = i / pts.length;
        const alpha = Math.max(0, (1 - age) * frac * 0.9);
        const w     = frac * 14 + 2;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = document.body.classList.contains('light-mode') ? '#1a1a2e' : '#ffffff';
        ctx.lineWidth   = w;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // ── CURSOR RING ──────────────────────────────────────────────────
  function drawCursor() {
    if (!cursorPos) return;
    const isLight = document.body.classList.contains('light-mode');
    ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.4)' : 'rgba(255,255,255,0.5)';
    ctx.lineWidth   = 1.5;
    ctx.beginPath();
    ctx.arc(cursorPos.x, cursorPos.y, 11, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ── INPUT ────────────────────────────────────────────────────────
  // Mouse — move = slash (no hold)
  canvas.addEventListener('mousemove', e => {
    cursorPos = { x: e.clientX, y: e.clientY };
    addPoint(-1, e.clientX, e.clientY);
  });
  canvas.addEventListener('mouseleave', () => {
    cursorPos = null;
    removePointer(-1);
  });

  // Touch — multi-finger, each gets own trail
  canvas.addEventListener('touchstart', e => {
    e.preventDefault();
    for (const t of e.changedTouches) addPoint(t.identifier, t.clientX, t.clientY);
  }, { passive: false });

  canvas.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      cursorPos = { x: t.clientX, y: t.clientY };
      addPoint(t.identifier, t.clientX, t.clientY);
    }
  }, { passive: false });

  canvas.addEventListener('touchend', e => {
    e.preventDefault();
    for (const t of e.changedTouches) removePointer(t.identifier);
    if (e.touches.length === 0) cursorPos = null;
  }, { passive: false });

  canvas.addEventListener('touchcancel', e => {
    for (const t of e.changedTouches) removePointer(t.identifier);
    cursorPos = null;
  });

  // ── NAVIGATION ───────────────────────────────────────────────────
  function goHome() {
    window.fnStop();
    if (window._appShowScreen) window._appShowScreen('landing');
    else {
      document.getElementById('fruitninja-screen').classList.remove('active');
      document.getElementById('landing-screen').classList.add('active');
    }
  }

  btnBack.addEventListener('click', goHome);
  btnHome2.addEventListener('click', goHome);
  btnRestart.addEventListener('click', () => { resetAll(); showCountdown(); });

  const btnReset = document.getElementById('fn-btn-reset');
  if (btnReset) btnReset.addEventListener('click', () => { resetAll(); showCountdown(); });

  window.addEventListener('resize', resize);

})();
