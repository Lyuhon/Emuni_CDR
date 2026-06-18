# UCM CDR Webhook v2.0

Принимает CDR-события от Grandstream UCM → скачивает записи → прикрепляет в Bitrix24 → ежедневная статистика в Telegram.

---

## Что делает

| Фича | Описание |
|---|---|
| 📥 CDR webhook | Принимает POST от UCM (JSON или form-data) |
| 💾 Записи звонков | Скачивает `.wav` с UCM, кладёт в `records/YYYY/MM/DD/` |
| 🔗 Bitrix24 | Ищет контакт/лид по номеру → создаёт активность «Звонок» с прикреплённой записью |
| 📊 Telegram | Ежедневный отчёт в 23:59 (время отправки настраивается) |
| 📋 Логи | 5 отдельных лог-файлов: `cdr.log`, `downloads.log`, `bitrix.log`, `errors.log`, `stats.log` |

---

## Быстрый старт

```bash
# 1. Клонируй / скопируй папку
cd ucm-cdr-webhook

# 2. Установи зависимости
npm install

# 3. Настрой переменные окружения
cp .env.example .env
nano .env          # заполни все нужные поля

# 4. Запуск
npm start

# Или через PM2 (рекомендуется для сервера)
npm install -g pm2
pm2 start index.js --name ucm-cdr
pm2 save
pm2 startup
```

---

## Переменные окружения (`.env`)

```env
PORT=3000
TZ=Asia/Tashkent

# Telegram — только для ежедневного отчёта
TELEGRAM_TOKEN=12345678:ABCDEFxxx
TELEGRAM_CHAT_ID=-1001234567890

# UCM Grandstream
UCM_HOST=http://192.168.1.100        # адрес вашего UCM
UCM_USER=admin
UCM_PASS=yourpassword
UCM_IGNORE_SSL=false                 # true если HTTPS с самоподписным сертом

# Хранилище
RECORDS_DIR=./records                # папка для записей
LOGS_DIR=./logs                      # папка для логов

# Bitrix24
BITRIX_WEBHOOK=https://XXX.bitrix24.ru/rest/1/YOURTOKEN/
BITRIX_MAX_FILE_MB=8                 # файлы больше — только путь в описании
BITRIX_CREATE_LEAD_IF_NOT_FOUND=false  # true = создавать лид если номер не найден

# Время ежедневного отчёта (cron)
REPORT_CRON=59 23 * * *
```

---

## Настройка UCM

В Grandstream UCM: **CDR → HTTP Server**

| Поле | Значение |
|---|---|
| URL | `http://ВАШ_СЕРВЕР_IP:3000/cdr` |
| Method | `POST` |
| Content-Type | `application/json` (рекомендуется) |

---

## Структура файлов

```
ucm-cdr-webhook/
├── index.js              # Сервер Express
├── src/
│   ├── cdr.js            # Оркестратор обработки CDR
│   ├── ucm.js            # UCM API: авторизация + скачивание
│   ├── bitrix.js         # Bitrix24: поиск + активности
│   ├── stats.js          # Счётчики дня + отчёт
│   ├── telegram.js       # Отправка в Telegram
│   └── logger.js         # Раздельные лог-файлы
├── records/              # Записи: YYYY/MM/DD/file.wav
│   └── 2026/
│       └── 06/
│           └── 16/
│               └── auto-xxx.wav
├── logs/
│   ├── cdr.log           # Все входящие звонки
│   ├── downloads.log     # Скачивание файлов
│   ├── bitrix.log        # CRM интеграция
│   ├── errors.log        # Все ошибки
│   └── stats.log         # Статистика
└── .env
```

---

## API эндпоинты

| Метод | Путь | Описание |
|---|---|---|
| POST | `/` или `/cdr` | CDR webhook от UCM |
| GET | `/` | Health check + текущая статистика |
| GET | `/stats` | JSON статистика за сегодня |
| GET | `/report` | Принудительно отправить отчёт в Telegram |
| GET | `/test-telegram` | Проверить связь с Telegram |
| GET | `/test-cdr?src=1001&dst=9991234567` | Симулировать звонок |

---

## Пример ежедневного отчёта в Telegram

```
📊 Итоги дня — 2026-06-16

━━━━━━━━━━━━━━━━━━━━
📞 Всего звонков:    47
✅ Отвечено:         38  (80.9%)
📵 Пропущено:        7
🔴 Занято:           2
❌ Ошибок:           0
━━━━━━━━━━━━━━━━━━━━
⏱ Общее время:      4ч 32м
⏱ Среднее время:    7м 9с
━━━━━━━━━━━━━━━━━━━━
🎙 Записей в CDR:   35
💾 Скачано:          35
━━━━━━━━━━━━━━━━━━━━
🔗 Привязано к CRM: 33
🔍 Не найдено в CRM: 2
⚠️ Ошибок CRM:      0
```

---

## Логи

Каждый лог ротируется при достижении 10 МБ, хранится 7 версий.

```bash
# Следить за CDR в реальном времени
tail -f logs/cdr.log

# Только ошибки
tail -f logs/errors.log

# Статистика
tail -f logs/stats.log
```

---

## Устранение проблем

**UCM не находит сервер** → проверь что сервер и UCM в одной подсети, firewall открыт на порт 3000.

**Записи не скачиваются** → проверь `UCM_HOST`, `UCM_USER`, `UCM_PASS`. Открой `http://UCM_IP/` в браузере, убедись что доступен.

**Bitrix24 не находит контакт** → убедись что номер в CRM в формате `+79991234567`. Проверь `logs/bitrix.log`.

**Telegram не отвечает** → запусти `/test-telegram` и проверь `logs/errors.log`.
