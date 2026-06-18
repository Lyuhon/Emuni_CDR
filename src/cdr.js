'use strict';
// src/cdr.js — Оркестратор обработки CDR: разбор → скачивание → Bitrix24 → статистика
const cdrLog = require('./logger').cdr;
const errLog = require('./logger').error;

const { downloadRecording }          = require('./ucm');
const { findEntityByPhone, addCallActivity, isInternal } = require('./bitrix');
const stats                          = require('./stats');

// ── Вытащить поле из объекта по нескольким возможным ключам ───────────────
function pick(obj, ...keys) {
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return String(v);
  }
  return '—';
}

// ── Иконка по статусу ──────────────────────────────────────────────────────
const ICON = {
  ANSWERED  : '✅', answered  : '✅',
  'NO ANSWER': '📵', 'no answer': '📵',
  BUSY      : '🔴', busy      : '🔴',
  FAILED    : '❌', failed    : '❌',
};

// ── Основная обработка одного CDR-события ──────────────────────────────────
async function processCdr(raw) {
  const d = raw.data || raw; // UCM иногда оборачивает данные в {data: {...}}

  const caller      = pick(d, 'src', 'callernum', 'callerid', 'from', 'caller');
  const callee      = pick(d, 'dst', 'calleenum', 'to', 'did', 'callee');
  const duration    = pick(d, 'duration', 'billsec');
  const disposition = pick(d, 'disposition', 'status');
  const recording   = pick(d, 'recordingfile', 'recordfiles', 'recording', 'record');
  const startTime   = pick(d, 'start', 'calldate', 'starttime', 'time');

  const icon         = ICON[disposition] ?? '📞';
  const hasRecording = recording !== '—' && recording.length > 0;

  cdrLog.info(
    `${icon} ${caller} → ${callee} | ${disposition} | ${duration}s | ` +
    `start: ${startTime} | rec: ${hasRecording ? recording : 'нет'}`
  );

  // ── 1. Скачать запись ───────────────────────────────────────────────────
  let localPath  = null;
  let downloaded = false;

  if (hasRecording) {
    try {
      localPath  = await downloadRecording(recording, startTime);
      downloaded = !!localPath;
    } catch (err) {
      errLog.error(`Скачивание записи упало: ${err.message}`);
    }
  }

  // ── 2. Bitrix24 ─────────────────────────────────────────────────────────
  let bitrixLinked   = false;
  let bitrixFailed   = false;
  let bitrixNotFound = false;

  // Определяем внешний номер: если один из номеров внутренний — берём другой
  const searchPhone =
    isInternal(caller) && !isInternal(callee) ? callee :
    isInternal(callee) && !isInternal(caller) ? caller :
    callee; // оба внешних или оба внутренних — ищем по callee

  try {
    if (process.env.BITRIX_WEBHOOK) {
      const entity = await findEntityByPhone(searchPhone);

      if (entity) {
        const cdrData  = { caller, callee, duration, disposition, startTime };
        const actId    = await addCallActivity(entity, cdrData, localPath);
        bitrixLinked   = !!actId;
        bitrixFailed   = !actId;
      } else {
        bitrixNotFound = true;
      }
    }
  } catch (err) {
    errLog.error(`Bitrix24 блок упал: ${err.message}\n${err.stack}`);
    bitrixFailed = true;
  }

  // ── 3. Статистика ───────────────────────────────────────────────────────
  stats.record({
    caller, callee, duration, disposition,
    hasRecording, downloaded,
    bitrixLinked, bitrixFailed, bitrixNotFound,
  });
}

module.exports = { processCdr };
