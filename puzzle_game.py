"""
Mini Puzzle Game - MediaPipe Hand Tracking
Cubit (pinch) ibu jari + telunjuk untuk drag & drop potongan puzzle.
[U] = upload gambar dari file | [C] = capture selfie kamera | [S] shuffle | [N] gambar baru | [Q] keluar
"""

import cv2
import mediapipe as mp
import numpy as np
import random
import math
import urllib.request
import os
import tkinter as tk
from tkinter import filedialog

# ─── CONFIG ────────────────────────────────────────────────────────────────────
GRID        = 4          # NxN puzzle
WIN_W       = 1280
WIN_H       = 720
BOARD_X     = 320        # area puzzle board (kanan tengah)
BOARD_Y     = 60
BOARD_SIZE  = 560        # pixel lebar/tinggi board
PINCH_DIST  = 0.045      # threshold pinch (normalized)
SNAP_DIST   = 40         # pixel snap ke slot yang benar
IMG_URL     = "https://picsum.photos/560/560"
IMG_PATH    = "puzzle_image.jpg"

# ─── DOWNLOAD / LOAD GAMBAR ────────────────────────────────────────────────────
def load_image():
    if not os.path.exists(IMG_PATH):
        print("[INFO] Mengunduh gambar acak...")
        urllib.request.urlretrieve(IMG_URL, IMG_PATH)
    img = cv2.imread(IMG_PATH)
    if img is None:
        # fallback: gradien warna-warni
        img = np.zeros((560, 560, 3), dtype=np.uint8)
        for y in range(560):
            for x in range(560):
                img[y, x] = [int(x/560*255), int(y/560*255), 128]
    return cv2.resize(img, (BOARD_SIZE, BOARD_SIZE))

def upload_image():
    """Buka file dialog, pilih gambar, simpan ke IMG_PATH, return image array atau None."""
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    path = filedialog.askopenfilename(
        title="Pilih Gambar Puzzle",
        filetypes=[("Image files", "*.jpg *.jpeg *.png *.bmp *.webp"), ("All files", "*.*")]
    )
    root.destroy()
    if not path:
        return None
    img = cv2.imread(path)
    if img is None:
        return None
    cv2.imwrite(IMG_PATH, img)
    return cv2.resize(img, (BOARD_SIZE, BOARD_SIZE))

def capture_image(frame):
    """Simpan frame kamera saat ini sebagai gambar puzzle, return image array."""
    # Crop bagian tengah frame menjadi kotak
    h, w = frame.shape[:2]
    side = min(h, w)
    y0 = (h - side) // 2
    x0 = (w - side) // 2
    cropped = frame[y0:y0+side, x0:x0+side]
    img = cv2.resize(cropped, (BOARD_SIZE, BOARD_SIZE))
    cv2.imwrite(IMG_PATH, img)
    return img

