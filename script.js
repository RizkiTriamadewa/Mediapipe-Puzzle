/* ═══════════════════════════════════════════════════════════════
   MINI PUZZLE — Web Version
   Logic + Animations + MediaPipe Hand Tracking
   ═══════════════════════════════════════════════════════════════ */

(() => {
  'use strict';

  // ─── CONFIG ──────────────────────────────────────────────────────
  const GRID        = 4;
  const SNAP_DIST   = 40;            // px snap ke slot (board pixels)
  const PIECE_SIZE  = 560 / GRID;    // logical source size
  const HAND_PINCH  = 0.045;         // normalized distance threshold
  const HAND_FPS    = 20;            // throttle mediapipe to 20fps
  const HAND_INTERVAL = 1000 / HAND_FPS;

  // ─── STATE ──────────────────────────────────────────────────────
  const state = {
    screen: 'landing',               // 'landing' | 'game'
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
  };

  // ─── DOM ────────────────────────────────────────────────────────
  const $  = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const landing = $('#landing-screen');
  const game    = $('#game-screen');
  const board   = $('#board');
  const tray    = $('#tray');
  const refCanvas = $('#reference-canvas');
  const refCtx    = refCanvas.getContext('2d');
  const winModal  = $('#win-modal');
  const toast     = $('#toast');
  const webcamOverlay = $('#webcam-overlay');
  const webcamCanvas = $('#webcam-canvas');
  const webcamCtx    = webcamCanvas.getContext('2d');
  const pinchIndicator = $('#pinch-indicator');
  const webcamStatus = $('#webcam-status');
  const confettiCanvas = $('#confetti-canvas');

  // ─── V GESTURE / BLUR / SOUND ───────────────────────────────────
  let vGestureActive = false;
  const vSound = new Audio('fotokitablur.mp3');
  vSound.loop = true;

  function setVGesture(active) {
    if (active === vGestureActive) return;
    vGestureActive = active;
    webcamCanvas.style.filter = active ? 'blur(8px)' : '';
    if (active) {
      vSound.currentTime = 0;
      vSound.play().catch(() => {});
    } else {
      vSound.pause();
      vSound.currentTime = 0;
    }
  }
  const confettiCtx    = confettiCanvas.getContext('2d');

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
    landing.classList.toggle('active', name === 'landing');
    game.classList.toggle('active',    name === 'game');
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
    // picsum returns random images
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
    // Create a 560x560 canvas, draw image (cover), then slice into 4x4 grid
    const size = GRID * PIECE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // cover-fit
    const ratio = Math.max(size / image.width, size / image.height);
    const w = image.width  * ratio;
    const h = image.height * ratio;
    const x = (size - w) / 2;
    const y = (size - h) / 2;
    ctx.drawImage(image, x, y, w, h);

    // Reference thumbnail
    refCtx.clearRect(0, 0, refCanvas.width, refCanvas.height);
    refCtx.drawImage(canvas, 0, 0, refCanvas.width, refCanvas.height);

    // Slice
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
    const pad = 10;
    const gap = 6;
    const cols = 2;
    const rows = Math.ceil(state.pieces.length / cols);
    // Size pieces to fit tray exactly (no overflow)
    const pieceSize = Math.floor(Math.min(
      (trayRect.width  - pad * 2 - gap * (cols - 1)) / cols,
      (trayRect.height - pad * 2 - gap * (rows - 1)) / rows
    ));
    state.trayPieceSize = pieceSize;
    // Build ordered grid positions then shuffle
    const positions = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        positions.push({
          x: pad + c * (pieceSize + gap),
          y: pad + r * (pieceSize + gap),
        });
      }
    }
    for (let i = positions.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [positions[i], positions[j]] = [positions[j], positions[i]];
    }

    state.pieces.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'piece';
      el.dataset.id = p.id;
      el.style.width  = pieceSize + 'px';
      el.style.height = pieceSize + 'px';
      el.style.animationDelay = (i * 0.04) + 's';

      const img = document.createElement('img');
      img.src = p.dataUrl;
      img.draggable = false;
      el.appendChild(img);

      const pos = positions[i] || positions[0];
      p.x = pos.x;
      p.y = pos.y;
      el.style.left = pos.x + 'px';
      el.style.top  = pos.y + 'px';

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
    // Clear wrong-slot occupancy when re-grabbing
    if (piece.slotOccupied !== undefined) {
      const prevSlot = state.slots[piece.slotOccupied];
      if (prevSlot) prevSlot.el.classList.remove('placed');
      piece.slotOccupied = undefined;
    }
    // Restore tray size when picked up from wrong slot
    el.style.width  = state.trayPieceSize + 'px';
    el.style.height = state.trayPieceSize + 'px';
    state.dragging = piece;
    state.pointerId = e.pointerId;

    const rect = el.getBoundingClientRect();
    state.dragOffset.x = e.clientX - rect.left;
    state.dragOffset.y = e.clientY - rect.top;

    // Convert from tray-relative absolute to viewport-fixed coords
    el.style.position = 'fixed';
    el.style.left = rect.left + 'px';
    el.style.top  = rect.top + 'px';
    el.classList.add('dragging');

    // Move to body so it's not constrained by tray overflow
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

    // Snap preview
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

    // Determine slot
    const boardRect = state.boardRect;
    const cellW = boardRect.width  / GRID;
    const cellH = boardRect.height / GRID;
    const centerX = e.clientX - boardRect.left;
    const centerY = e.clientY - boardRect.top;

    if (centerX < 0 || centerX > boardRect.width ||
        centerY < 0 || centerY > boardRect.height) {
      // Outside board → back to tray at original position
      el.classList.remove('dragging');
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      if (el.parentElement !== tray) tray.appendChild(el);
      el.style.position = 'absolute';
      el.style.left = piece.x + 'px';
      el.style.top  = piece.y + 'px';
      state.dragging = null;
      return;
    }

    const col = clamp(Math.floor(centerX / cellW), 0, GRID - 1);
    const row = clamp(Math.floor(centerY / cellH), 0, GRID - 1);
    const slotId = row * GRID + col;
    const slot = state.slots[slotId];

    // Check if slot is occupied by another piece — evict it back to tray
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
      occupantEl.style.position = 'absolute';
      occupantEl.style.left = occupant.x + 'px';
      occupantEl.style.top  = occupant.y + 'px';
      updateStats();
    }

    // Snap piece to slot — use live slot rect for pixel-perfect positioning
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
    // Highlight all empty slots when starting drag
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
      el.style.position = '';
      // return to tray DOM
      if (el.parentElement !== tray) tray.appendChild(el);
    });
    state.slots.forEach(s => s.el.classList.remove('placed'));
    state.placedCount = 0;
    updateStats();

    // Re-randomize tray positions
    const trayRect = tray.getBoundingClientRect();
    const pad = 10, gap = 6, cols = 2;
    const rows = Math.ceil(state.pieces.length / cols);
    const pieceSize = state.pieceEls.get(state.pieces[0].id).offsetWidth;
    const positions = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        positions.push({ x: pad + c * (pieceSize + gap), y: pad + r * (pieceSize + gap) });
      }
    }
    for (let i = positions.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [positions[i], positions[j]] = [positions[j], positions[i]];
    }

    state.pieces.forEach((p, i) => {
      const pos = positions[i];
      p.x = pos.x;
      p.y = pos.y;
      const el = state.pieceEls.get(p.id);
      el.style.left = pos.x + 'px';
      el.style.top  = pos.y + 'px';
      // Re-trigger appear animation
      el.style.animation = 'none';
      el.offsetHeight;   // reflow
      el.style.animation = '';
      el.style.animationDelay = (i * 0.04) + 's';
    });

    toastShow('Puzzle di-shuffle ulang', 'success');
  }

  // ─── NEW GAME ───────────────────────────────────────────────────
  async function startNewGame(image) {
    if (state.handTracking) await stopHandTracking();
    showScreen('game');

    // Wait for layout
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

    // Auto-start camera after layout settles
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

  // ─── MEDIAPIPE HAND TRACKING ────────────────────────────────────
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

      // ── Draw video to canvas immediately, independent of MediaPipe ──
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

      // Initialize model (downloads WASM + model files) before sending frames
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
    setVGesture(false);
    // Release any hand-held piece
    if (state.dragging && state.dragging._handHeld) {
      const el = state.pieceEls.get(state.dragging.id);
      el.classList.remove('dragging');
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      el.style.position = '';
      el.style.left = state.dragging.x + 'px';
      el.style.top  = state.dragging.y + 'px';
      state.dragging._handHeld = false;
      state.dragging = null;
    }
  }

  function onHandResults(results) {
    // Video is already drawn by drawVideoLoop — we only draw hand skeleton here
    const vw = results.image.videoWidth || results.image.width || 320;
    const vh = results.image.videoHeight || results.image.height || 240;
    const { cw, ch, dw, dh, dx, dy } = coverParams(vw, vh);

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      const lm = results.multiHandLandmarks[0];

      // Raw landmark → mirrored pixel coordinate on the full-screen canvas
      const mx = x => cw - (dx + x * dw);
      const my = y => dy + y * dh;

      drawHandSkeleton(lm, mx, my);

      const thumb = lm[4];  // THUMB_TIP
      const index = lm[8];  // INDEX_FINGER_TIP
      const dist  = Math.hypot(thumb.x - index.x, thumb.y - index.y);
      const cx    = (thumb.x + index.x) / 2;
      const cy    = (thumb.y + index.y) / 2;
      state.pinching = dist < HAND_PINCH;

      // Viewport-space pinch midpoint (for dragging pieces across full screen)
      const vp = landmarkToViewport(cx, cy);
      pinchIndicator.style.left = vp.x + 'px';
      pinchIndicator.style.top  = vp.y + 'px';
      pinchIndicator.classList.toggle('active', state.pinching);

      state.pinchPos = { x: vp.x, y: vp.y };

      // ── V gesture detection (index + middle up, ring + pinky + thumb down) ──
      const isFingerUp = (tip, pip) => lm[tip].y < lm[pip].y;
      const vGesture = isFingerUp(8, 6) && isFingerUp(12, 10)
                    && !isFingerUp(16, 14) && !isFingerUp(20, 18)
                    && !state.pinching;
      setVGesture(vGesture);

      if (state.screen === 'game') {
        handleHandGesture();
      }
    } else {
      pinchIndicator.classList.remove('active');
      if (state.pinching) {
        state.pinching = false;
        if (state.dragging && state.dragging._handHeld) {
          const el = state.pieceEls.get(state.dragging.id);
          simulateHandRelease(el, state.dragging);
        }
      }
      state.wasPinching = false;
      setVGesture(false);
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

    // Joints
    webcamCtx.fillStyle = '#06b6d4';
    lm.forEach((p, i) => {
      if ([4, 8, 12, 16, 20].includes(i)) {
        webcamCtx.beginPath();
        webcamCtx.arc(mx(p.x), my(p.y), 6, 0, Math.PI * 2);
        webcamCtx.fill();
      }
    });

    // Pinch point
    const thumb = lm[4], index = lm[8];
    webcamCtx.beginPath();
    webcamCtx.arc(mx((thumb.x + index.x) / 2), my((thumb.y + index.y) / 2), 10, 0, Math.PI * 2);
    webcamCtx.fillStyle = state.pinching ? '#10b981' : '#ec4899';
    webcamCtx.fill();
  }

  function handleHandGesture() {
    const { x, y } = state.pinchPos;
    const RELEASE_FRAMES = 4; // must lose pinch for 4 frames before dropping

    // Pinch start: try to grab a piece
    if (state.pinching && !state.wasPinching) {
      state.pinchLostFrames = 0;
      const el = findPieceAt(x, y);
      if (el) {
        const piece = state.pieces.find(p => p.id === parseInt(el.dataset.id));
        if (piece && !piece.placed) {
          // Clear wrong-slot occupancy when re-grabbing
          if (piece.slotOccupied !== undefined) {
            const prevSlot = state.slots[piece.slotOccupied];
            if (prevSlot) prevSlot.el.classList.remove('placed');
            piece.slotOccupied = undefined;
          }
          // Restore tray size before dragging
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

    // Pinch hold: drag (keep dragging even if pinch lost briefly)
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
        // Only release after sustained open hand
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

    // Check if over any board slot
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
        occupantEl.style.position = 'absolute';
        occupantEl.style.left = occupant.x + 'px';
        occupantEl.style.top  = occupant.y + 'px';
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

    // Back to tray
    if (el.parentElement !== tray) {
      el.style.width  = state.trayPieceSize + 'px';
      el.style.height = state.trayPieceSize + 'px';
      tray.appendChild(el);
      el.style.position = 'absolute';
    }
    el.style.left = piece.x + 'px';
    el.style.top  = piece.y + 'px';
    state.dragging = null;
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
    stopTimer();
    if (state.handTracking) stopHandTracking();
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
  $('#btn-close-webcam').addEventListener('click', stopHandTracking);

  // Light/Dark mode toggle
  function toggleTheme() {
    const isLight = document.body.classList.toggle('light-mode');
    $('#icon-dark').style.display  = isLight ? 'none'  : '';
    $('#icon-light').style.display = isLight ? ''      : 'none';
    try { localStorage.setItem('theme', isLight ? 'light' : 'dark'); } catch(_) {}
  }
  // Restore saved theme
  try {
    if (localStorage.getItem('theme') === 'light') {
      document.body.classList.add('light-mode');
      $('#icon-dark').style.display  = 'none';
      $('#icon-light').style.display = '';
    }
  } catch(_) {}
  $('#btn-theme').addEventListener('click', toggleTheme);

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

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (state.screen !== 'game') return;
    const k = e.key.toLowerCase();
    if (k === 's') shufflePieces();
    else if (k === 'n') $('#btn-new').click();
  });

  // Re-layout on resize
  let resizeTimer;
  window.addEventListener('resize', () => {
    if (state.screen !== 'game') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      // Recalculate board rect for accurate hit detection
      state.boardRect = board.getBoundingClientRect();
    }, 100);
  });

  // Cleanup on unload
  window.addEventListener('beforeunload', () => {
    if (state.handStream) state.handStream.getTracks().forEach(t => t.stop());
  });

  // Init
  showScreen('landing');
})();