(() => {
  'use strict';

  // ─── CONFIG ──────────────────────────────────────────────────────
  const GRID        = 4;
  const SNAP_DIST   = 40;            // px snap ke slot (board pixels)
  const PIECE_SIZE  = 560 / GRID;    // logical source size
  const HAND_PINCH_ON  = 0.045;       // dist < this → start pinch
  const HAND_PINCH_OFF = 0.065;       // dist > this → release pinch (hysteresis gap)
  const HAND_FPS    = 20;             // throttle mediapipe to 20fps
  const HAND_INTERVAL = 1000 / HAND_FPS;
  const HAND_LOST_FRAMES = 6;         // tolerate ~6 dropped frames (~300ms) before releasing
  const LM_SMOOTH   = 0.5;            // EMA factor for landmark smoothing (higher = more responsive)
  const LM_STALE_MS = 400;            // hide skeleton if no new landmarks for this long

  // ─── STATE ──────────────────────────────────────────────────────
  const state = {
    screen: 'landing',               // 'landing' | 'game' | 'photobooth'
    image: null,                      // HTMLImageElement
    pieces: [],                       // [{ id, img, slotId, x, y, placed, slotOccupied }]
    slots: [],                        // board slot positions
    trayPieceSize: 0,                 // piece size in tray (px), for restore after evict
    dragging: null,                   // piece being dragged
    dragOffset: { x: 0, y: 0 },
    pointerId: null,
    boardEl: null,
    boardRect: null,
    trayEl: null,
    pieceEls: new Map(),              // id → element
    placedCount: 0,
    startTime: 0,
    timerInterval: null,
    handTracking: false,
    handStream: null,
    handVideo: null,
    pinchPos: { x: 0, y: 0 },
    pinching: false,
    wasPinching: false,
    pinchLostFrames: 0,              // hysteresis: frames since pinch lost
    lastLandmarks: null,             // most recent smoothed landmarks (for redraw)
    smoothLandmarks: null,          // EMA-smoothed landmarks
    lastHandTs: 0,                  // timestamp of last successful hand detection
    handLostFrames: 0,              // consecutive no-hand frames
    // photobooth
    pbStream: null,
    pbHandTracking: false,
    pbManualBlur: false,
    pbGrid: '1x3h',
    pbFrame: 'minimal',
    pbFrameColor: '#ffffff',
    pbFrameGradient: null,
    pbEffect: 'none',
    pbVignette: false,
    pbGrain: false,
    pbLeak: false,
  };

  // ─── DOM ────────────────────────────────────────────────────────
  const $  = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const landing     = $('#landing-screen');
  const game        = $('#game-screen');
  const photobooth  = $('#photobooth-screen');
  const board       = $('#board');
  const tray        = $('#tray');
  const refCanvas   = $('#reference-canvas');
  const refCtx      = refCanvas.getContext('2d');
  const winModal    = $('#win-modal');
  const toast       = $('#toast');
  const webcamOverlay  = $('#webcam-overlay');
  const webcamCanvas   = $('#webcam-canvas');
  const webcamCtx      = webcamCanvas.getContext('2d');
  const pinchIndicator = $('#pinch-indicator');
  const webcamStatus   = $('#webcam-status');
  const confettiCanvas = $('#confetti-canvas');
  const confettiCtx    = confettiCanvas.getContext('2d');

  // Photobooth DOM
  const pbVideo        = $('#pb-video');
  const pbCanvas       = $('#pb-canvas');
  const pbCtx          = pbCanvas.getContext('2d');
  const pbHandCanvas   = $('#pb-hand-canvas');
  const pbHandCtx      = pbHandCanvas.getContext('2d');
  const pbStatus       = $('#pb-status');
  const pbGallery      = $('#pb-gallery');
  const pbPreviewCanvas = $('#pb-preview-canvas');
  const pbPreviewCtx   = pbPreviewCanvas.getContext('2d');

  // ─── SOUND (photobooth only) ─────────────────────────────────────
  const vSound = new Audio('fotokitablur.mp3');
  vSound.loop = true;

  // ─── V GESTURE — hanya untuk photobooth ─────────────────────────
  let vGestureActive = false;

  function setVGesture(active) {
    if (active === vGestureActive) return;
    vGestureActive = active;
    pbCanvas.style.filter     = (active || state.pbManualBlur) ? 'blur(4px)' : '';
    pbHandCanvas.style.filter = (active || state.pbManualBlur) ? 'blur(4px)' : '';
    if (active) {
      vSound.currentTime = 0;
      vSound.play().catch(() => {});
    } else if (!state.pbManualBlur) {
      vSound.pause();
      vSound.currentTime = 0;
    }
  }

  // ─── HELPERS ────────────────────────────────────────────────────
  const lerp  = (a, b, t) => a + (b - a) * t;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const rand  = (min, max) => Math.random() * (max - min) + min;

  function toastShow(msg, type = '') {
    toast.textContent = msg;
    toast.className   = 'toast show ' + type;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('show'), 2500);
  }

  // ─── SCREEN SWITCH ──────────────────────────────────────────────
  function showScreen(name) {
    state.screen = name;
    landing.classList.toggle('active',    name === 'landing');
    game.classList.toggle('active',       name === 'game');
    photobooth.classList.toggle('active', name === 'photobooth');
    const fnScreen = document.getElementById('fruitninja-screen');
    if (fnScreen) fnScreen.classList.toggle('active', name === 'fruitninja');

    if (name === 'landing') {
      stopTimer();
      if (state.handTracking) stopHandTracking();
      if (state.pbHandTracking) stopPhotoBooth();
      resetGameState();
      // stop fruit ninja if running
      if (window.fnStop) window.fnStop();
      if (window.lucide) window.lucide.createIcons();
    }
  }

  // ─── FRUIT NINJA BUTTON ─────────────────────────────────────────
  const btnGoFruitNinja = document.getElementById('btn-go-fruitninja');
  if (btnGoFruitNinja) {
    btnGoFruitNinja.addEventListener('click', () => {
      showScreen('fruitninja');
      if (window.fnInit) window.fnInit();
    });
  }

  // Expose showScreen so fruit_ninja.js can navigate back
  window._appShowScreen = showScreen;

  function resetGameState() {
    state.pieces.forEach(p => {
      p.placed = false;
      p.slotOccupied = undefined;
      p._handHeld = false;
    });
    state.pieceEls.forEach(el => el.remove());
    state.pieceEls.clear();
    state.pieces = [];
    state.placedCount = 0;
    state.dragging = null;
    if (board) board.innerHTML = '';
    if (tray) tray.innerHTML = '';
    updateStats();
  }

  // ─── IMAGE LOADING ──────────────────────────────────────────────
  async function loadImageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload  = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = url;
    });
  }

  async function getRandomImage() {
    const url = `https://picsum.photos/560/560?random=${Date.now()}`;
    return loadImageFromUrl(url);
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = e => {
        const img = new Image();
        img.onload  = () => resolve(img);
        img.onerror = () => reject(new Error('Invalid image'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }

  function getCroppedPieces(image) {
    const size = GRID * PIECE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    const ratio = Math.max(size / image.width, size / image.height);
    const w = image.width  * ratio;
    const h = image.height * ratio;
    const x = (size - w) / 2;
    const y = (size - h) / 2;
    ctx.drawImage(image, x, y, w, h);

    refCtx.clearRect(0, 0, refCanvas.width, refCanvas.height);
    refCtx.drawImage(canvas, 0, 0, refCanvas.width, refCanvas.height);

    const pieces = [];
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        const pieceCanvas = document.createElement('canvas');
        pieceCanvas.width = PIECE_SIZE;
        pieceCanvas.height = PIECE_SIZE;
        const pctx = pieceCanvas.getContext('2d');
        pctx.drawImage(canvas,
          col * PIECE_SIZE, row * PIECE_SIZE, PIECE_SIZE, PIECE_SIZE,
          0, 0, PIECE_SIZE, PIECE_SIZE);
        pieces.push({
          id: row * GRID + col,
          slotId: row * GRID + col,
          dataUrl: pieceCanvas.toDataURL(),
        });
      }
    }
    return pieces;
  }

  // ─── BOARD SETUP ────────────────────────────────────────────────
  function setupBoard() {
    board.innerHTML = '';
    const rect = board.getBoundingClientRect();
    state.boardRect = rect;

    const cellW = rect.width  / GRID;
    const cellH = rect.height / GRID;

    state.slots = [];
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        const slot = document.createElement('div');
        slot.className = 'slot';
        slot.dataset.id = row * GRID + col;
        board.appendChild(slot);
        state.slots.push({
          id: row * GRID + col,
          x: col * cellW,
          y: row * cellH,
          w: cellW,
          h: cellH,
          el: slot,
        });
      }
    }
  }

  // ─── PIECES SETUP ───────────────────────────────────────────────
  function setupPieces() {
    state.pieceEls.forEach(el => el.remove());
    state.pieceEls.clear();

    const trayRect = tray.getBoundingClientRect();
    const pieceSize = Math.max(60, Math.floor(trayRect.height - 24));
    state.trayPieceSize = pieceSize;

    // shuffle piece order
    const shuffled = [...state.pieces];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    shuffled.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'piece';
      el.dataset.id = p.id;
      el.style.width    = pieceSize + 'px';
      el.style.height   = pieceSize + 'px';
      el.style.flexShrink = '0';
      el.style.position = 'relative';
      el.style.animationDelay = (i * 0.04) + 's';

      const img = document.createElement('img');
      img.src = p.dataUrl;
      img.draggable = false;
      el.appendChild(img);

      // store tray-relative coords as 0,0 (not used for tray display anymore)
      p.x = 0;
      p.y = 0;

      attachDragHandlers(el, p);
      tray.appendChild(el);
      state.pieceEls.set(p.id, el);
    });
  }

  // ─── DRAG HANDLERS ──────────────────────────────────────────────
  function attachDragHandlers(el, piece) {
    el.addEventListener('pointerdown', (e) => onDragStart(e, el, piece));
  }

  function onDragStart(e, el, piece) {
    if (piece.placed) return;
    e.preventDefault();
    if (piece.slotOccupied !== undefined) {
      const prevSlot = state.slots[piece.slotOccupied];
      if (prevSlot) prevSlot.el.classList.remove('placed');
      piece.slotOccupied = undefined;
    }
    el.style.width  = state.trayPieceSize + 'px';
    el.style.height = state.trayPieceSize + 'px';
    state.dragging = piece;
    state.pointerId = e.pointerId;

    const rect = el.getBoundingClientRect();
    state.dragOffset.x = e.clientX - rect.left;
    state.dragOffset.y = e.clientY - rect.top;

    el.style.position = 'fixed';
    el.style.left = rect.left + 'px';
    el.style.top  = rect.top + 'px';
    el.classList.add('dragging');

    document.body.appendChild(el);

    el.setPointerCapture?.(e.pointerId);

    document.addEventListener('pointermove', onDragMove);
    document.addEventListener('pointerup',   onDragEnd);
    document.addEventListener('pointercancel', onDragEnd);

    highlightSlots(true);
  }

  function onDragMove(e) {
    if (!state.dragging) return;
    const el = state.pieceEls.get(state.dragging.id);
    if (!el) return;
    el.style.left = (e.clientX - state.dragOffset.x) + 'px';
    el.style.top  = (e.clientY - state.dragOffset.y) + 'px';

    const boardRect = state.boardRect;
    const cellW = boardRect.width  / GRID;
    const cellH = boardRect.height / GRID;
    const centerX = e.clientX - boardRect.left;
    const centerY = e.clientY - boardRect.top;
    const col = clamp(Math.floor(centerX / cellW), 0, GRID - 1);
    const row = clamp(Math.floor(centerY / cellH), 0, GRID - 1);
    const slotId = row * GRID + col;
    state.slots.forEach(s => s.el.classList.toggle('highlight', s.id === slotId));
  }

  function onDragEnd(e) {
    if (!state.dragging) return;
    const piece = state.dragging;
    const el = state.pieceEls.get(piece.id);

    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup',   onDragEnd);
    document.removeEventListener('pointercancel', onDragEnd);

    highlightSlots(false);

    const boardRect = state.boardRect;
    const cellW = boardRect.width  / GRID;
    const cellH = boardRect.height / GRID;
    const centerX = e.clientX - boardRect.left;
    const centerY = e.clientY - boardRect.top;

    if (centerX < 0 || centerX > boardRect.width ||
        centerY < 0 || centerY > boardRect.height) {
      el.classList.remove('dragging');
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      if (el.parentElement !== tray) tray.appendChild(el);
      el.style.position = 'relative';
      el.style.left = '';
      el.style.top  = '';
      state.dragging = null;
      return;
    }

    const col = clamp(Math.floor(centerX / cellW), 0, GRID - 1);
    const row = clamp(Math.floor(centerY / cellH), 0, GRID - 1);
    const slotId = row * GRID + col;
    const slot = state.slots[slotId];

    // Check if slot is occupied by another piece — evict it back to tray
    const occupant = state.pieces.find(p => p.slotOccupied === slotId && p.id !== piece.id);    if (occupant) {
      const occupantEl = state.pieceEls.get(occupant.id);
      if (occupant.placed) state.placedCount = Math.max(0, state.placedCount - 1);
      occupant.placed = false;
      occupant.slotOccupied = undefined;
      occupantEl.classList.remove('placed', 'snapping');
      slot.el.classList.remove('placed');
      occupantEl.style.width  = state.trayPieceSize + 'px';
      occupantEl.style.height = state.trayPieceSize + 'px';
      if (occupantEl.parentElement !== tray) tray.appendChild(occupantEl);
      occupantEl.style.position = 'relative';
      occupantEl.style.left = '';
      occupantEl.style.top  = '';
      updateStats();
    }

    const slotRect = slot.el.getBoundingClientRect();
    const isCorrect = (slotId === piece.id);
    piece.placed = isCorrect;       // only lock if correct slot
    piece.slotOccupied = slotId;
    el.classList.remove('dragging');
    el.classList.add('snapping');
    el.style.position = 'fixed';
    el.style.width  = slotRect.width  + 'px';
    el.style.height = slotRect.height + 'px';
    el.style.left = slotRect.left + 'px';
    el.style.top  = slotRect.top  + 'px';
    document.body.appendChild(el);

    setTimeout(() => {
      el.classList.remove('snapping');
      if (isCorrect) {
        el.classList.add('placed');
      }
    }, 300);

    if (isCorrect) {
      state.placedCount++;
      updateStats();
    }
    slot.el.classList.add('placed');
    state.dragging = null;

    if (!checkWin()) flashSlot(slot);
    return;
  }

  function checkWin() {
    if (state.placedCount < state.pieces.length) return false;
    const allCorrect = state.pieces.every(p => p.placed && p.slotOccupied === p.id);
    if (allCorrect) {
      setTimeout(showWin, 800);
      return true;
    }
    return false;
  }

  function highlightSlots(on) {
    state.slots.forEach(s => {
      if (!s.el.classList.contains('placed')) {
        s.el.classList.toggle('highlight', on);
      }
    });
  }

  function flashSlot(slot) {
    slot.el.animate(
      [
        { boxShadow: 'inset 0 0 0 0 var(--success)' },
        { boxShadow: 'inset 0 0 0 4px var(--success)' },
        { boxShadow: 'inset 0 0 0 0 var(--success)' },
      ],
      { duration: 500, easing: 'ease-out' }
    );
  }

  // ─── STATS / TIMER ──────────────────────────────────────────────
  function updateStats() {
    $('#stat-progress').textContent = `${state.placedCount} / ${state.pieces.length}`;
  }

  function startTimer() {
    state.startTime = Date.now();
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
      const m = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const s = String(elapsed % 60).padStart(2, '0');
      $('#stat-time').textContent = `${m}:${s}`;
    }, 1000);
  }

  function stopTimer() {
    clearInterval(state.timerInterval);
    const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
    const m = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const s = String(elapsed % 60).padStart(2, '0');
    $('#final-time').textContent = `${m}:${s}`;
  }

  // ─── SHUFFLE ────────────────────────────────────────────────────
  function shufflePieces() {
    state.pieces.forEach(p => {
      p.placed = false;
      p.slotOccupied = undefined;
      const el = state.pieceEls.get(p.id);
      if (!el) return;
      el.classList.remove('placed', 'snapping', 'dragging');
      el.style.position = 'relative';
      el.style.left = '';
      el.style.top  = '';
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      if (el.parentElement !== tray) tray.appendChild(el);
    });
    state.slots.forEach(s => s.el.classList.remove('placed'));
    state.placedCount = 0;
    updateStats();

    // re-shuffle DOM order
    const els = [...tray.querySelectorAll('.piece')];
    for (let i = els.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      tray.insertBefore(els[j], els[i]);
    }

    // re-trigger appear animation
    tray.querySelectorAll('.piece').forEach((el, i) => {
      el.style.animation = 'none';
      el.offsetHeight;
      el.style.animation = '';
      el.style.animationDelay = (i * 0.04) + 's';
    });

    toastShow('Puzzle di-shuffle ulang', 'success');
  }

  // ─── NEW GAME ───────────────────────────────────────────────────
  async function startNewGame(image) {
    if (state.handTracking) await stopHandTracking();
    showScreen('game');

    await new Promise(r => requestAnimationFrame(r));
    requestAnimationFrame(() => {
      setupBoard();
      const pieces = getCroppedPieces(image);
      state.pieces = pieces.map(p => ({ ...p, placed: false, x: 0, y: 0 }));
      setupPieces();
      state.placedCount = 0;
      updateStats();
      startTimer();
    });

    setTimeout(() => {
      if (!state.handTracking) startHandTracking();
    }, 600);
  }

  // ─── WIN ────────────────────────────────────────────────────────
  function showWin() {
    stopTimer();
    winModal.classList.add('show');
    launchConfetti();
  }

  function hideWin() {
    winModal.classList.remove('show');
    confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
  }

  // ─── CONFETTI ───────────────────────────────────────────────────
  let confettiParticles = [];
  let confettiRunning = false;

  function resizeConfetti() {
    const dpr = window.devicePixelRatio || 1;
    confettiCanvas.width  = confettiCanvas.offsetWidth  * dpr;
    confettiCanvas.height = confettiCanvas.offsetHeight * dpr;
    confettiCtx.scale(dpr, dpr);
  }

  function launchConfetti() {
    resizeConfetti();
    confettiParticles = [];
    const colors = ['#7c3aed', '#ec4899', '#06b6d4', '#f59e0b', '#10b981', '#ffffff'];
    for (let i = 0; i < 150; i++) {
      confettiParticles.push({
        x: confettiCanvas.offsetWidth / 2 + rand(-50, 50),
        y: confettiCanvas.offsetHeight / 2,
        vx: rand(-8, 8),
        vy: rand(-15, -5),
        g: 0.3,
        size: rand(4, 10),
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: rand(0, Math.PI * 2),
        vr: rand(-0.2, 0.2),
        life: 200,
      });
    }
    if (!confettiRunning) {
      confettiRunning = true;
      animateConfetti();
    }
  }

  function animateConfetti() {
    confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    confettiParticles.forEach(p => {
      p.vy += p.g;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      p.life--;
      confettiCtx.save();
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rot);
      confettiCtx.fillStyle = p.color;
      confettiCtx.globalAlpha = clamp(p.life / 100, 0, 1);
      confettiCtx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      confettiCtx.restore();
    });
    confettiParticles = confettiParticles.filter(p => p.life > 0 && p.y < confettiCanvas.offsetHeight + 50);
    if (confettiParticles.length > 0) {
      requestAnimationFrame(animateConfetti);
    } else {
      confettiRunning = false;
    }
  }


  function resizeWebcam() {
    if (!webcamOverlay || webcamOverlay.classList.contains('hidden')) return;
    const rect = webcamOverlay.getBoundingClientRect();
    webcamCanvas.width  = Math.max(1, Math.round(rect.width));
    webcamCanvas.height = Math.max(1, Math.round(rect.height));
  }

  function coverParams(vw, vh) {
    const cw = webcamCanvas.width;
    const ch = webcamCanvas.height;
    const scale = Math.max(cw / vw, ch / vh);
    return {
      cw, ch,
      dw: vw * scale,
      dh: vh * scale,
      dx: (cw - vw * scale) / 2,
      dy: (ch - vh * scale) / 2,
    };
  }

  // Map normalized landmark (0..1) → full viewport pixel for piece dragging.
  // We remap the "active zone" of the hand (margins trimmed) to fill the
  // full viewport so the user doesn't need to move to the extreme edges.
  const LM_MARGIN_X = 0.12;   // ignore outer 12% on each X side
  const LM_MARGIN_Y = 0.10;   // ignore outer 10% on each Y side
  function landmarkToViewport(nx, ny) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // mirror X then remap [margin … 1-margin] → [0 … vw/vh]
    const mx = 1 - nx;   // mirror
    const rx = (mx - LM_MARGIN_X) / (1 - 2 * LM_MARGIN_X);
    const ry = (ny - LM_MARGIN_Y) / (1 - 2 * LM_MARGIN_Y);
    return {
      x: Math.max(0, Math.min(vw, rx * vw)),
      y: Math.max(0, Math.min(vh, ry * vh)),
    };
  }

  async function startHandTracking() {
    if (typeof Hands === 'undefined') {
      toastShow('MediaPipe tidak tersedia', 'error');
      return;
    }
    try {
      webcamStatus.textContent = 'Mengaktifkan webcam…';
      webcamOverlay.classList.remove('hidden');
      resizeWebcam();
      window.addEventListener('resize', resizeWebcam);
      $('#btn-hand').classList.add('active');

      const video = $('#webcam-video');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user' },
        audio: false
      });
      video.srcObject = stream;
      state.handStream = stream;
      state.handVideo  = video;

      await new Promise(resolve => {
        video.onloadedmetadata = resolve;
      });
      await video.play();

    state.handTracking = true;
    const drawVideoLoop = () => {
        if (!state.handTracking) return;
        if (video.readyState >= 2) {
          const vw = video.videoWidth  || 320;
          const vh = video.videoHeight || 240;
          const { cw, ch, dw, dh, dx, dy } = coverParams(vw, vh);
          webcamCtx.clearRect(0, 0, cw, ch);
          webcamCtx.save();
          webcamCtx.translate(cw, 0);
          webcamCtx.scale(-1, 1);
          webcamCtx.drawImage(video, dx, dy, dw, dh);
          webcamCtx.restore();
          // Redraw skeleton from stored landmarks every video frame (~60fps)
          // so it doesn't blink between MediaPipe results (~20fps).
          const lm = state.smoothLandmarks;
          if (lm && (performance.now() - state.lastHandTs) < LM_STALE_MS) {
            const mx = x => cw - (dx + x * dw);
            const my = y => dy + y * dh;
            drawHandSkeleton(lm, mx, my);
          }
        }
        requestAnimationFrame(drawVideoLoop);
      };
      requestAnimationFrame(drawVideoLoop);

      webcamStatus.textContent = 'Memuat model MediaPipe…';

      const hands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`
      });
      hands.setOptions({
        maxNumHands: 1,
        modelComplexity: 0,
        minDetectionConfidence: 0.6,
        minTrackingConfidence: 0.5,
      });

      hands.onResults(onHandResults);

      await hands.initialize();
      webcamStatus.textContent = 'Hand tracking aktif';

      // Throttled MediaPipe loop – ~20fps
      let lastSend = 0;
      const processLoop = (ts) => {
        if (!state.handTracking) return;
        if (ts - lastSend >= HAND_INTERVAL && video.readyState >= 2) {
          lastSend = ts;
          hands.send({ image: video }).catch(() => {});
        }
        requestAnimationFrame(processLoop);
      };
      requestAnimationFrame(processLoop);

    } catch (err) {
      console.error(err);
      toastShow('Webcam tidak dapat diakses: ' + err.message, 'error');
      window.removeEventListener('resize', resizeWebcam);
      webcamOverlay.classList.add('hidden');
      $('#btn-hand').classList.remove('active');
      state.handTracking = false;
    }
  }

  async function stopHandTracking() {
    state.handTracking = false;
    if (state.handStream) {
      state.handStream.getTracks().forEach(t => t.stop());
      state.handStream = null;
    }
    window.removeEventListener('resize', resizeWebcam);
    webcamOverlay.classList.add('hidden');
    $('#btn-hand').classList.remove('active');
    state.wasPinching = false;
    state.pinching = false;
    state.smoothLandmarks = null;
    state.lastLandmarks = null;
    state.handLostFrames = 0;
    if (state.dragging && state.dragging._handHeld) {
      const el = state.pieceEls.get(state.dragging.id);
      el.classList.remove('dragging');
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      if (el.parentElement !== tray) tray.appendChild(el);
      el.style.position = 'relative';
      el.style.left = '';
      el.style.top  = '';
      state.dragging._handHeld = false;
      state.dragging = null;
    }
  }

  function onHandResults(results) {
    if (state.screen !== 'game') return;

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      state.handLostFrames = 0;
      state.lastHandTs = performance.now();
      const lm = results.multiHandLandmarks[0];

      // EMA smoothing to reduce per-frame jitter
      const sm = state.smoothLandmarks;
      const smoothed = (sm && sm.length === lm.length)
        ? lm.map((p, i) => ({
            x: lerp(sm[i].x, p.x, LM_SMOOTH),
            y: lerp(sm[i].y, p.y, LM_SMOOTH),
            z: lerp(sm[i].z || 0, p.z || 0, LM_SMOOTH),
          }))
        : lm.map(p => ({ x: p.x, y: p.y, z: p.z || 0 }));
      state.smoothLandmarks = smoothed;
      state.lastLandmarks = smoothed;

      // Skeleton is now redrawn every video frame in drawVideoLoop using the
      // stored landmarks above, so it no longer blinks between MediaPipe
      // results (~20fps) and the 60fps video loop.

      const thumb = smoothed[4];  // THUMB_TIP
      const index = smoothed[8];  // INDEX_FINGER_TIP
      const dist  = Math.hypot(thumb.x - index.x, thumb.y - index.y);
      const cx    = (thumb.x + index.x) / 2;
      const cy    = (thumb.y + index.y) / 2;

      // Hysteresis: separate on/off thresholds prevent flicker near the limit
      if (state.pinching) {
        if (dist > HAND_PINCH_OFF) state.pinching = false;
      } else {
        if (dist < HAND_PINCH_ON) state.pinching = true;
      }

      const vp = landmarkToViewport(cx, cy);
      pinchIndicator.style.left = vp.x + 'px';
      pinchIndicator.style.top  = vp.y + 'px';
      pinchIndicator.classList.toggle('active', state.pinching);

      state.pinchPos = { x: vp.x, y: vp.y };

      if (state.screen === 'game') {
        handleHandGesture();
      }
    } else {
      // Hand-loss hysteresis: tolerate brief detection gaps before releasing.
      state.handLostFrames++;
      if (state.handLostFrames < HAND_LOST_FRAMES) return;
      pinchIndicator.classList.remove('active');
      state.smoothLandmarks = null;
      state.lastLandmarks = null;
      if (state.pinching) {
        state.pinching = false;
        if (state.dragging && state.dragging._handHeld) {
          const el = state.pieceEls.get(state.dragging.id);
          simulateHandRelease(el, state.dragging);
        }
      }
      state.wasPinching = false;
    }
  }

  function drawHandSkeleton(lm, mx, my) {
    const conns = [
      [0,1],[1,2],[2,3],[3,4],
      [0,5],[5,6],[6,7],[7,8],
      [5,9],[9,10],[10,11],[11,12],
      [9,13],[13,14],[14,15],[15,16],
      [13,17],[17,18],[18,19],[19,20],
      [0,17],
    ];
    webcamCtx.strokeStyle = '#ec4899';
    webcamCtx.lineWidth = 3;
    webcamCtx.beginPath();
    conns.forEach(([a,b]) => {
      webcamCtx.moveTo(mx(lm[a].x), my(lm[a].y));
      webcamCtx.lineTo(mx(lm[b].x), my(lm[b].y));
    });
    webcamCtx.stroke();

    webcamCtx.fillStyle = '#06b6d4';
    lm.forEach((p, i) => {
      if ([4, 8, 12, 16, 20].includes(i)) {
        webcamCtx.beginPath();
        webcamCtx.arc(mx(p.x), my(p.y), 6, 0, Math.PI * 2);
        webcamCtx.fill();
      }
    });

    const thumb = lm[4], index = lm[8];
    webcamCtx.beginPath();
    webcamCtx.arc(mx((thumb.x + index.x) / 2), my((thumb.y + index.y) / 2), 10, 0, Math.PI * 2);
    webcamCtx.fillStyle = state.pinching ? '#10b981' : '#ec4899';
    webcamCtx.fill();
  }

  function handleHandGesture() {
    const { x, y } = state.pinchPos;
    const RELEASE_FRAMES = 4; // must lose pinch for 4 frames before dropping

    if (state.pinching && !state.wasPinching) {
      state.pinchLostFrames = 0;
      const el = findPieceAt(x, y);
      if (el) {
        const piece = state.pieces.find(p => p.id === parseInt(el.dataset.id));
        if (piece && !piece.placed) {
          if (piece.slotOccupied !== undefined) {
            const prevSlot = state.slots[piece.slotOccupied];
            if (prevSlot) prevSlot.el.classList.remove('placed');
            piece.slotOccupied = undefined;
          }
          el.style.width  = state.trayPieceSize + 'px';
          el.style.height = state.trayPieceSize + 'px';
          const rect = el.getBoundingClientRect();
          state.dragOffset.x = x - rect.left;
          state.dragOffset.y = y - rect.top;
          state.dragging = piece;
          piece._handHeld = true;
          el.classList.add('dragging');
          if (el.parentElement !== document.body) {
            const screenX = rect.left, screenY = rect.top;
            document.body.appendChild(el);
            el.style.position = 'fixed';
            el.style.left = screenX + 'px';
            el.style.top  = screenY + 'px';
          }
        }
      }
    }

    if (state.dragging) {
      if (state.pinching) {
        state.pinchLostFrames = 0;
        const el = state.pieceEls.get(state.dragging.id);
        if (el) {
          el.style.left = (x - state.dragOffset.x) + 'px';
          el.style.top  = (y - state.dragOffset.y) + 'px';
        }
      } else {
        state.pinchLostFrames++;
        if (state.pinchLostFrames >= RELEASE_FRAMES) {
          const el = state.pieceEls.get(state.dragging.id);
          if (el) simulateHandRelease(el, state.dragging);
          state.pinchLostFrames = 0;
        }
      }
    }

    state.wasPinching = state.pinching;
  }

  function findPieceAt(x, y) {
    // Iterate top-most first (those not placed & recently moved)
    const els = [...state.pieceEls.values()];
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (el.classList.contains('placed')) continue;
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return el;
      }
    }
    return null;
  }

  function simulateHandRelease(el, piece) {
    piece._handHeld = false;
    el.classList.remove('dragging');

    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top  + rect.height / 2;
    const boardRect = state.boardRect;
    const cellW = boardRect.width  / GRID;
    const cellH = boardRect.height / GRID;

    if (centerX >= boardRect.left && centerX <= boardRect.right &&
        centerY >= boardRect.top  && centerY <= boardRect.bottom) {

      const col = clamp(Math.floor((centerX - boardRect.left) / cellW), 0, GRID - 1);
      const row = clamp(Math.floor((centerY - boardRect.top)  / cellH), 0, GRID - 1);
      const slotId = row * GRID + col;
      const slot = state.slots[slotId];

      // Evict current occupant back to tray
      const occupant = state.pieces.find(p => p.slotOccupied === slotId && p.id !== piece.id);
      if (occupant) {
        const occupantEl = state.pieceEls.get(occupant.id);
        if (occupant.placed) state.placedCount = Math.max(0, state.placedCount - 1);
        occupant.placed = false;
        occupant.slotOccupied = undefined;
        occupantEl.classList.remove('placed', 'snapping');
        slot.el.classList.remove('placed');
        occupantEl.style.width  = state.trayPieceSize + 'px';
        occupantEl.style.height = state.trayPieceSize + 'px';
        if (occupantEl.parentElement !== tray) tray.appendChild(occupantEl);
        occupantEl.style.position = 'relative';
        occupantEl.style.left = '';
        occupantEl.style.top  = '';
        updateStats();
      }

      const slotRect = slot.el.getBoundingClientRect();
      const isCorrect = (slotId === piece.id);
      piece.placed = isCorrect;
      piece.slotOccupied = slotId;
      el.classList.add('snapping');
      el.style.position = 'fixed';
      el.style.width  = slotRect.width  + 'px';
      el.style.height = slotRect.height + 'px';
      el.style.left = slotRect.left + 'px';
      el.style.top  = slotRect.top  + 'px';
      document.body.appendChild(el);
      setTimeout(() => {
        el.classList.remove('snapping');
        if (isCorrect) el.classList.add('placed');
      }, 300);
      if (isCorrect) {
        state.placedCount++;
        updateStats();
      }
      slot.el.classList.add('placed');
      checkWin();
      state.dragging = null;
      return;
    }

    if (el.parentElement !== tray) {
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      tray.appendChild(el);
      el.style.position = 'relative';
    }
    el.style.left = '';
    el.style.top  = '';
    state.dragging = null;
  }

  // PHOTO BOOTH

  function pbResizeCanvas() {
    pbCanvas.width     = 640;
    pbCanvas.height    = 480;
    pbHandCanvas.width  = 640;
    pbHandCanvas.height = 480;
  }

  function pbCoverParams(vw, vh) {
    const cw = pbCanvas.width  || 640;
    const ch = pbCanvas.height || 480;
    const scale = Math.max(cw / vw, ch / vh);
    return {
      cw, ch,
      dw: vw * scale,
      dh: vh * scale,
      dx: (cw - vw * scale) / 2,
      dy: (ch - vh * scale) / 2,
    };
  }

  async function startPhotoBooth() {
    if (typeof Hands === 'undefined') {
      toastShow('MediaPipe tidak tersedia', 'error');
      return;
    }
    try {
      pbStatus.textContent = 'Mengaktifkan webcam…';
      pbResizeCanvas();
      window.addEventListener('resize', pbResizeCanvas);

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: false,
      });
      pbVideo.srcObject = stream;
      state.pbStream = stream;
      await new Promise(r => { pbVideo.onloadedmetadata = r; });
      await pbVideo.play();

      state.pbHandTracking = true;

      const drawLoop = () => {
        if (!state.pbHandTracking) return;
        if (pbVideo.readyState >= 2) {
          const vw = pbVideo.videoWidth  || 1280;
          const vh = pbVideo.videoHeight || 720;
          const { cw, ch, dw, dh, dx, dy } = pbCoverParams(vw, vh);
          pbCtx.clearRect(0, 0, cw, ch);
          pbCtx.save();
          pbCtx.translate(cw, 0);
          pbCtx.scale(-1, 1);
          pbCtx.drawImage(pbVideo, dx, dy, dw, dh);
          pbCtx.restore();
        }
        requestAnimationFrame(drawLoop);
      };
      requestAnimationFrame(drawLoop);

      // Live preview at ~10fps
      let lastPreviewTs = 0;
      const previewLoop = (ts) => {
        if (!state.pbHandTracking) return;
        if (ts - lastPreviewTs >= 100) {
          lastPreviewTs = ts;
          renderPreview();
        }
        requestAnimationFrame(previewLoop);
      };
      requestAnimationFrame(previewLoop);

      pbStatus.textContent = 'Memuat model MediaPipe…';

      const hands = new Hands({
        locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${f}`
      });
      hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 1,
        minDetectionConfidence: 0.6,
        minTrackingConfidence: 0.5,
      });
      hands.onResults(onPbHandResults);
      await hands.initialize();

      pbStatus.textContent = 'Hand tracking aktif — acungkan V untuk blur!';
      $('#btn-pb-capture').disabled = false;
      renderPreview();

      let lastSend = 0;
      const processLoop = (ts) => {
        if (!state.pbHandTracking) return;
        if (ts - lastSend >= HAND_INTERVAL && pbVideo.readyState >= 2) {
          lastSend = ts;
          hands.send({ image: pbVideo }).catch(() => {});
        }
        requestAnimationFrame(processLoop);
      };
      requestAnimationFrame(processLoop);

    } catch (err) {
      console.error(err);
      toastShow('Webcam tidak dapat diakses: ' + err.message, 'error');
      pbStatus.textContent = 'Gagal: ' + err.message;
    }
  }

  function stopPhotoBooth() {
    state.pbHandTracking = false;
    if (state.pbStream) {
      state.pbStream.getTracks().forEach(t => t.stop());
      state.pbStream = null;
    }
    window.removeEventListener('resize', pbResizeCanvas);
    setVGesture(false);
    vSound.pause();
    vSound.currentTime = 0;
    pbCtx.clearRect(0, 0, pbCanvas.width, pbCanvas.height);
    pbHandCtx.clearRect(0, 0, pbHandCanvas.width, pbHandCanvas.height);
    $('#btn-pb-capture').disabled = true;
    pbShots = [];
  }

  function onPbHandResults(results) {
    pbHandCtx.clearRect(0, 0, pbHandCanvas.width, pbHandCanvas.height);

    let anyVGesture = false;

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      results.multiHandLandmarks.forEach(lm => {
        const isFingerUp = (tip, pip) => lm[tip].y < lm[pip].y;
        const thumb  = lm[4];
        const index  = lm[8];
        const dist   = Math.hypot(thumb.x - index.x, thumb.y - index.y);
        const pinching = dist < HAND_PINCH_ON;

        const vGesture = isFingerUp(8, 6) && isFingerUp(12, 10)
                      && !isFingerUp(16, 14) && !isFingerUp(20, 18)
                      && !pinching;
        if (vGesture) anyVGesture = true;
      });
    }

    if (!state.pbManualBlur) setVGesture(anyVGesture);
  }

  // ─── PHOTOBOOTH GRID / FRAME / EFFECT ───────────────────────────

  // Grid configs: { cols, rows, slotW, slotH } — all in logical px
  // Final canvas size is computed from these + frame padding
  const GRID_CONFIGS = {
    '1x3h': { cols: 3, rows: 1, slotW: 320, slotH: 240 },
    '3x1v': { cols: 1, rows: 3, slotW: 280, slotH: 210 },
    '2x2':  { cols: 2, rows: 2, slotW: 260, slotH: 260 },
    '1x4':  { cols: 1, rows: 4, slotW: 240, slotH: 180 },
  };

  function getFramePadding(frame, cfg) {
    if (frame === 'polaroid') return { t: 16, r: 24, b: 60, l: 24, gap: 12 };
    if (frame === 'filmstrip') return { t: 32, r: 16, b: 32, l: 16, gap: 8 };
    return { t: 16, r: 16, b: 16, l: 16, gap: 8 };
  }

  function applyEffect(ctx, x, y, w, h, effect, vignette, grain, leak) {
    const imgData = ctx.getImageData(x, y, w, h);
    const d = imgData.data;

    if (effect === 'grayscale') {
      for (let i = 0; i < d.length; i += 4) {
        const g = d[i]*0.299 + d[i+1]*0.587 + d[i+2]*0.114;
        d[i] = d[i+1] = d[i+2] = g;
      }
    } else if (effect === 'sepia') {
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i+1], b = d[i+2];
        d[i]   = Math.min(255, r*0.393 + g*0.769 + b*0.189);
        d[i+1] = Math.min(255, r*0.349 + g*0.686 + b*0.168);
        d[i+2] = Math.min(255, r*0.272 + g*0.534 + b*0.131);
      }
    } else if (effect === 'vintage') {
      for (let i = 0; i < d.length; i += 4) {
        d[i]   = Math.min(255, d[i]*1.1 + 20);
        d[i+1] = Math.min(255, d[i+1]*0.9 + 10);
        d[i+2] = Math.min(255, d[i+2]*0.75);
      }
    }

    if (grain) {
      for (let i = 0; i < d.length; i += 4) {
        const n = (Math.random() - 0.5) * 40;
        d[i]   = Math.min(255, Math.max(0, d[i]+n));
        d[i+1] = Math.min(255, Math.max(0, d[i+1]+n));
        d[i+2] = Math.min(255, Math.max(0, d[i+2]+n));
      }
    }

    ctx.putImageData(imgData, x, y);

    if (vignette) {
      const grad = ctx.createRadialGradient(x+w/2, y+h/2, w*0.25, x+w/2, y+h/2, w*0.75);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);
    }

    if (leak) {
      const lx = x + w * (Math.random() * 0.5);
      const lg = ctx.createRadialGradient(lx, y, 0, lx, y + h * 0.5, w * 0.6);
      const colors = ['rgba(255,80,80,0.18)', 'rgba(255,200,80,0.15)', 'rgba(255,80,200,0.12)'];
      const col = colors[Math.floor(Math.random() * colors.length)];
      lg.addColorStop(0, col);
      lg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = lg;
      ctx.fillRect(x, y, w, h);
    }
  }

  function drawFilmHoles(ctx, x, y, w, h, color, isGradient) {
    const holeR = 6, spacing = 20;
    const lightBg = isGradient || color === '#ffffff' || color === '#f9e4b7';
    ctx.fillStyle = lightBg ? '#d9b3c4' : 'rgba(255,255,255,0.4)';
    const count = Math.floor(h / spacing);
    for (let i = 0; i < count; i++) {
      const hy = y + (h - (count-1)*spacing) / 2 + i * spacing;
      ctx.beginPath(); ctx.arc(x + 8, hy, holeR/2, 0, Math.PI*2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + w - 8, hy, holeR/2, 0, Math.PI*2); ctx.fill();
    }
  }

  function buildCompositeCanvas(shots) {
    const cfg   = GRID_CONFIGS[state.pbGrid];
    const pad   = getFramePadding(state.pbFrame, cfg);
    const color = state.pbFrameColor;
    const { cols, rows, slotW, slotH } = cfg;
    const gap   = pad.gap;

    const totalW = pad.l + cols * slotW + (cols-1) * gap + pad.r;
    const totalH = pad.t + rows * slotH + (rows-1) * gap + pad.b;

    const out  = document.createElement('canvas');
    out.width  = totalW;
    out.height = totalH;
    const ctx  = out.getContext('2d');

    // background
    if (state.pbFrameGradient) {
      const grad = ctx.createLinearGradient(0, 0, totalW, totalH);
      state.pbFrameGradient.forEach((stop, i) => {
        grad.addColorStop(i / (state.pbFrameGradient.length - 1), stop);
      });
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = color;
    }
    ctx.fillRect(0, 0, totalW, totalH);

    // film strip holes top/bottom
    if (state.pbFrame === 'filmstrip') {
      drawFilmHoles(ctx, 0, 0, totalW, totalH, color, !!state.pbFrameGradient);
    }

    // draw each slot
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = pad.l + c * (slotW + gap);
        const sy = pad.t + r * (slotH + gap);
        const shot = shots.length > 0 ? shots[idx % shots.length] : null;

        // draw shot cover-cropped into slot
        if (shot) {
          const scale = Math.max(slotW / shot.width, slotH / shot.height);
          const dw = shot.width  * scale;
          const dh = shot.height * scale;
          const dx = (slotW - dw) / 2;
          const dy = (slotH - dh) / 2;
          ctx.save();
          ctx.beginPath();
          ctx.rect(sx, sy, slotW, slotH);
          ctx.clip();
          if (state.pbManualBlur || vGestureActive) ctx.filter = 'blur(4px)';
          ctx.drawImage(shot, sx + dx, sy + dy, dw, dh);
          ctx.filter = 'none';
          ctx.restore();
        } else {
          ctx.fillStyle = '#222';
          ctx.fillRect(sx, sy, slotW, slotH);
        }

        applyEffect(ctx, sx, sy, slotW, slotH,
          state.pbEffect, state.pbVignette, state.pbGrain, state.pbLeak);

        // Polaroid label area
        if (state.pbFrame === 'polaroid') {
          ctx.fillStyle = color;
          ctx.fillRect(sx, sy + slotH, slotW, pad.b - gap);
        }

        idx++;
      }
    }

    // outer border
    if (state.pbFrame === 'minimal') {
      ctx.strokeStyle = color === '#ffffff' ? '#ddd' : 'rgba(255,255,255,0.2)';
      ctx.lineWidth   = 1;
      ctx.strokeRect(0.5, 0.5, totalW-1, totalH-1);
    }

    return out;
  }

  let pbShots = [];

  function renderPreview() {
    if (!pbPreviewCanvas) return;
    const cfg    = GRID_CONFIGS[state.pbGrid];
    const needed = cfg.cols * cfg.rows;

    // Build a temporary shots array: captured shots + live frame for current slot
    const previewShots = [...pbShots];

    // Fill current (next) slot with live feed from pb-canvas
    if (previewShots.length < needed && pbCanvas.width > 0 && pbCanvas.height > 0) {
      const live = document.createElement('canvas');
      live.width  = pbCanvas.width;
      live.height = pbCanvas.height;
      live.getContext('2d').drawImage(pbCanvas, 0, 0);
      previewShots.push(live);
    }

    if (previewShots.length === 0) {
      pbPreviewCanvas.width  = 1;
      pbPreviewCanvas.height = 1;
      return;
    }

    const out = buildCompositeCanvas(previewShots);
    const container = pbPreviewCanvas.parentElement;
    const maxW = container ? (container.clientWidth - 16 || 300) : 300;
    const maxH = 360;
    const scale = Math.min(1, maxW / out.width, maxH / out.height);
    pbPreviewCanvas.width  = Math.round(out.width  * scale);
    pbPreviewCanvas.height = Math.round(out.height * scale);
    pbPreviewCtx.drawImage(out, 0, 0, pbPreviewCanvas.width, pbPreviewCanvas.height);
  }

  function pbCapture() {
    const cfg = GRID_CONFIGS[state.pbGrid];
    const needed = cfg.cols * cfg.rows;

    // freeze current live frame as a shot
    const shot = document.createElement('canvas');
    shot.width  = pbCanvas.width;
    shot.height = pbCanvas.height;
    shot.getContext('2d').drawImage(pbCanvas, 0, 0);
    pbShots.push(shot);
    if (pbShots.length > needed) pbShots.shift();

    const flash = document.createElement('div');
    flash.className = 'pb-flash';
    $('#pb-preview-area').appendChild(flash);
    setTimeout(() => flash.remove(), 400);

    if (pbShots.length < needed) {
      toastShow(`Slot ${pbShots.length}/${needed} terisi — geser ke berikutnya!`, 'success');
      return;
    }

    // build final composite
    const out = buildCompositeCanvas(pbShots);
    pbShots = [];

    const img = document.createElement('img');
    img.src   = out.toDataURL('image/png');
    img.title = 'Klik untuk download';
    img.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href     = img.src;
      a.download = `photo-booth-${Date.now()}.png`;
      a.click();
    });

    const empty = pbGallery.querySelector('.pb-gallery-empty');
    if (empty) empty.remove();

    pbGallery.prepend(img);
    toastShow('Foto tersimpan! Klik untuk download.', 'success');
  }

  function clearGallery() {
    pbGallery.querySelectorAll('img').forEach(img => img.remove());
    const empty = document.createElement('div');
    empty.className = 'pb-gallery-empty';
    empty.textContent = 'Belum ada foto';
    pbGallery.appendChild(empty);
  }

  // ─── EVENTS ─────────────────────────────────────────────────────

  $('#btn-start').addEventListener('click', async () => {
    toastShow('Memuat gambar…');
    try {
      const img = await getRandomImage();
      await startNewGame(img);
      toastShow('Selamat bermain!', 'success');
    } catch (err) {
      toastShow('Gagal memuat gambar', 'error');
    }
  });

  $('#btn-go-photobooth').addEventListener('click', () => {
    showScreen('photobooth');
    startPhotoBooth();
  });

  $('#btn-pb-back').addEventListener('click', () => {
    stopPhotoBooth();
    showScreen('landing');
  });

  $('#btn-pb-capture').addEventListener('click', pbCapture);

  $('#btn-pb-clear-gallery').addEventListener('click', () => {
    clearGallery();
    toastShow('Galeri dikosongkan', 'success');
  });

  $('#btn-pb-toggle-blur').addEventListener('click', () => {
    state.pbManualBlur = !state.pbManualBlur;
    const btn = $('#btn-pb-toggle-blur');
    btn.querySelector('.btn-label').textContent = `Blur: ${state.pbManualBlur ? 'ON' : 'OFF'}`;
    btn.classList.toggle('active', state.pbManualBlur);

    const blurOn = state.pbManualBlur || vGestureActive;
    pbCanvas.style.filter     = blurOn ? 'blur(4px)' : '';
    pbHandCanvas.style.filter = blurOn ? 'blur(4px)' : '';
    if (state.pbManualBlur) {
      vSound.currentTime = 0;
      vSound.play().catch(() => {});
    } else if (!vGestureActive) {
      vSound.pause();
      vSound.currentTime = 0;
    }
  });

  $('#pb-grid-group').querySelectorAll('.pb-option').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#pb-grid-group .pb-option').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.pbGrid = btn.dataset.grid;
      pbShots = [];
      renderPreview();
    });
  });

  $('#pb-frame-group').querySelectorAll('.pb-option').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#pb-frame-group .pb-option').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.pbFrame = btn.dataset.frame;
      renderPreview();
    });
  });

  $('#pb-effect-group').querySelectorAll('.pb-option').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('#pb-effect-group .pb-option').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.pbEffect = btn.dataset.effect;
      renderPreview();
    });
  });

  $$('.pb-color').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('.pb-color').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (btn.dataset.gradient) {
        state.pbFrameGradient = btn.dataset.gradient.split(',').map(s => s.trim());
        state.pbFrameColor = state.pbFrameGradient[0];
      } else {
        state.pbFrameGradient = null;
        state.pbFrameColor = btn.dataset.color;
      }
      renderPreview();
    });
  });

  $('#cb-vignette').addEventListener('change', e => { state.pbVignette = e.target.checked; renderPreview(); });
  $('#cb-grain').addEventListener('change',   e => { state.pbGrain    = e.target.checked; renderPreview(); });
  $('#cb-leak').addEventListener('change',    e => { state.pbLeak     = e.target.checked; renderPreview(); });

  $('#btn-shuffle').addEventListener('click', shufflePieces);

  $('#btn-new').addEventListener('click', async () => {
    toastShow('Memuat gambar baru…');
    try {
      const img = await getRandomImage();
      await startNewGame(img);
      toastShow('Gambar baru dimuat!', 'success');
    } catch (err) {
      toastShow('Gagal memuat gambar', 'error');
    }
  });

  $('#btn-back').addEventListener('click', () => {
    showScreen('landing');
  });

  async function handleUpload(file) {
    if (!file) return;
    toastShow('Memuat gambar…');
    try {
      const img = await loadImageFromFile(file);
      await startNewGame(img);
      toastShow('Gambar kustom dimuat!', 'success');
    } catch (err) {
      toastShow('File tidak valid', 'error');
    }
  }

  $('#btn-upload').addEventListener('click', () => $('#file-input').click());
  $('#btn-upload-landing').addEventListener('click', () => $('#file-input-landing').click());
  $('#file-input').addEventListener('change', e => handleUpload(e.target.files[0]));
  $('#file-input-landing').addEventListener('change', e => handleUpload(e.target.files[0]));

  $('#btn-hand').addEventListener('click', () => {
    if (state.handTracking) stopHandTracking();
    else startHandTracking();
  });


  function applyTheme(isLight) {
    document.body.classList.toggle('light-mode', isLight);
    $$('.icon-theme-dark').forEach(el => el.style.display  = isLight ? 'none' : '');
    $$('.icon-theme-light').forEach(el => el.style.display = isLight ? '' : '');
  }
  function toggleTheme() {
    const isLight = !document.body.classList.contains('light-mode');
    applyTheme(isLight);
    try { localStorage.setItem('theme', isLight ? 'light' : 'dark'); } catch(_) {}
  }
  try {
    const stored = localStorage.getItem('theme');
    applyTheme(stored ? stored === 'light' : true);
  } catch(_) { applyTheme(true); }
  $$('.btn-theme').forEach(btn => btn.addEventListener('click', toggleTheme));

  $('#btn-play-again').addEventListener('click', async () => {
    hideWin();
    toastShow('Memuat gambar…');
    try {
      const img = await getRandomImage();
      await startNewGame(img);
    } catch (err) {
      toastShow('Gagal memuat gambar', 'error');
    }
  });

  $('#btn-home').addEventListener('click', () => {
    hideWin();
    showScreen('landing');
  });

  document.addEventListener('keydown', (e) => {
    if (state.screen !== 'game') return;
    const k = e.key.toLowerCase();
    if (k === 's') shufflePieces();
    else if (k === 'n') $('#btn-new').click();
  });

  let resizeTimer;
  window.addEventListener('resize', () => {
    if (state.screen !== 'game') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      state.boardRect = board.getBoundingClientRect();
    }, 100);
  });

  window.addEventListener('beforeunload', () => {
    if (state.handStream) state.handStream.getTracks().forEach(t => t.stop());
    if (state.pbStream)   state.pbStream.getTracks().forEach(t => t.stop());
  });

  showScreen('landing');
})();