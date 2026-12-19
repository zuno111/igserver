#!/usr/bin/env bash
cd "$(dirname "$0")"
echo ""
echo "  igPress 와 RSSHub 를 함께 시작합니다..."
echo ""
if ! command -v docker >/dev/null 2>&1; then
  echo "  [안내] Docker 가 설치되어 있지 않습니다."
  echo "  https://www.docker.com/products/docker-desktop 에서 설치한 뒤 다시 실행하세요."
  echo "  (RSSHub 없이 igPress 만 쓰려면 ./start_mac_linux.sh 를 실행하세요.)"
  exit 1
fi
docker compose up -d --build
echo ""
echo "  완료되었습니다."
echo "  - igPress 관리:  http://localhost:4100"
echo "  - RSSHub:        http://localhost:1200"
echo ""
echo "  종료하려면:  docker compose down"
