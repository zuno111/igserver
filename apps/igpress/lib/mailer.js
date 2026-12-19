'use strict';
// 메일 발송 엔진 — SMTP(nodemailer) 실연동 + 폴백
// 설정 우선순위: 언론사별 SMTP 설정 > 서버 환경변수 > 폴백(미발송 큐)
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');

function resolveSmtp(pub) {
  // 언론사 설정
  if (pub && pub.smtp_host && pub.smtp_user) {
    return {
      host: pub.smtp_host, port: pub.smtp_port || 587,
      user: pub.smtp_user, pass: pub.smtp_pass || '',
      from: pub.smtp_from || pub.smtp_user,
    };
  }
  // 서버 환경변수
  if (process.env.SMTP_HOST && process.env.SMTP_USER) {
    return {
      host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587),
      user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '',
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
    };
  }
  return null;
}

function buildTransport(cfg) {
  return nodemailer.createTransport({
    host: cfg.host, port: cfg.port,
    secure: cfg.port === 465,
    auth: cfg.user && cfg.pass ? { user: cfg.user, pass: cfg.pass } : undefined,
    tls: { rejectUnauthorized: false }, // 사설/자체 서명 인증서 허용
  });
}

// 폴백: 실제 발송 대신 파일로 저장(미리보기용). 데이터 폴더의 outbox/
function fallbackSave(dataDir, toList, subject, html) {
  const dir = path.join(dataDir, 'outbox');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, stamp + '.html');
  const header = `<!-- TO: ${toList.join(', ')} -->\n<!-- SUBJECT: ${subject} -->\n`;
  fs.writeFileSync(file, header + html, 'utf8');
  return file;
}

// 여러 수신자에게 발송 (각자에게 개별 발송 — 구독취소 링크 치환 위해)
async function sendBulk({ pub, dataDir, recipients, subject, htmlFor }) {
  const cfg = resolveSmtp(pub);

  // SMTP 설정이 없으면 폴백(미발송 큐 + 미리보기 저장)
  if (!cfg) {
    const sample = recipients[0] ? htmlFor(recipients[0]) : '<p>(수신자 없음)</p>';
    const file = fallbackSave(dataDir, recipients.map((r) => r.email), subject, sample);
    return { via: 'fallback', sent: 0, failed: 0, queued: recipients.length, previewFile: file, errors: [] };
  }

  // SMTP 설정이 있으면 실제 발송 시도 (verify 실패와 무관하게 send 시도)
  const transporter = buildTransport(cfg);
  let sent = 0, failed = 0;
  const errors = [];
  for (const r of recipients) {
    const html = htmlFor(r);
    try {
      await transporter.sendMail({ from: cfg.from, to: r.email, subject, html });
      sent++;
    } catch (e) { failed++; if (errors.length < 10) errors.push(r.email + ': ' + e.message); }
  }
  // 전부 실패하면 미리보기라도 남겨 운영자가 확인할 수 있게
  if (sent === 0 && failed > 0) {
    const sample = recipients[0] ? htmlFor(recipients[0]) : '';
    try { fallbackSave(dataDir, recipients.map((r) => r.email), subject, sample); } catch (e) {}
  }
  return { via: 'smtp', sent, failed, queued: 0, errors };
}

function status(pub) {
  const cfg = resolveSmtp(pub);
  return { live: !!cfg, host: cfg ? cfg.host : null, from: cfg ? cfg.from : null };
}

module.exports = { sendBulk, status, resolveSmtp };
