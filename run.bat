@echo off
title Mini Puzzle - Web Version
cd /d "%~dp0"

echo.
echo ========================================
echo   Mini Puzzle - Web Version
echo ========================================
echo.
echo  [1] Buka di browser (langsung)
echo  [2] Serve via HTTP (localhost:8000)
echo  [3] Jalankan versi Python (lama)
echo.
set /p CHOICE="Pilih [1/2/3]: "

if "%CHOICE%"=="1" (
  start "" "index.html"
  echo.
  echo [OK] Dibuka di browser. Drag mouse langsung bisa dipakai.
  echo      Untuk hand tracking, gunakan opsi [2].
  goto end
)

if "%CHOICE%"=="2" (
  echo.
  echo [INFO] Serving di http://localhost:8000
  echo        Tekan Ctrl+C untuk停止.
  echo.
  where python >nul 2>&1
  if %ERRORLEVEL% EQU 0 (
    start "" "http://localhost:8000"
    python -m http.server 8000
  ) else (
    where py >nul 2>&1
    if %ERRORLEVEL% EQU 0 (
      start "" "http://localhost:8000"
      py -m http.server 8000
    ) else (
      echo [ERROR] Python tidak ditemukan. Install Python dulu.
      pause
    )
  )
  goto end
)

if "%CHOICE%"=="3" (
  "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" puzzle_game.py
  goto end
)

echo [ERROR] Pilihan tidak valid.

:end
pause