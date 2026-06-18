'use strict';
// src/bitrix.js — Bitrix24 CRM: поиск контакта/лида + создание активности звонка
const axios  = require('axios');
const fs     = require('fs');
const path   = require('path');
const log    = require('./logger').bitrix;
const errLog = require('./logger').error;

const BITRIX_WEBHOOK    = process.env.BITRIX_WEBHOOK;   // https://xxx.bitrix24.ru/rest/1/TOKEN/
const MAX_FILE_BYTES    = parseInt(process.env.BITRIX_MAX_FILE_MB || '8') * 1024 * 1024;
const CREATE_LEAD       = process.env.BITRIX_CREATE_LEAD_IF_NOT_FOUND === 'true';

// ── HTTP-клиент Bitrix24 ───────────────────────────────────────────────────
function bx() {
  if (!BITRIX_WEBHOOK) throw new Error('BITRIX_WEBHOOK не задан в .env');
  const base = BITRIX_WEBHOOK.endsWith('/') ? BITRIX_WEBHOOK : BITRIX_WEBHOOK + '/';
  return axios.create({ baseURL: base, timeout: 20_000 });
}

// ── Нормализация номера для поиска ─────────────────────────────────────────
function normalizePhone(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  // Внутренние короткие номера — не ищем
  if (digits.length < 6) return null;

  if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8'))
    return '+7' + digits.slice(1);
  if (digits.length === 10 && digits[0] === '9')
    return '+7' + digits;
  if (digits.length === 9 && digits[0] === '9')
    return '+7' + digits;

  return '+' + digits; // международный
}

function isInternal(num) {
  return /^\d{1,5}$/.test((num || '').replace(/\D/g, ''));
}

// ── Поиск сущности по телефону ─────────────────────────────────────────────
async function findEntityByPhone(phone) {
  const normalized = normalizePhone(phone);
  if (!normalized) {
    log.info(`Пропуск поиска: "${phone}" — внутренний/короткий номер`);
    return null;
  }

  log.info(`Поиск в Bitrix24: ${normalized} (исходный: ${phone})`);

  // Сначала ищем контакт
  try {
    const res = await bx().post('crm.contact.list.json', {
      filter: { PHONE: normalized },
      select: ['ID', 'NAME', 'LAST_NAME', 'PHONE'],
    });
    const contacts = res.data?.result || [];
    if (contacts.length > 0) {
      const c = contacts[0];
      const name = `${c.NAME || ''} ${c.LAST_NAME || ''}`.trim();
      log.info(`✅ Найден контакт: ID=${c.ID} "${name}"`);
      return { type: 'CONTACT', typeId: 3, id: c.ID, name };
    }
  } catch (err) {
    errLog.error(`Bitrix24 crm.contact.list: ${err.message}`);
  }

  // Потом ищем лид
  try {
    const res = await bx().post('crm.lead.list.json', {
      filter: { PHONE: normalized },
      select: ['ID', 'NAME', 'PHONE'],
    });
    const leads = res.data?.result || [];
    if (leads.length > 0) {
      const l = leads[0];
      log.info(`✅ Найден лид: ID=${l.ID} "${l.NAME}"`);
      return { type: 'LEAD', typeId: 1, id: l.ID, name: l.NAME };
    }
  } catch (err) {
    errLog.error(`Bitrix24 crm.lead.list: ${err.message}`);
  }

  log.info(`❔ Не найдено в Bitrix24: ${normalized}`);

  // Создаём лид если включено
  if (CREATE_LEAD) {
    return createLead(normalized, phone);
  }

  return null;
}

// ── Создание нового лида ───────────────────────────────────────────────────
async function createLead(normalizedPhone, rawPhone) {
  log.info(`Создаём новый лид для ${normalizedPhone}`);
  try {
    const res = await bx().post('crm.lead.add.json', {
      fields: {
        NAME      : `Входящий звонок ${rawPhone}`,
        PHONE     : [{ VALUE: normalizedPhone, VALUE_TYPE: 'WORK' }],
        STATUS_ID : 'NEW',
        SOURCE_ID : 'CALL',
      },
    });
    const id = res.data?.result;
    if (!id) throw new Error(JSON.stringify(res.data));
    log.info(`✅ Создан новый лид: ID=${id}`);
    return { type: 'LEAD', typeId: 1, id, name: `Звонок ${rawPhone}` };
  } catch (err) {
    errLog.error(`Создание лида провалилось: ${err.message}`);
    return null;
  }
}

