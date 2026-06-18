'use strict';
// src/telegram.js — Отправка в Telegram (только ежедневная статистика)
const axios   = require('axios');
const errLog  = require('./logger').error;
const statsLog = require('./logger').stats;

const TOKEN   = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

async function tg(text) {
  if (!TOKEN || !CHAT_ID) {
    errLog.error('Telegram: TELEGRAM_TOKEN или TELEGRAM_CHAT_ID не заданы');
    return false;
  }

  try {
    await axios.post(
      `https://api.telegram.org/bot${TOKEN}/sendMessage`,
      { chat_id: CHAT_ID, text, parse_mode: 'HTML' },
      { timeout: 10000 }
    );
    statsLog.info('Telegram: сообщение отправлено');
    return true;
  } catch (err) {
    const errData = err.response?.data;
    errLog.error(`Telegram отправка: ${JSON.stringify(errData) || err.message}`);

    // Retry без HTML если проблема с разметкой
    if (errData?.description?.includes('parse')) {
      try {
        await axios.post(
          `https://api.telegram.org/bot${TOKEN}/sendMessage`,
          { chat_id: CHAT_ID, text: text.replace(/<[^>]+>/g, '') },
          { timeout: 10000 }
        );
        statsLog.info('Telegram: отправлено без HTML-разметки');
        return true;
      } catch (e) {
        errLog.error(`Telegram повторная ошибка: ${e.message}`);
      }
    }
    return false;
  }
}

module.exports = { tg };
