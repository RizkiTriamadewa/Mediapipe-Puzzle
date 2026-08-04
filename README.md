# 🧩 Mini Puzzle — Web Version

Mini puzzle game berbasis web dengan drag-and-drop mouse, dan **opsional** kontrol gesture tangan via webcam (MediaPipe Hands).

## ✨ Fitur

- 🎨 **Landing page** animasi dengan gradient, floating shapes, dan transisi halus
- 🖱️ **Drag & drop** puzzle pieces dengan mouse
- ✋ **Hand tracking** via webcam (cubit ibu jari + telunjuk untuk grab, lepas untuk drop)
- 🖼️ **Gambar bebas**: random dari internet atau upload sendiri
- 🎉 **Animasi menang** dengan confetti
- ⚡ **Timer & progress bar** real-time
- 📱 **Responsive** design

## 🚀 Cara Menjalankan

### Opsi 1 — Buka langsung (paling cepat)
Cukup **double-click** `index.html`. Mouse drag langsung bisa dipakai.
> ⚠️ Hand tracking butuh HTTPS atau `localhost` (lihat Opsi 2).

### Opsi 2 — Local server (untuk hand tracking)
Buka terminal di folder ini, lalu jalankan salah satu:

**Pakai Python:**
```bash
python -m http.server 8000
```

**Pakai Node.js:**
```bash
npx serve -l 8000
```

Kemudian buka `http://localhost:8000` di browser.

## 🎮 Kontrol

| Aksi | Mouse | Keyboard |
|------|-------|----------|
| Ambil & geser piece | Drag & drop | — |
| Mulai game | Klik **Mulai Main** | — |
| Acak ulang pieces | Klik tombol 🔀 | `S` |
| Gambar baru random | Klik tombol 🔄 | `N` |
| Upload gambar | Klik tombol 📁 | — |
| Hand tracking | Klik tombol ✋ | — |
| Kembali ke home | Klik tombol ← | — |

## 📁 Struktur File

```
Mediapipe-Puzzle/
├── index.html         # Halaman utama
├── style.css          # Semua styling + animasi
├── script.js          # Logic puzzle, drag-drop, MediaPipe
├── puzzle_game.py     # Versi Python asli (tetap ada)
├── puzzle_image.jpg   # Gambar default (backup)
├── requirements.txt   # Deps versi Python
├── run.bat            # Launcher Python
└── README.md          # File ini
```

## 🛠️ Tech Stack

- **Vanilla JS** (no framework, no build step)
- **CSS animations** (keyframes, transitions, gradients)
- **MediaPipe Hands** via CDN (Google's ML library untuk deteksi jari)
- **Canvas API** untuk slicing gambar & confetti

## 💡 Tips

- Kalau webcam tidak bisa diakses, browser akan minta izin — klik **Allow**.
- Untuk hasil terbaik, gunakan browser **Chrome** atau **Edge**.
- Pastikan pencahayaan cukup saat menggunakan hand tracking.
