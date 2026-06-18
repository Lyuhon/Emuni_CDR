'use strict';
// src/ucm.js — Авторизация в Grandstream UCM + скачивание записей
const axios  = require('axios');
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const https  = require('https');
const log    = require('./logger').download;
const errLog = require('./logger').error;

const UCM_HOST       = process.env.UCM_HOST;               // http://192.168.x.x
const UCM_USER       = process.env.UCM_USER || 'admin';
const UCM_PASS       = process.env.UCM_PASS;
const UCM_IGNORE_SSL = process.env.UCM_IGNORE_SSL === 'true';
const RECORDS_DIR    = process.env.RECORDS_DIR || path.join(process.cwd(), 'records');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// ── Кэш сессии ────────────────────────────────────────────────────────────
let _cookie     = null;
let _cookieExp  = 0;

const ucmAxios = axios.create({
  baseURL : UCM_HOST,
  timeout : 30_000,
  httpsAgent: UCM_IGNORE_SSL
    ? new https.Agent({ rejectUnauthorized: false })
    : undefined,
});

// ── Логин в UCM ───────────────────────────────────────────────────────────
async function login() {
  if (_cookie && Date.now() < _cookieExp) return _cookie;

  if (!UCM_HOST || !UCM_PASS) {
    throw new Error('UCM_HOST или UCM_PASS не заданы в .env');
  }

  log.info(`UCM login: ${UCM_HOST} (user=${UCM_USER})`);

  const res = await ucmAxios.post('/api/v2.0/uapi', {
    request: { action: 'login', username: UCM_USER, password: md5(UCM_PASS) },
  });

  // Grandstream может вернуть куку в теле ответа или в Set-Cookie
  const bodyCookie = res.data?.response?.cookie;
  const setCookie  = res.headers['set-cookie'];

  if (bodyCookie) {
    _cookie    = `session_id=${bodyCookie}`;
    _cookieExp = Date.now() + 28 * 60_000; // 28 мин (UCM сессия обычно 30 мин)
    log.info(`UCM login OK (cookie из тела: ${bodyCookie.slice(0, 8)}...)`);
    return _cookie;
  }

  if (setCookie?.length) {
    _cookie    = setCookie.map(c => c.split(';')[0]).join('; ');
    _cookieExp = Date.now() + 28 * 60_000;
    log.info(`UCM login OK (cookie из заголовка)`);
    return _cookie;
  }

  const status = res.data?.response?.status;
  throw new Error(`UCM login failed: status=${status}, ответ=${JSON.stringify(res.data)}`);
}

function invalidateSession() {
  _cookie    = null;
  _cookieExp = 0;
}

// ── Парсинг поля записи ───────────────────────────────────────────────────
/**
 * "2026-06/auto-xxx.wav@192.168.1.100" → { ucmPath, fileName, year, month }
 */
function parseRecordingField(raw) {
  if (!raw || raw === '—') return null;

  const atIdx   = raw.indexOf('@');
  const ucmPath = (atIdx >= 0 ? raw.slice(0, atIdx) : raw).trim();
  if (!ucmPath) return null;

  const parts    = ucmPath.split('/');
  const fileName = parts[parts.length - 1];
  const datePart = parts.length >= 2 ? parts[0] : ''; // "2026-06"

  const [year = '', month = ''] = datePart.split('-');

  return { ucmPath, fileName, year, month };
}

// ── Локальный путь хранения ───────────────────────────────────────────────
/**
 * Строит локальный путь по дате из startTime CDR.
 * records/YYYY/MM/DD/filename.wav
 */
function buildLocalPath(fileName, startTime) {
  let year, month, day;

  try {
    const d = new Date(startTime.replace(' ', 'T'));
    if (isNaN(d)) throw new Error('invalid date');
    year  = String(d.getFullYear());
    month = String(d.getMonth() + 1).padStart(2, '0');
    day   = String(d.getDate()).padStart(2, '0');
  } catch {
    const d = new Date();
    year  = String(d.getFullYear());
    month = String(d.getMonth() + 1).padStart(2, '0');
    day   = String(d.getDate()).padStart(2, '0');
    log.warn(`Не удалось распарсить startTime="${startTime}", используем текущую дату`);
  }

  const dir      = path.join(RECORDS_DIR, year, month, day);
  const filePath = path.join(dir, fileName);
  return { dir, filePath, year, month, day };
}

// ── Скачивание записи (с ретраями) ────────────────────────────────────────
const RETRY_DELAYS = [5_000, 15_000, 30_000]; // 5с, 15с, 30с

async function downloadRecording(recordingField, startTime) {
  if (!UCM_HOST || !UCM_PASS) {
    log.warn('UCM_HOST/UCM_PASS не заданы — скачивание пропущено');
    return null;
  }

  const parsed = parseRecordingField(recordingField);
  if (!parsed) {
    log.warn(`Пустой или некорректный путь к записи: "${recordingField}"`);
    return null;
  }

  const { ucmPath, fileName } = parsed;
  const { dir, filePath }     = buildLocalPath(fileName, startTime);

  if (fs.existsSync(filePath)) {
    const sz = fs.statSync(filePath).size;
    log.info(`Файл уже есть: ${filePath} (${fmtSize(sz)})`);
    return filePath;
  }

  log.info(`Скачиваем: ${ucmPath} → ${filePath}`);

  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    if (attempt > 0) {
      const delay = RETRY_DELAYS[attempt - 1];
      log.info(`Попытка ${attempt + 1}/${RETRY_DELAYS.length + 1}, ждём ${delay / 1000}с...`);
      await sleep(delay);
    }

    try {
      const cookie = await login();

      const response = await ucmAxios.get('/api/v2.0/uapi/recording/download', {
        params       : { file: ucmPath },
        headers      : { Cookie: cookie },
        responseType : 'stream',
        timeout      : 120_000,
      });

      // Проверяем что UCM не вернул JSON с ошибкой вместо файла
      const ct = response.headers['content-type'] || '';
      if (ct.includes('application/json')) {
        const chunks = [];
        for await (const chunk of response.data) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString();
        throw new Error(`UCM вернул JSON вместо файла: ${body.slice(0, 200)}`);
      }

      fs.mkdirSync(dir, { recursive: true });

      await streamToFile(response.data, filePath);

      const sz = fs.statSync(filePath).size;
      log.info(`✅ Скачано: ${filePath} (${fmtSize(sz)})`);
      return filePath;

    } catch (err) {
      const status = err.response?.status;
      errLog.error(`Попытка ${attempt + 1} провалена: [HTTP ${status || 'n/a'}] ${err.message}`);

      // Сброс сессии при auth ошибках
      if (status === 401 || status === 403) {
        invalidateSession();
      }

      // Удаляем битый файл если создался
      if (fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch {}
      }

      if (attempt === RETRY_DELAYS.length) {
        errLog.error(`❌ Не удалось скачать "${ucmPath}" после ${RETRY_DELAYS.length + 1} попыток`);
        return null;
      }
    }
  }

  return null;
}

// ── Утилиты ───────────────────────────────────────────────────────────────
function streamToFile(stream, filePath) {
  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(filePath);
    stream.pipe(writer);
    writer.on('finish', resolve);
    writer.on('error', reject);
    stream.on('error', reject);
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fmtSize(bytes) {
  if (bytes < 1024)        return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

module.exports = { downloadRecording, parseRecordingField, buildLocalPath, fmtSize };
