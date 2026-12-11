@echo off
setlocal
title FlowClean - Xoa Logo Flow / Metadata
cd /d "%~dp0"

echo ==================================================
echo   FlowClean - Khoi dong ung dung cuc bo
echo ==================================================
echo.

if not exist "package.json" (
    echo [LOI] Khong tim thay file package.json!
    echo Hay GIAI NEN ^(Extract All^) file .zip ra thu muc rieng truoc khi chay start.bat.
    echo.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [LOI] May ban chua cai Node.js!
    echo Ung dung can Node.js ^(ban LTS 18 tro len^) de chay lan dau.
    echo Tai mien phi tai: https://nodejs.org/
    echo.
    set "OPEN_NODE="
    set /p "OPEN_NODE=Nhan Y roi Enter de mo trang tai Node.js, hoac Enter de thoat: "
    if /i "%OPEN_NODE%"=="Y" start "" "https://nodejs.org/"
    pause
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [LOI] Khong tim thay lenh npm trong PATH!
    echo Vui long cai lai Node.js ban LTS tai: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

set "NODE_MAJOR=0"
for /f "tokens=1 delims=.v" %%i in ('node -v') do set "NODE_MAJOR=%%i"
if %NODE_MAJOR% lss 18 (
    echo [LOI] Phien ban Node.js hien tai qua cu ^(can Node.js 18 LTS tro len^).
    echo Hay cap nhat Node.js tai: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

if not exist "node_modules\.bin\vite.cmd" (
    echo Dang cai dat thu vien lan dau ^(chi mat khoang 15-30 giay^)...
    call npm install
    if errorlevel 1 (
        echo.
        echo [LOI] Cai dat thu vien ^(npm install^) that bai!
        echo Kiem tra ket noi mang hoac thu chay lai start.bat.
        echo.
        pause
        exit /b 1
    )
)

echo.
echo Dang mo may chu cuc bo va trinh duyet...
echo Neu trinh duyet khong tu mo, hay copy dia chi http://localhost:5173 ben duoi dan vao Chrome/Edge.
echo Luu y: Giu nguyen cua so den nay trong luc su dung app.
echo.

call npm run dev -- --open
if errorlevel 1 (
    echo.
    echo [LOI] Khong the khoi dong may chu cuc bo.
)

echo.
pause
exit /b 0