# ─── PUZZLE STATE ──────────────────────────────────────────────────────────────
class Puzzle:
    def __init__(self, image):
        self.image   = image
        self.cell    = BOARD_SIZE // GRID
        self.pieces  = []
        self.holding = None
        self.offset  = (0, 0)
        self.solved  = False
        self._build_pieces()
        self.shuffle()

    def _build_pieces(self):
        c = self.cell
        for row in range(GRID):
            for col in range(GRID):
                pid  = row * GRID + col
                crop = self.image[row*c:(row+1)*c, col*c:(col+1)*c].copy()
                correct_x = BOARD_X + col * c
                correct_y = BOARD_Y + row * c
                self.pieces.append({
                    "id"         : pid,
                    "img"        : crop,
                    "rect"       : [correct_x, correct_y, c, c],
                    "correct_pos": (correct_x, correct_y),
                    "placed"     : False,
                    "rotation"   : 0,
                    "rotated"    : False,
                })

    def shuffle(self):
        self.solved = False
        positions = []
        margin = 10
        tray_w  = WIN_W - BOARD_X - BOARD_SIZE - 30
        cols_t  = 4
        if tray_w < 100:
            tray_w = BOARD_X - 20
            cols_t = 2
        cell_t  = (tray_w - margin) // cols_t
        rows_t  = math.ceil(len(self.pieces) / cols_t)
        tray_h  = rows_t * (cell_t + margin) + 20

        for r in range(rows_t):
            for c in range(cols_t):
                x = BOARD_X + BOARD_SIZE + 20 + c * cell_t
                y = margin + r * (cell_t + margin)
                positions.append((x, y))

        random.shuffle(positions)
        for i, piece in enumerate(self.pieces):
            px, py = positions[i % len(positions)]
            piece["rect"]     = [px, py, self.cell, self.cell]
            piece["placed"]   = False
            piece["rotation"] = 0
            piece["rotated"]  = False

    def pick(self, fx, fy):
        """Coba ambil piece di posisi (fx, fy). Kembalikan True jika berhasil."""
        for i in range(len(self.pieces) - 1, -1, -1):
            p = self.pieces[i]
            if p["placed"]:
                continue
            x, y, w, h = p["rect"]
            if x <= fx <= x + w and y <= fy <= y + h:
                self.holding = i
                self.offset  = (fx - x, fy - y)
                self.pieces.append(self.pieces.pop(i))
                self.holding = len(self.pieces) - 1
                return True
        return False

    def drag(self, fx, fy):
        if self.holding is None:
            return
        p = self.pieces[self.holding]
        p["rect"][0] = fx - self.offset[0]
        p["rect"][1] = fy - self.offset[1]

    def release(self):
        if self.holding is None:
            return
        p = self.pieces[self.holding]
        cx = p["correct_pos"][0]
        cy = p["correct_pos"][1]
        px = p["rect"][0]
        py = p["rect"][1]
        dist = math.hypot(px - cx, py - cy)
        if dist < SNAP_DIST:
            slot_taken = any(
                q["placed"] and q["correct_pos"] == p["correct_pos"]
                for j, q in enumerate(self.pieces)
                if j != self.holding
            )
            if not slot_taken:
                p["rect"][0] = cx
                p["rect"][1] = cy
                p["placed"]  = True
                p["rotation"] = 0
                p["rotated"]  = False
        self.holding = None
        self._check_solved()

    def _check_solved(self):
        if all(p["placed"] for p in self.pieces):
            self.solved = True

    def draw(self, frame):
        c = self.cell
        # ── Board outline & slot grid ──
        cv2.rectangle(frame,
                      (BOARD_X - 2, BOARD_Y - 2),
                      (BOARD_X + BOARD_SIZE + 2, BOARD_Y + BOARD_SIZE + 2),
                      (200, 200, 200), 2)
        for row in range(GRID):
            for col in range(GRID):
                sx = BOARD_X + col * c
                sy = BOARD_Y + row * c
                cv2.rectangle(frame, (sx, sy), (sx + c, sy + c), (60, 60, 60), 1)

        # ── Reference thumbnail (kecil, pojok kanan atas) ──
        th_size = 120
        thumb = cv2.resize(self.image, (th_size, th_size))
        frame[10:10+th_size, WIN_W-th_size-10:WIN_W-10] = thumb
        cv2.rectangle(frame, (WIN_W-th_size-10, 10),
                      (WIN_W-10, 10+th_size), (255, 255, 0), 2)
        cv2.putText(frame, "Target", (WIN_W-th_size-10, 8),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 0), 1)

        # ── Pieces (placed dulu, lalu unplaced) ──
        for p in self.pieces:
            if p["placed"]:
                self._draw_piece(frame, p, placed=True)
        for i, p in enumerate(self.pieces):
            if not p["placed"] and i != self.holding:
                self._draw_piece(frame, p, placed=False)
        if self.holding is not None:
            self._draw_piece(frame, self.pieces[self.holding], placed=False, held=True)

    def _draw_piece(self, frame, p, placed=False, held=False):
        x, y, w, h = p["rect"]
        fx1, fy1 = int(max(0, x)), int(max(0, y))
        fx2, fy2 = int(min(WIN_W, x+w)), int(min(WIN_H, y+h))
        if fx2 <= fx1 or fy2 <= fy1:
            return

        img = p["img"]
        if p["rotation"] == 90:
            img = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
            iw, ih = h, w
        elif p["rotation"] == 180:
            img = cv2.rotate(img, cv2.ROTATE_180)
            iw, ih = w, h
        elif p["rotation"] == 270:
            img = cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
            iw, ih = h, w
        else:
            iw, ih = w, h

        ix1 = max(0, -x)
        iy1 = max(0, -y)
        ix2 = min(iw, WIN_W - x)
        iy2 = min(ih, WIN_H - y)

        if ix2 > ix1 and iy2 > iy1:
            dst_x = max(0, x) + (fx1 - max(0, x))
            dst_y = max(0, y) + (fy1 - max(0, y))
            frame[dst_y:dst_y+(iy2-iy1), dst_x:dst_x+(ix2-ix1)] = img[iy1:iy2, ix1:ix2]

        color = (0, 255, 0) if placed else ((0, 255, 255) if held else (180, 180, 180))
        cv2.rectangle(frame, (fx1, fy1), (fx2, fy2), color, 2 if held else 1)


# ─── MEDIAPIPE SETUP ───────────────────────────────────────────────────────────
mp_hands   = mp.solutions.hands
mp_drawing = mp.solutions.drawing_utils

def get_pinch(hand_landmarks, w, h):
    """Kembalikan (cx, cy, is_pinching)."""
    thumb = hand_landmarks.landmark[mp_hands.HandLandmark.THUMB_TIP]
    index = hand_landmarks.landmark[mp_hands.HandLandmark.INDEX_FINGER_TIP]
    dist  = math.hypot(thumb.x - index.x, thumb.y - index.y)
    cx    = int((thumb.x + index.x) / 2 * w)
    cy    = int((thumb.y + index.y) / 2 * h)
    return cx, cy, dist < PINCH_DIST


