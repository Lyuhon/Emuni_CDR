'use strict';
// index.js — UCM CDR Webhook сервер v2.0
require('dotenv').config();

const express = require('express');
const cron    = require('node-cron');

const cdrLog  = require('./src/logger').cdr;
const errLog  = require('./src/logger').error;

const { processCdr }             = require('./src/cdr');
const { tg }                     = require('./src/telegram');
const stats                      = require('./src/stats');
const { downloadRecording }      = require('./src/ucm');

const app  = express();
const PORT = process.env.PORT || 3000;
const TZ   = process.env.TZ || 'Asia/Tashkent';

// ── Парсинг тела любого формата от UCM ────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.text({ type: ['text/xml', 'application/xml', 'text/plain', '*/*'] }));

// ── Ежедневный отчёт в Telegram ───────────────────────────────────────────
const REPORT_CRON = process.env.REPORT_CRON || '59 23 * * *';
cron.schedule(REPORT_CRON, async () => {
  require('./src/logger').stats.info('Отправляю ежедневный отчёт в Telegram...');
  const msg = stats.formatTelegramReport();
  await tg(msg);
}, { timezone: TZ });

// ── CDR Webhook обработчик ─────────────────────────────────────────────────
async function handleCdr(req, res) {
  // Отвечаем UCM немедленно, не блокируем
  res.sendStatus(200);

  const raw         = req.body;
  const bodyType    = typeof raw;
  const contentType = req.headers['content-type'] || 'не указан';
  const isEmpty     = !raw || (bodyType === 'object' && Object.keys(raw).length === 0);

  cdrLog.info(`Входящий: ${req.method} ${req.path} [${contentType}]`);

  if (isEmpty) {
    errLog.error(
      `Пустое тело! Content-Type="${contentType}" — ` +
      `UCM шлёт нестандартный формат. Проверь настройки CDR webhook.`
    );
    return;
  }

  // Если UCM прислал XML/plain-text — логируем и выходим
  if (bodyType === 'string') {
    cdrLog.info(`Получен raw string (${contentType}):\n${raw.slice(0, 500)}`);
    errLog.error(
      `UCM прислал текст/XML, а не JSON/form-data. ` +
      `Настрой в UCM → CDR → HTTP format: application/json или form-data.`
    );
    return;
  }

  // Фоновая обработка
  setImmediate(() => {
    processCdr(raw).catch(err => {
      errLog.error(`processCdr unhandled: ${err.message}\n${err.stack}`);
    });
  });
}

// ── Роуты ─────────────────────────────────────────────────────────────────
app.post('/cdr', handleCdr);
app.post('/',    handleCdr);

// Health check
app.get('/', (req, res) => res.json({
  status    : 'ok',
  time      : new Date().toISOString(),
  timezone  : TZ,
  dailyStats: stats.getSummary(),
  env: {
    UCM_HOST      : process.env.UCM_HOST     ? `✅ ${process.env.UCM_HOST}`                     : '❌ не задан',
    BITRIX_WEBHOOK: process.env.BITRIX_WEBHOOK ? '✅ задан'                                     : '❌ не задан',
    TELEGRAM      : process.env.TELEGRAM_TOKEN ? '✅ задан'                                     : '❌ не задан',
  },
}));

// Текущая статистика (JSON)
app.get('/stats', (req, res) => res.json(stats.getSummary()));

// Принудительная отправка отчёта в Telegram
app.get('/report', async (req, res) => {
  const msg = stats.formatTelegramReport();
  const ok  = await tg(msg);
  res.json({ ok, preview: msg.replace(/<[^>]+>/g, '') });
});

// Проверка связи с Telegram
app.get('/test-telegram', async (req, res) => {
  const ok = await tg(
    `🟢 <b>CDR Webhook работает!</b>\n` +
    `Время: <code>${new Date().toISOString()}</code>\n` +
    `UCM: <code>${process.env.UCM_HOST || 'не задан'}</code>`
  );
  res.json({ ok });
});

// Симуляция CDR для тестирования
app.get('/test-cdr', async (req, res) => {
  const fake = {
    src         : req.query.src  || '1001',
    dst         : req.query.dst  || '9991234567',
    duration    : req.query.dur  || '42',
    billsec     : '40',
    disposition : 'ANSWERED',
    start       : new Date().toISOString().replace('T', ' ').slice(0, 19),
    recordingfile: req.query.rec || '', // передай путь к записи для теста
  };
  cdrLog.info(`[TEST-CDR] Симуляция: ${JSON.stringify(fake)}`);
  await processCdr(fake);
  res.json({ ok: true, data: fake });
});

// ── Запуск ────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  cdrLog.info(`════════════════════════════════════════`);
  cdrLog.info(`✅  UCM CDR Webhook v2.0 запущен`);
  cdrLog.info(`    Порт:     ${PORT}`);
  cdrLog.info(`    Timezone: ${TZ}`);
  cdrLog.info(`    UCM:      ${process.env.UCM_HOST || '❌ не задан'}`);
  cdrLog.info(`    Bitrix24: ${process.env.BITRIX_WEBHOOK ? '✅ задан' : '❌ не задан'}`);
  cdrLog.info(`    Telegram: ${process.env.TELEGRAM_TOKEN ? '✅ задан' : '❌ не задан'}`);
  cdrLog.info(`    Отчёт:   ${REPORT_CRON}`);
  cdrLog.info(`════════════════════════════════════════`);
  cdrLog.info(`Роуты:`);
  cdrLog.info(`  POST /      POST /cdr   — CDR Webhook от UCM`);
  cdrLog.info(`  GET  /      — health check + статистика`);
  cdrLog.info(`  GET  /stats — JSON статистика за день`);
  cdrLog.info(`  GET  /report — отправить отчёт в TG`);
  cdrLog.info(`  GET  /test-telegram — проверить Telegram`);
  cdrLog.info(`  GET  /test-cdr — симулировать звонок`);
  cdrLog.info(`════════════════════════════════════════`);
});
