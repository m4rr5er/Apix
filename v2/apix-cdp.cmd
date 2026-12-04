@echo off
rem Dev launcher: starts apix with WebView2 CDP debugging on port 9223.
rem The env var is the ONLY way to pass browser args to WebView2 — CLI args don't work.
set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223
start "" "%~dp0src-tauri\target\debug\apix.exe"
