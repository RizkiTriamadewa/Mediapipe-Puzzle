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

  // ─── STATE ──────────────────────────────────────────────────────
  const state = {
    screen: 'landing',               // 'landing' | 'game'
    image: null,                      // HTMLImageElement
    pieces: [],                       // [{ id, img, slotId, x, y, placed }]
    slots: [],                        // board slot positions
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
  const webcamPanel = $('#webcam-panel');
  const webcamCanvas = $('#webcam-canvas');
  const webcamCtx    = webcamCanvas.getContext('2d');
  const pinchIndicator = $('#pinch-indicator');
  const webcamStatus = $('#webcam-status');
  const confettiCanvas = $('#confetti-canvas');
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
    const cellW = (trayRect.width  - 30) / 2;
    const cellH = (trayRect.height - 30) / 2;
    const pieceSize = Math.min(cellW, cellH);

    state.pieces.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'piece';
      el.dataset.id = p.id;
      el.style.width  = pieceSize + 'px';
      el.style.height = pieceSize + 'px';
      el.style.animationDelay = (i * 0.05) + 's';

      const img = document.createElement('img');
      img.src = p.dataUrl;
      img.draggable = false;
      el.appendChild(img);

      // Random tray position
      const positions = generateTrayPositions(state.pieces.length, pieceSize);
      const pos = positions[i];
      p.x = pos.x;
      p.y = pos.y;
      el.style.left = pos.x + 'px';
      el.style.top  = pos.y + 'px';

      attachDragHandlers(el, p);

      tray.appendChild(el);
      state.pieceEls.set(p.id, el);
    });
  }

  function generateTrayPositions(n, size) {
    const positions = [];
    const trayRect = tray.getBoundingClientRect();
    const cols = 2;
    const rows = Math.ceil(n / cols);
    const padX = 10;
    const padY = 10;
    const startX = padX;
    const startY = padY;
    const gapX = (trayRect.width  - padX * 2 - size * cols) / Math.max(cols - 1, 1);
    const gapY = (trayRect.height - padY * 2 - size * rows) / Math.max(rows - 1, 1);

    for (let i = 0; i < n; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      positions.push({
        x: startX + c * (size + gapX),
        y: startY + r * (size + gapY),
      });
    }
    // Shuffle
    for (let i = positions.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [positions[i], positions[j]] = [positions[j], positions[i]];
    }
    return positions;
  }

  // ─── DRAG HANDLERS ──────────────────────────────────────────────
  function attachDragHandlers(el, piece) {
    el.addEventListener('pointerdown', (e) => onDragStart(e, el, piece));
  }

  function onDragStart(e, el, piece) {
    if (piece.placed) return;
    e.preventDefault();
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
      // Outside board → snap back to tray (move back to tray DOM)
      el.classList.remove('dragging');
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

    // Check if slot is correct for this piece (must be slotId === piece.id)
    if (slotId === piece.id) {
      // Check if already occupied
      const occupied = state.pieces.find(p => p.placed && p.id === slotId);
      if (!occupied) {
        // ✅ Snap to slot
        const slotX = boardRect.left + slot.x + (slot.w - el.offsetWidth) / 2 + window.scrollX;
        const slotY = boardRect.top  + slot.y + (slot.h - el.offsetHeight) / 2 + window.scrollY;
        piece.placed = true;
        piece.x = slotX;
        piece.y = slotY;
        el.classList.remove('dragging');
        el.classList.add('snapping');
        el.style.position = 'fixed';
        el.style.left = slotX + 'px';
        el.style.top  = slotY + 'px';

        setTimeout(() => {
          el.classList.remove('snapping');
          el.classList.add('placed');
        }, 600);

        state.placedCount++;
        updateStats();
        slot.el.classList.add('placed');
        state.dragging = null;

        // Move piece out of tray's flow
        document.body.appendChild(el);

        if (state.placedCount === state.pieces.length) {
          setTimeout(showWin, 800);
        } else {
          // Small feedback pulse
          flashSlot(slot);
        }
        return;
      }
    }

    // Snap back to tray (move back to tray DOM)
    el.classList.remove('dragging');
    if (el.parentElement !== tray) tray.appendChild(el);
    el.style.position = 'absolute';
    el.style.left = piece.x + 'px';
    el.style.top  = piece.y + 'px';
    state.dragging = null;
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
      const el = state.pieceEls.get(p.id);
      if (!el) return;
      el.classList.remove('placed', 'snapping', 'dragging');
      el.style.position = '';
    });
    state.slots.forEach(s => s.el.classList.remove('placed'));
    state.placedCount = 0;
    updateStats();

    // Re-randomize tray positions
    const trayRect = tray.getBoundingClientRect();
    const positions = generateTrayPositions(state.pieces.length, state.pieceEls.get(state.pieces[0].id).offsetWidth);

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
  async function startHandTracking() {
    if (typeof Hands === 'undefined') {
      toastShow('MediaPipe tidak tersedia', 'error');
      return;
    }
    try {
      webcamStatus.textContent = 'Mengaktifkan webcam…';
      webcamPanel.classList.remove('hidden');
      $('#btn-hand').classList.add('active');

      const video = $('#webcam-video');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: 'user' },
        audio: false
      });
      video.srcObject = stream;
      state.handStream = stream;
      state.handVideo  = video;

      await new Promise(resolve => {
        video.onloadedmetadata = resolve;
      });
      video.play();

      webcamCanvas.width  = video.videoWidth;
      webcamCanvas.height = video.videoHeight;

      const hands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`
      });
      hands.setOptions({
        maxNumHands: 1,
        modelComplexity: 1,
        minDetectionConfidence: 0.7,
        minTrackingConfidence: 0.6,
      });

      hands.onResults(onHandResults);

      // Process frames in a loop
      state.handTracking = true;
      const processLoop = async () => {
        if (!state.handTracking) return;
        if (video.readyState >= 2) {
          await hands.send({ image: video });
        }
        requestAnimationFrame(processLoop);
      };
      processLoop();

      webcamStatus.textContent = 'Hand tracking aktif';
    } catch (err) {
      console.error(err);
      toastShow('Webcam tidak dapat diakses', 'error');
      webcamPanel.classList.add('hidden');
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
    webcamPanel.classList.add('hidden');
    $('#btn-hand').classList.remove('active');
    state.wasPinching = false;
    state.pinching = false;
    // Release any hand-held piece
    if (state.dragging && state.dragging._handHeld) {
      const el = state.pieceEls.get(state.dragging.id);
      el.classList.remove('dragging');
      el.style.position = '';
      el.style.left = state.dragging.x + 'px';
      el.style.top  = state.dragging.y + 'px';
      state.dragging._handHeld = false;
      state.dragging = null;
    }
  }

  function onHandResults(results) {
    // Mirror the video horizontally (selfie view)
    webcamCtx.save();
    webcamCtx.clearRect(0, 0, webcamCanvas.width, webcamCanvas.height);
    webcamCtx.translate(webcamCanvas.width, 0);
    webcamCtx.scale(-1, 1);
    webcamCtx.drawImage(results.image, 0, 0, webcamCanvas.width, webcamCanvas.height);

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      const lm = results.multiHandLandmarks[0];
      drawHandSkeleton(lm);

      const thumb = lm[4];  // THUMB_TIP
      const index = lm[8];  // INDEX_FINGER_TIP
      const dist  = Math.hypot(thumb.x - index.x, thumb.y - index.y);
      const cx = (thumb.x + index.x) / 2;
      const cy = (thumb.y + index.y) / 2;
      state.pinching = dist < HAND_PINCH;

      // Update indicator on webcam panel (in mirror space)
      const px = (1 - cx) * webcamCanvas.width;
      const py = cy * webcamCanvas.height;
      pinchIndicator.style.left = px + 'px';
      pinchIndicator.style.top  = py + 'px';
      pinchIndicator.classList.toggle('active', state.pinching);

      // Convert to screen coordinates (for dragging)
      const screenX = (1 - cx) * window.innerWidth;
      const screenY = cy * window.innerHeight;
      state.pinchPos = { x: screenX, y: screenY };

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
    }
    webcamCtx.restore();
  }

  function drawHandSkeleton(lm) {
    const conns = [
      [0,1],[1,2],[2,3],[3,4],
      [0,5],[5,6],[6,7],[7,8],
      [5,9],[9,10],[10,11],[11,12],
      [9,13],[13,14],[14,15],[15,16],
      [13,17],[17,18],[18,19],[19,20],
      [0,17],
    ];
    webcamCtx.strokeStyle = '#ec4899';
    webcamCtx.lineWidth = 2;
    webcamCtx.beginPath();
    conns.forEach(([a,b]) => {
      const pa = lm[a], pb = lm[b];
      webcamCtx.moveTo(pa.x * webcamCanvas.width, pa.y * webcamCanvas.height);
      webcamCtx.lineTo(pb.x * webcamCanvas.width, pb.y * webcamCanvas.height);
    });
    webcamCtx.stroke();

    // Joints
    webcamCtx.fillStyle = '#06b6d4';
    lm.forEach((p, i) => {
      if ([4, 8, 12, 16, 20].includes(i)) {
        const x = p.x * webcamCanvas.width;
        const y = p.y * webcamCanvas.height;
        webcamCtx.beginPath();
        webcamCtx.arc(x, y, 5, 0, Math.PI * 2);
        webcamCtx.fill();
      }
    });

    // Pinch point
    const thumb = lm[4], index = lm[8];
    const px = ((thumb.x + index.x) / 2) * webcamCanvas.width;
    const py = ((thumb.y + index.y) / 2) * webcamCanvas.height;
    webcamCtx.beginPath();
    webcamCtx.arc(px, py, 8, 0, Math.PI * 2);
    webcamCtx.fillStyle = state.pinching ? '#10b981' : '#ec4899';
    webcamCtx.fill();
  }

  function handleHandGesture() {
    const { x, y } = state.pinchPos;

    // Pinch start: try to grab a piece
    if (state.pinching && !state.wasPinching) {
      const el = findPieceAt(x, y);
      if (el) {
        const piece = state.pieces.find(p => p.id === parseInt(el.dataset.id));
        if (piece && !piece.placed) {
          const rect = el.getBoundingClientRect();
          state.dragOffset.x = x - rect.left;
          state.dragOffset.y = y - rect.top;
          state.dragging = piece;
          piece._handHeld = true;
          el.classList.add('dragging');
          // Move element to body for absolute positioning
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

    // Pinch hold: drag
    if (state.pinching && state.dragging) {
      const el = state.pieceEls.get(state.dragging.id);
      if (el) {
        el.style.left = (x - state.dragOffset.x) + 'px';
        el.style.top  = (y - state.dragOffset.y) + 'px';
      }
    }

    // Pinch release: drop
    if (!state.pinching && state.wasPinching && state.dragging) {
      const el = state.pieceEls.get(state.dragging.id);
      if (el) simulateHandRelease(el, state.dragging);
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

    // Check if over the correct board slot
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

      if (slotId === piece.id) {
        const occupied = state.pieces.find(p => p.placed && p.id === slotId);
        if (!occupied) {
          const slotX = boardRect.left + slot.x + (slot.w - el.offsetWidth) / 2;
          const slotY = boardRect.top  + slot.y + (slot.h - el.offsetHeight) / 2;
          piece.placed = true;
          piece.x = slotX;
          piece.y = slotY;
          el.classList.add('snapping');
          el.style.left = slotX + 'px';
          el.style.top  = slotY + 'px';
          setTimeout(() => {
            el.classList.remove('snapping');
            el.classList.add('placed');
          }, 600);
          state.placedCount++;
          updateStats();
          slot.el.classList.add('placed');
          flashSlot(slot);
          if (state.placedCount === state.pieces.length) {
            setTimeout(showWin, 800);
          }
          state.dragging = null;
          return;
        }
      }
    }

    // Snap back to tray (move back to tray DOM)
    if (el.parentElement !== tray) {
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