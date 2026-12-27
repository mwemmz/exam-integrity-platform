@echo off
rem Opens the exam full screen, with no address bar, tabs or menus, in a fresh throw-away profile.
rem Put this on the lab computers' desktop. Change EXAM_URL to your exam site.
set EXAM_URL=https://exam-integrity-client.onrender.com
set PROFILE=%TEMP%\exam-profile-%RANDOM%
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --kiosk --no-first-run --user-data-dir="%PROFILE%" --disable-features=Translate --overscroll-history-navigation=0 "%EXAM_URL%"
) else (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --kiosk --edge-kiosk-type=fullscreen --no-first-run --user-data-dir="%PROFILE%" "%EXAM_URL%"
)
