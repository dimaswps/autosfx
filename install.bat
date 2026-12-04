@echo off
setlocal
title AudioFX - Pasang panel Premiere
set "SRC=%~dp0"
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.audiofx.panel"

echo.
echo  AudioFX - pemasang panel untuk Premiere Pro (Windows)
echo  -----------------------------------------------------
echo  Tujuan: %DEST%
echo.

tasklist /FI "IMAGENAME eq Adobe Premiere Pro.exe" 2>nul | find /I "Adobe Premiere Pro.exe" >nul
if not errorlevel 1 (
  echo  [!] Premiere Pro sedang terbuka. Panel baru terbaca setelah Premiere dibuka ulang.
  echo.
)

if not exist "%APPDATA%\Adobe\CEP\extensions" mkdir "%APPDATA%\Adobe\CEP\extensions"
robocopy "%SRC%." "%DEST%" /MIR /NFL /NDL /NJH /NJS /NP /XF install.bat install.command .debug README.md .gitignore .gitattributes /XD .git >nul
if errorlevel 8 (
  echo  [x] Gagal menyalin file. Coba jalankan lagi.
  pause
  exit /b 1
)

rem Izinkan panel yang tidak ditandatangani (CEP 9-12)
for %%V in (9 10 11 12) do reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1

echo  [v] Terpasang.
echo.
echo  Buka (atau buka ulang) Premiere Pro, lalu: Window ^> Extensions ^> AudioFX
echo.
pause
