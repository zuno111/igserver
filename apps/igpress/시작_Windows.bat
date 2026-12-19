@echo off
chcp 65001 >nul
title igPress - 언론사 창간 플랫폼
echo.
echo   igPress 를 시작합니다...
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo   [안내] Node.js 가 설치되어 있지 않습니다.
  echo   단독 실행파일 igpress-win-x64.exe 를 받으셨다면 그 파일을 더블클릭하세요.
  echo   또는 https://nodejs.org 에서 Node.js 를 설치한 뒤 이 파일을 다시 실행하세요.
  echo.
  pause
  exit /b
)
if not exist node_modules (
  echo   최초 1회 준비 중입니다. 잠시만 기다려 주세요...
  call npm install
)
node server.js
pause
