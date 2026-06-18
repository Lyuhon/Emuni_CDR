'use strict';
// src/stats.js — Счётчики за текущий день, сброс в полночь
const statsLog = require('./logger').stats;

const state = makeEmpty(todayKey());

function todayKey() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function makeEmpty(date) {
  return {
    date,
    totalCalls:            0,
    answered:              0,
    missed:                0,
    busy:                  0,
    failed:                0,
    totalDurationSec:      0,
    recordings:            0,
    recordingsDownloaded:  0,
    bitrixLinked:          0,
    bitrixFailed:          0,
    bitrixNotFound:        0,
  };
}

/** Сброс в полночь */
function checkReset() {
  const today = todayKey();
  if (state.date !== today) {
    statsLog.info(`Новый день (${today}), сбрасываю счётчики`);
    Object.assign(state, makeEmpty(today));
  }
}

/**
 * Записать событие звонка.
 * @param {{
 *   caller: string, callee: string, duration: string, disposition: string,
 *   hasRecording: boolean, downloaded: boolean,
 *   bitrixLinked: boolean, bitrixFailed: boolean, bitrixNotFound: boolean
 * }} event
 */
function record(event) {
  checkReset();

  const disp = (event.disposition || '').toUpperCase();
  state.totalCalls++;
  if      (disp === 'ANSWERED')  state.answered++;
  else if (disp === 'NO ANSWER') state.missed++;
  else if (disp === 'BUSY')      state.busy++;
  else if (disp === 'FAILED')    state.failed++;

  state.totalDurationSec += parseInt(event.duration || 0);

  if (event.hasRecording)   state.recordings++;
  if (event.downloaded)     state.recordingsDownloaded++;
  if (event.bitrixLinked)   state.bitrixLinked++;
  if (event.bitrixFailed)   state.bitrixFailed++;
  if (event.bitrixNotFound) state.bitrixNotFound++;

  statsLog.info(
    `CALL | ${event.caller} → ${event.callee} | ${disp} | ` +
    `${event.duration}s | rec:${event.hasRecording ? '✓' : '✗'} | ` +
    `dl:${event.downloaded ? '✓' : '✗'} | bx:${event.bitrixLinked ? '✓' : '✗'}`
  );
}

function getSummary() {
  checkReset();
  const avgSec = state.answered > 0
    ? Math.round(state.totalDurationSec / state.answered)
    : 0;
  return { ...state, avgDurationSec: avgSec };
}

function formatTelegramReport() {
  const s = getSummary();

  const fmtTime = (sec) =>
    `${Math.floor(sec / 60)}м ${sec % 60}с`;

  const answerRate = s.totalCalls > 0
    ? ((s.answered / s.totalCalls) * 100).toFixed(1)
    : '0';

  return (
    `📊 <b>Итоги дня — ${s.date}</b>\n\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📞 Всего звонков:    <b>${s.totalCalls}</b>\n` +
    `✅ Отвечено:         <b>${s.answered}</b>  (${answerRate}%)\n` +
    `📵 Пропущено:        <b>${s.missed}</b>\n` +
    `🔴 Занято:           <b>${s.busy}</b>\n` +
    `❌ Ошибок:           <b>${s.failed}</b>\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `⏱ Общее время:      <b>${fmtTime(s.totalDurationSec)}</b>\n` +
    `⏱ Среднее время:    <b>${fmtTime(s.avgDurationSec)}</b>\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `🎙 Записей в CDR:   <b>${s.recordings}</b>\n` +
    `💾 Скачано:          <b>${s.recordingsDownloaded}</b>\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `🔗 Привязано к CRM: <b>${s.bitrixLinked}</b>\n` +
    `🔍 Не найдено в CRM:<b>${s.bitrixNotFound}</b>\n` +
    `⚠️ Ошибок CRM:      <b>${s.bitrixFailed}</b>`
  );
}

module.exports = { record, getSummary, formatTelegramReport };
