#!/usr/bin/env bash
cd "$(dirname "$0")"
echo ""
echo "  igPress 를 시작합니다..."
echo ""
if ! command -v node >/dev/null 2>&1; then
  echo "  [안내] Node.js 가 설치되어 있지 않습니다."
  echo "  단독 실행파일(igpress-macos-* / igpress-linux-x64)을 받으셨다면 그 파일을 실행하세요."
  echo "  또는 https://nodejs.org 에서 Node.js 를 설치한 뒤 다시 실행하세요."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "  최초 1회 준비 중입니다. 잠시만 기다려 주세요..."
  npm install
fi
node server.js
