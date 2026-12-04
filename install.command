#!/bin/bash
# AudioFX - pemasang panel untuk Premiere Pro (macOS)
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.audiofx.panel"

echo ""
echo " AudioFX - pemasang panel untuk Premiere Pro (macOS)"
echo " ---------------------------------------------------"
echo " Tujuan: $DEST"
echo ""

if pgrep -xq "Adobe Premiere Pro 2026" || pgrep -fq "Adobe Premiere Pro"; then
  echo " [!] Premiere Pro sedang terbuka. Panel baru terbaca setelah Premiere dibuka ulang."
  echo ""
fi

mkdir -p "$DEST"
rsync -a --delete --exclude install.bat --exclude install.command --exclude .debug --exclude .git --exclude .gitignore --exclude .gitattributes --exclude README.md "$SRC/" "$DEST/" || { echo " [x] Gagal menyalin file."; read -n1 -r -p " Tekan tombol apa saja..."; exit 1; }

# Izinkan panel yang tidak ditandatangani (CEP 9-12)
for V in 9 10 11 12; do defaults write "com.adobe.CSXS.$V" PlayerDebugMode 1; done
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null

echo " [v] Terpasang."
echo ""
echo " Buka (atau buka ulang) Premiere Pro, lalu: Window > Extensions > AudioFX"
echo ""
read -n1 -r -p " Tekan tombol apa saja untuk menutup..."
