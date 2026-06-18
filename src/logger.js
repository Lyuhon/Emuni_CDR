'use strict';
// src/logger.js — Раздельные лог-файлы по доменам
const { createLogger, format, transports } = require('winston');
const path = require('path');
const fs   = require('fs');

const LOGS_DIR = process.env.LOGS_DIR || path.join(process.cwd(), 'logs');
fs.mkdirSync(LOGS_DIR, { recursive: true });

const TIMESTAMP = format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });
const PRINT = format.printf(({ timestamp, level, message }) =>
  `[${timestamp}] [${level.toUpperCase().padEnd(5)}] ${message}`
);
const CONSOLE_FMT = format.combine(format.colorize(), TIMESTAMP, PRINT);
const FILE_FMT    = format.combine(TIMESTAMP, PRINT);

function makeLogger(name) {
  return createLogger({
    level: 'info',
    transports: [
      new transports.File({
        filename : path.join(LOGS_DIR, `${name}.log`),
        format   : FILE_FMT,
        maxsize  : 10 * 1024 * 1024,  // 10 MB на файл
        maxFiles : 7,                  // 7 ротаций = ~70 MB max
        tailable : true,
      }),
      new transports.Console({ format: CONSOLE_FMT }),
    ],
  });
}

module.exports = {
  cdr     : makeLogger('cdr'),       // входящие CDR-события
  download: makeLogger('downloads'), // скачивание файлов с UCM
  bitrix  : makeLogger('bitrix'),    // интеграция с Bitrix24
  error   : makeLogger('errors'),    // все ошибки
  stats   : makeLogger('stats'),     // ежедневная статистика
};
