# AudioFX — panel Premiere Pro

Panel untuk mix dialog otomatis di Premiere Pro (2025 ke atas). AudioFX menganalisis tiap track audio, lalu:

- memasang EQ dan kompresor di track Mic, dengan setelan yang menyesuaikan kondisi audionya,
- membuat submix **Dialog** dan merutekan semua Mic ke sana,
- memasang pengaman suara pecah (Hard Limiter) di Master.

Backup project selalu dibuat di folder `AudioFX Backup` sebelum ada yang diubah.

## Pasang

1. Unduh repo ini (**Code → Download ZIP**), lalu ekstrak.
2. Windows: klik dua kali `install.bat`.
   macOS: buka Terminal, ketik `bash ` (dengan spasi), seret `install.command` ke jendela Terminal, lalu tekan Enter.
3. Buka (atau buka ulang) Premiere Pro → **Window → Extensions → AudioFX**.

## Update

Klik ikon panah di kanan atas panel. Kalau ada versi baru, muncul titik ungu di ikon itu. Panel akan mengunduh versi baru dari repo ini lalu memuat ulang dirinya sendiri. Project yang sedang terbuka tidak disentuh.

## Merilis versi baru (untuk pengelola)

1. Naikkan `ExtensionBundleVersion` **dan** `Extension Version` di `CSXS/manifest.xml`, misalnya `0.3.0` → `0.3.1`.
2. Upload / push ke branch `main`.

Panel membandingkan versi di `CSXS/manifest.xml` milik repo dengan versi yang terpasang. Kalau versinya tidak dinaikkan, pengguna tidak akan melihat update.
