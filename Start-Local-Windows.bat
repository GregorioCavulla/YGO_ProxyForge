@echo off
setlocal
cd /d "%~dp0"

set "PY_CMD="
where py >nul 2>nul && set "PY_CMD=py -3"
if "%PY_CMD%"=="" (
    where python >nul 2>nul && set "PY_CMD=python"
)

if "%PY_CMD%"=="" (
    echo [ERRORE] Python 3.10+ non trovato nel sistema.
    echo Scaricalo da https://www.python.org/downloads/ (spunta "Add python.exe to PATH"^)
    echo oppure installalo con: winget install Python.Python.3.12
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/2] Creazione ambiente virtuale locale...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo Impossibile creare .venv.
        pause
        exit /b 1
    )
)

if not exist ".venv\.deps_installed" (
    echo [2/2] Installazione librerie Python ^(solo al primo avvio^)...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo Errore durante l'installazione delle dipendenze.
        pause
        exit /b 1
    )
    type nul > ".venv\.deps_installed"
)

".venv\Scripts\python.exe" run_local.py
pause
