# ADR-015: Безопасные значения по умолчанию в инфраструктуре

**Статус:** Принято  
**Дата:** 2026-12  
**Контекст:** Аудит v0.6.0 (`docs/00-audit/audit-v0.6.0-findings.md`, дефект P0-4 и пункт 6 P2)  
**Затрагивает:** `docker-compose.yml`, `mosquitto/`, `backend/src/config/env.ts`, `backend/src/app.ts`, `backend/src/middleware/rate-limiter.ts`, `.env.example`

---

## 1. Проблемы

| # | Дефект | Последствие |
| --- | --- | --- |
| 1 | В `docker-compose.yml` были дефолтные `POSTGRES_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `CORS_ORIGIN: *` | `docker compose up` без `.env` поднимал стек с известными всему миру секретами |
| 2 | Порт PostgreSQL `5432` публиковался на хост | БД с дефолтным паролем доступна из локальной сети |
| 3 | `mosquitto.conf`: `allow_anonymous true` на 1883 и 9001, без ACL | любой участник сети читал и публиковал телеметрию и SOS |
| 4 | `backend/src/app.ts`: `origin: '*'` вместе с `credentials: true` | API отвечал CORS-заголовками любому origin |
| 5 | `backend/src/middleware/rate-limiter.ts`: `X-Emergency-Priority: SOS` **или** `body.isEmergency` на **любом** пути отключали лимиты | тривиальный обход rate limiting → DoS/амплификация любым клиентом |
| 6 | `backend/src/db/client.ts` и `backend/drizzle.config.ts` содержали `postgres://postgres:postgres@…` | «работает по умолчанию» с паролем-заглушкой |

## 2. Решение

Принцип: **конфигурация либо явная и безопасная, либо процесс не стартует**. Ни один секрет не имеет значения по умолчанию в исходниках.

### 2.1. Валидация окружения (`backend/src/config/env.ts`)

- `loadBackendEnv()` валидирует переменные Zod-схемой и собирает **все** проблемы в один `EnvValidationError`.
- В `production` обязательны: `DATABASE_URL`, `JWT_SECRET` (≥ 32 символов), `CORS_ORIGINS` (непустой allowlist, `*` запрещён).
- В `development` действуют удобные, но **безсекретные** умолчания: `postgres://localhost:5432/treeline_tracker` (без логина/пароля) и `http://localhost:3000` в allowlist.
- `backend/src/index.ts` вызывает валидацию до подключения к БД — сервис падает на старте с понятным сообщением, а не работает «наполовину».

### 2.2. CORS allowlist (`backend/src/app.ts`)

- `corsOrigins?: string[]` вместо строки `corsOrigin`; по умолчанию — `http://localhost:3000`, а **не** `*`.
- Запросы без `Origin` (server-to-server, curl) обслуживаются; незнакомый origin не получает CORS-заголовков.
- Заголовки `X-Emergency-Priority` и `X-RateLimit-Bypass` удалены из `allowedHeaders`; добавлены `exposedHeaders` для `X-RateLimit-*` и `Retry-After`.

### 2.3. Rate limiting без клиентского обхода

- Байпас по заголовку/телу удалён полностью.
- Путь `/emergency/sos` получает **отдельный высокочастотный тир** (600 запросов/мин на субъект) вместо бесконечного лимита: человеку этого достаточно с большим запасом, но амплификация остаётся ограниченной.
- Тир выбирается только по пути запроса; заголовки и тело на это не влияют.

### 2.4. Docker Compose и MQTT

- Секреты обязательны через синтаксис `${VAR:?сообщение}`: без `.env` запуск падает с подсказкой.
- PostgreSQL больше не публикуется на хост (`expose` вместо `ports`); доступ — `docker compose exec postgres psql`.
- MQTT: `mosquitto/` содержит `mosquitto.conf` (`allow_anonymous false`, `password_file`, `acl_file`, отдельные настройки листенеров) и `acl` (только пространство `treeline/#`). Файл паролей создаётся `scripts/mosquitto-setup.sh` и **не коммитится**; команда контейнера проверяет его наличие и падает с понятной ошибкой.
- WebSockets-порт MQTT публикуется только на loopback; наружу — через reverse proxy с TLS.
- `drizzle.config.ts` и `db/client.ts` не содержат паролей по умолчанию.

## 3. Что изменилось для оператора

1. `cp .env.example .env` и заполнить `POSTGRES_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `AUTH_JWT_SECRET`, `CORS_ORIGINS`, `MQTT_PASSWORD`.
2. `sh scripts/mosquitto-setup.sh` — создаёт `mosquitto/passwd`.
3. `docker compose up -d --build`.

Миграция с прежней версии: если раньше использовались дефолтные секреты, их надо заменить (сессии станут недействительными — это ожидаемо), а порт 5432 убрать из внешних правил файрвола.

## 4. Проверки

- `backend/tests/unit/env-config.test.ts` (11 тестов): отсутствие `DATABASE_URL`/секретов, короткие секреты, `*` в CORS, разбор списка origin'ов, dev-умолчания без креденшелов.
- `backend/tests/integration/cors.test.ts` (5 тестов): разрешённый origin получает заголовки, чужой — нет; `x-emergency-priority`/`x-ratelimit-bypass` не рекламируются; запрос без `Origin` обслуживается.
- `backend/tests/unit/rate-limiter.test.ts` (7 тестов): тир SOS ограничен 1000/мин в фикстуре и после него отдаёт `429`; заголовки и тело **не** отключают лимиты; чужой `/emergency/*` путь остаётся в обычном тире.
- Полный прогон: `typecheck`, `lint`, `deslop`, `next build`, все Vitest- и E2E-тесты.

## 5. Остаётся в этой области

- TLS для MQTT (8883) и HSTS-терминация на reverse proxy — вне рамок compose-файла.
- CSP `script-src 'unsafe-inline'` в `next.config.ts`: требует nonce-подхода через middleware (отдельный шаг).
- Rate limit хранится в памяти процесса: для нескольких реплик нужен Redis/БД-бэкенд счётчиков.
