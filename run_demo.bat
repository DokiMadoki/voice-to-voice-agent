@echo off
cd /d "%~dp0"
echo Starting Voice-to-Voice Support Demo on http://127.0.0.1:8000 ...
echo Open http://127.0.0.1:8000 in Chrome or Edge.
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
pause