# ─── MAIN ──────────────────────────────────────────────────────────────────────
def main():
    image  = load_image()
    puzzle = Puzzle(image)

    cap = cv2.VideoCapture(0)
    cap.set(cv2.CAP_PROP_FRAME_WIDTH,  WIN_W)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, WIN_H)

    was_pinching = False

    with mp_hands.Hands(
        max_num_hands=1,
        min_detection_confidence=0.7,
        min_tracking_confidence=0.6,
    ) as hands:

        while True:
            ok, frame = cap.read()
            if not ok:
                break

            frame = cv2.flip(frame, 1)
            frame = cv2.resize(frame, (WIN_W, WIN_H))
            raw_frame = frame.copy()  # simpan frame bersih untuk capture selfie

            # ── Mediapipe process ──
            rgb     = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            results = hands.process(rgb)

            pinching = False
            fx, fy   = -1, -1

            if results.multi_hand_landmarks:
                hl = results.multi_hand_landmarks[0]
                fx, fy, pinching = get_pinch(hl, WIN_W, WIN_H)

                # gambar skeleton tangan
                mp_drawing.draw_landmarks(
                    frame, hl, mp_hands.HAND_CONNECTIONS,
                    mp_drawing.DrawingSpec(color=(0,200,255), thickness=2, circle_radius=3),
                    mp_drawing.DrawingSpec(color=(255,150,0), thickness=2),
                )

                # ── Pinch start: ambil piece ──
                if pinching and not was_pinching:
                    puzzle.pick(fx, fy)

                # ── Pinch hold: drag ──
                if pinching and puzzle.holding is not None:
                    puzzle.drag(fx, fy)

                # ── Pinch release: lepas piece ──
                if not pinching and was_pinching:
                    puzzle.release()

                # visual pinch point
                color_p = (0, 255, 0) if pinching else (0, 100, 255)
                cv2.circle(frame, (fx, fy), 12, color_p, -1)
                cv2.circle(frame, (fx, fy), 14, (255,255,255), 2)

            was_pinching = pinching

            # ── Gambar puzzle di atas frame kamera ──
            # Overlay semi-transparan untuk board area
            overlay = frame.copy()
            cv2.rectangle(overlay, (BOARD_X, BOARD_Y),
                          (BOARD_X+BOARD_SIZE, BOARD_Y+BOARD_SIZE), (20,20,20), -1)
            cv2.addWeighted(overlay, 0.3, frame, 0.7, 0, frame)

            puzzle.draw(frame)

            # ── UI teks ──
            placed = sum(1 for p in puzzle.pieces if p["placed"])
            total  = len(puzzle.pieces)
            cv2.putText(frame, f"Puzzle: {placed}/{total}",
                        (10, WIN_H - 60), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255,255,255), 2)
            cv2.putText(frame,
                        "CUBIT = drag | [U] upload gambar | [C] selfie | [S] shuffle | [N] baru | [Q] keluar",
                        (10, WIN_H - 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200,200,200), 1)

            if puzzle.solved:
                # Banner selesai
                banner = np.zeros((120, 500, 3), dtype=np.uint8)
                banner[:] = (30, 200, 30)
                cv2.putText(banner, "PUZZLE SELESAI!", (30, 55),
                            cv2.FONT_HERSHEY_DUPLEX, 1.4, (255,255,255), 3)
                cv2.putText(banner, "Tekan S untuk main lagi",
                            (60, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255,255,0), 2)
                bx = (WIN_W - 500) // 2
                by = (WIN_H - 120) // 2
                frame[by:by+120, bx:bx+500] = banner

            cv2.imshow("Mini Puzzle - MediaPipe", frame)

            key = cv2.waitKey(1) & 0xFF
            if key == ord('q'):
                break
            elif key == ord('s'):
                puzzle.shuffle()
            elif key == ord('n'):
                # unduh gambar baru
                if os.path.exists(IMG_PATH):
                    os.remove(IMG_PATH)
                # paksa download ulang dengan seed baru
                new_url = f"https://picsum.photos/560/560?random={random.randint(1,9999)}"
                try:
                    urllib.request.urlretrieve(new_url, IMG_PATH)
                    image  = load_image()
                    puzzle = Puzzle(image)
                except Exception:
                    pass
            elif key == ord('u'):
                # upload gambar dari file
                new_img = upload_image()
                if new_img is not None:
                    image  = new_img
                    puzzle = Puzzle(image)
            elif key == ord('c'):
                # capture frame kamera sekarang jadi gambar puzzle
                image  = capture_image(raw_frame)
                puzzle = Puzzle(image)

    cap.release()
    cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