// ── Создание активности звонка ─────────────────────────────────────────────
/**
 * @param {{ type, typeId, id, name }} entity
 * @param {{ caller, callee, duration, disposition, startTime }} cdrData
 * @param {string|null} localRecordingPath
 */
async function addCallActivity(entity, cdrData, localRecordingPath) {
  const { caller, callee, duration, disposition, startTime } = cdrData;

  const isIncoming = isInternal(caller);             // звонит с внутреннего = входящий
  const extPhone   = isInternal(callee) ? caller : callee;
  const direction  = isIncoming ? 1 : 2;            // 1=входящий, 2=исходящий

  log.info(
    `Создаём активность: ${entity.type}#${entity.id} "${entity.name}" | ` +
    `${isIncoming ? '⬇️ входящий' : '⬆️ исходящий'} | ${caller}→${callee} | ${duration}с`
  );

  const startDt = toIso(startTime);
  const endDt   = toIso(startTime, parseInt(duration) || 0);

  const fields = {
    OWNER_TYPE_ID  : entity.typeId,
    OWNER_ID       : entity.id,
    TYPE_ID        : 2,                             // CALL
    SUBJECT        : `📞 ${caller} → ${callee} (${duration}с, ${disposition})`,
    START_TIME     : startDt,
    END_TIME       : endDt,
    COMPLETED      : 'Y',
    DIRECTION      : direction,
    DURATION       : parseInt(duration) || 0,
    DESCRIPTION    :
      `Звонок: ${caller} → ${callee}\n` +
      `Статус: ${disposition}\n` +
      `Длительность: ${duration} сек\n` +
      `Время начала: ${startTime}`,
    COMMUNICATIONS : [{
      VALUE : normalizePhone(extPhone) || extPhone,
      TYPE  : 'PHONE',
    }],
  };

  // ── Прикрепляем запись ──────────────────────────────────────────────────
  if (localRecordingPath && fs.existsSync(localRecordingPath)) {
    const sz       = fs.statSync(localRecordingPath).size;
    const fileName = path.basename(localRecordingPath);

    if (sz <= MAX_FILE_BYTES) {
      const base64 = fs.readFileSync(localRecordingPath).toString('base64');
      fields.FILES = [[fileName, base64]];
      log.info(`Прикрепляем файл: ${fileName} (${fmtMb(sz)})`);
    } else {
      log.warn(`Файл ${fmtMb(sz)} > лимит ${fmtMb(MAX_FILE_BYTES)} — прикладываем только путь`);
      fields.DESCRIPTION += `\n\n🎙 Запись: ${localRecordingPath} (${fmtMb(sz)}, хранится локально)`;
    }
  }

  try {
    const res = await bx().post('crm.activity.add.json', { fields });
    const actId = res.data?.result;
    if (actId) {
      log.info(`✅ Активность создана: ID=${actId}`);
      return actId;
    }
    errLog.error(`Bitrix24 crm.activity.add вернул: ${JSON.stringify(res.data)}`);
    return null;
  } catch (err) {
    errLog.error(`crm.activity.add: ${err.message}`);
    if (err.response?.data) errLog.error(`Ответ B24: ${JSON.stringify(err.response.data)}`);
    return null;
  }
}

// ── Утилиты ────────────────────────────────────────────────────────────────
function toIso(dateStr, addSec = 0) {
  try {
    const d = new Date(dateStr.replace(' ', 'T'));
    if (isNaN(d)) throw new Error('invalid');
    if (addSec) d.setSeconds(d.getSeconds() + addSec);
    return d.toISOString().slice(0, 19).replace('T', ' ');
  } catch {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
}

const fmtMb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

module.exports = { findEntityByPhone, addCallActivity, isInternal, normalizePhone };
