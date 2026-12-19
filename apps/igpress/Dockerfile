FROM node:22-slim

WORKDIR /app

# 네이티브 모듈(better-sqlite3) 빌드 도구 + 영상(ffmpeg) + 한글 고딕 폰트(본고딕·나눔)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ ffmpeg fontconfig fonts-noto-cjk fonts-nanum fonts-nanum-extra \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

# 번들 고딕 폰트(Pretendard 등)를 시스템 폰트로 등록(영상 카드 렌더용)
RUN mkdir -p /usr/share/fonts/igpress \
    && (cp -f assets/fonts/*.otf assets/fonts/*.ttf /usr/share/fonts/igpress/ 2>/dev/null || true) \
    && fc-cache -f >/dev/null 2>&1 || true

ENV PORT=4100
ENV IGPRESS_NO_OPEN=1
ENV IGPRESS_DATA_DIR=/data
VOLUME ["/data"]

EXPOSE 4100
CMD ["node", "server.js"]
