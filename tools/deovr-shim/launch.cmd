@echo off
REM Open deovr.com in the installed DisplayXR Browser with the DeoVR adapter loaded, in its OWN
REM profile (so it never hands the URL to an already-running instance). Run non-elevated.
REM Usage: launch.cmd [url]     (run `node build.mjs` once first, to fill sdk\)
setlocal
set "EXT=%~dp0"
set "EXT=%EXT:~0,-1%"
set "PROFILE=%LOCALAPPDATA%\DisplayXR\deovr-shim-profile"
set "URL=%~1"
if "%URL%"=="" set "URL=https://deovr.com/"
start "" "C:\Program Files\DisplayXR\Browser\chrome.exe" ^
  --load-extension="%EXT%" ^
  --user-data-dir="%PROFILE%" ^
  --no-first-run --no-default-browser-check ^
  --window-size=1100,700 ^
  --enable-logging --log-file="%TEMP%\dxr_deovr_chrome.log" --v=1 ^
  "%URL%"
endlocal
