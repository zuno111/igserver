@echo off
chcp 65001 >nul
title igPress + RSSHub 서버
echo.
echo   igPress 와 RSSHub 를 함께 시작합니다...
echo.
where docker >nul 2>nul
if errorlevel 1 (
  echo   [안내] Docker Desktop 이 설치되어 있지 않습니다.
  echo   https://www.docker.com/products/docker-desktop 에서 설치한 뒤 다시 실행하세요.
  echo   (소셜 모니터링의 RSSHub 없이 igPress 만 쓰려면 "시작_Windows.bat" 을 실행하세요.)
  echo.
  pause
  exit /b
)
docker compose up -d --build
echo.
echo   완료되었습니다.
echo   - igPress 관리:  http://localhost:4100
echo   - RSSHub:        http://localhost:1200
echo.
echo   종료하려면:  docker compose down
echo.
start "" "http://localhost:4100"
pause
