@echo off
cd /d "%~dp0"
echo Dang khoi dong FlowClean Web App...
if not exist node_modules (
  echo Cai dat dependencies lan dau...
  call npm install
)
call npm run dev -- --open
