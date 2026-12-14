# Аудит проекта Treeline Tracker v0.6.0

Дата: проверка выполнена на текущем состоянии репозитория (45 137 строк TS/TSX в `src/`, `backend/src`, `packages/lora-mesh/src`).

## Фактическое состояние гейтов (проверено запуском)

| Проверка | Команда | Результат |
|---|---|---|
| Типы | `npx tsc --noEmit` | OK |
| Линт | `next lint` | OK (0 warnings) |
| Архитектура | `npm run deslop` | OK (0 диагностик) |
| Тесты | `npx vitest run` | **315 passed, 1 failed** (`src/test/rest-repositories.test.ts` → отсутствует `.env.example`) |
| Сборка | `next build` | OK (First Load JS главной: 296 kB / 449 kB) |
| E2E | `tsx tests/e2e/runner.ts --tier=1` | OK (60/60), но **не запускается в CI** |

README заявляет «457 тестов, 100% passed» — реально 316 тестов, один падает.

---

## Статус исправлений

| Дефект | Статус | Где |
|---|---|---|
| P0-1 Подделка личности (base64-«токен», заголовки `x-user-*`, роль из e-mail) | **Исправлено** | `ADR-013`, `src/core/security/auth/`, `src/infrastructure/auth/`, `src/app/api/auth/` |
| P0-3 Подмена отправителя SOS + обход подписи `securePacket` | **Исправлено** | `src/app/api/emergency/route.ts` |
| P0-2 In-memory «БД» Next-роутов | **Исправлено** | `ADR-014`, `src/core/data/`, `src/infrastructure/persistence/` |
| P0-4 Дефолтные секреты, открытый MQTT, `CORS *`, обход rate limit | **Исправлено** | `ADR-015`, `backend/src/config/env.ts`, `backend/src/app.ts`, `backend/src/middleware/rate-limiter.ts`, `mosquitto/`, `docker-compose.yml` |
| P1-5 Демо-симуляция как «живая» телеметрия | **Исправлено** | `ADR-016`, `src/core/demo/`, `src/features/demo-mode/`, `src/core/data/` |
| P1-6 «Тестовые» данные ЛР № 1 записывались в общее хранилище | **Исправлено** | `ADR-018`, `src/core/demo/demo-dataset.ts` |
| P1-2а Меш не работал: `@treeline/lora-mesh` не импортировался, `MockMeshCoreTransport` всегда возвращал успех | **Исправлено** | `ADR-019`, `packages/lora-mesh/src/transports/mqtt-websocket-client.ts`, `src/infrastructure/mesh/` |
| P1-2б Genkit-роут имитировал ответ и звал несуществующую модель `gemini-4-hydrogen` | **Сделано намеренно (имитация), теперь помечена** | `ADR-019`, `meta.mode = simulated` |
| P1-1 Два бэкенда без явной границы | **Исправлено** | `ADR-020`, `src/test/backend-boundary.test.ts` |
| P1-3 `core/repositories/index.ts` реэкспортировал `@/infrastructure` | **Исправлено** | глубокий фасад: только контракты + гейт `deslop` |
| P2 CI: нет deslop, TruffleHog с `continue-on-error`, E2E не запускались | **Исправлено** | `.github/workflows/ci.yml` |
| P2 Аудит-лог в localStorage без границ и без редакции секретов | **Исправлено** | `src/core/transport/audit-logger.ts` (+6 тестов) |
| P2 Нет наблюдаемости | **Исправлено** | `GET /api/health` (+3 теста) |
| P2 Дублирующиеся тесты профиля | **Исправлено** | удалён `src/test/profile-page.test.tsx` |
| P2 Монолиты (аналитика 1 560 строк) | **Частично** | хелперы вынесены в `src/features/analytics/lib/report-metrics.ts` (+9 тестов); остальные компоненты — в бэклоге |
| P2 `as any` (70) | **Улучшено** | 13 → 6 (остались Leaflet-глобалы и тестовые заглушки) |
| Учётные данные меша в публичном бандле | **Исправлено** | `GET /api/mesh/ticket` + `src/infrastructure/mesh/broker-ticket.ts` (+4 теста) |
| P2 RBAC: клиентское переключение ролей, экраны без проверки роли | **Исправлено** | `ADR-021`, `docs/02-requirements/rbac-matrix.md` |
| Бэклог P2 (осталось) | Открыто | дробление `map-route-drawer` / `profile-page` / `battery-device-health`; 7 `as any` вокруг Leaflet-глобалов; ветка `SAR_AI_MODE=live` без автотестов (нужен внешний ключ) |

---

## P0. Критические дефекты (безопасность и целостность данных)

### P0-1. Аутентификации фактически нет — три независимых обхода

**1) Подделка Bearer-токена.** `src/core/security/api-security.ts:283-310`: токен просто декодируется из base64 и парсится как JSON, подпись не проверяется. Любой может отправить
`Authorization: Bearer <base64({"uid":"x","role":"admin"})>` и получить роль `admin`.
Проверено: запрос на `POST /api/routes` с таким токеном прошёл RBAC-проверку `requiredRole: ['guide','rescuer','admin']`.

**2) Доверие заголовкам `x-user-id` / `x-user-role`** (`api-security.ts:313-320`). Даже без токена роль берётся из заголовка (ограничение только на `admin`).
Проверено:
```
curl -X POST /api/groups -H 'x-user-role: guide' -H 'x-user-id: attacker' -d '{...}'
→ 201 {"name":"PWNED","adminId":"attacker"}
```
Кроме того, чтение чужих SOS и всей телеметрии выполняется анонимно с тем же заголовком `x-user-role: rescuer`.

**3) Вход в UI принимает любой пароль.** `src/features/auth/ui/sign-in-form.tsx:38-70`:
- POST на `/api/v1/auth/login`, которого в Next-приложении **нет** (проверено: `404`);
- значит всегда срабатывает fallback `Rbac.signIn(email, ..., role)`, где роль выводится из подстроки email (`admin` / `rescuer` / `guide`);
- пароль не проверяется вообще, сессия кладётся в `localStorage` (`treeline_auth_session`), а JWT — в `treeline_access_token`.

**Как исправлять**
1. Единый серверный вход: Route Handler `POST /api/auth/login`, проверка `argon2id` (логика уже есть в `backend/src/auth/password.ts`), выдача JWT (15 мин) + refresh в **httpOnly/Secure/SameSite=Strict cookie**.
2. Проверка подписи через `jose`/`jsonwebtoken` на сервере, роль — только из верифицированных claims.
3. Удалить fallback по `x-user-id`/`x-user-role` и эвристику роли по email; роль выбирает только сервер.
4. Добавить `src/middleware.ts` для защиты `/api/*` и валидации cookie до входа в обработчик.
5. Токены убрать из `localStorage` (XSS = захват сессии).

### P0-2. «База данных» серверных API живёт в памяти процесса

`src/lib/server-db.ts` — объект в `globalThis.__treeline_db__`, при этом шапка файла обещает «persistent / file-synced».
Проверено: созданная группа `/api/groups` исчезает после перезапуска процесса (`data: []`).
Дополнительно: массивы молча обрезаются до 500 записей, при нескольких инстансах (Docker/Serverless/Railway) данные расходятся, SSR-ответы нестабильны.

**Как исправлять**: либо подключить существующий слой Postgres+Drizzle (`backend/`) и перестать дублировать хранилище, либо (минимум) заменить `server-db.ts` на реальный репозиторий с Postgres/PostGIS. Обрезку заменить пагинацией.

### P0-3. Подмена отправителя SOS и обход подписи

`src/app/api/emergency/route.ts`:
- `POST` допускает анонимов (`authenticateRequest(req)` без `allowAnonymous: false`), а `senderId` берётся из тела запроса → можно поднять тревогу от имени любого туриста. Проверено.
- `securePacket: z.any()`: если `SecurePacketSchema.safeParse` не прошёл, код просто продолжает выполнение **без проверки Ed25519-подписи** (`if (parsedSp.success) {...}`) — то есть «безопасный пакет» обходится отправкой мусора.
- `resolve` разрешён анониму при совпадении `senderId`.

**Как исправлять**: `senderId` брать только из сессии; требовать `allowAnonymous: false` на POST; при наличии `securePacket` — жёсткий отказ (400/401), если пакет невалиден; resolve — только rescuer/admin или владелец с верифицированной сессией.

### P0-4. Небезопасные значения по умолчанию в инфраструктуре

- `docker-compose.yml`: Postgres-порт `5432` опубликован наружу с паролем по умолчанию `treeline_secure_pass_2026`, `JWT_SECRET`/`JWT_REFRESH_SECRET` имеют дефолтные значения, `CORS_ORIGIN: *` при `credentials: true`.
- `mosquitto.conf`: `allow_anonymous true` на обоих листенерах (1883 и 9001), без TLS и ACL → любой в сети может читать и публиковать телеметрию/SOS.
- `backend/src/app.ts:26`: `origin: '*'` + `credentials: true`.
- `next.config.ts`: CSP с `script-src 'unsafe-inline'` в production (и `unsafe-eval` в dev), без nonce.

**Как исправлять**: секреты только из окружения с fail-fast (`throw` при отсутствии), не публиковать 5432, MQTT с `password_file`+ACL+TLS(8883), CORS-allowlist, CSP с nonce и без `unsafe-inline`.

---

## P1. Архитектурные проблемы

### P1-1. Два параллельных бэкенда с несовместимыми контрактами
Есть полноценный Express-бэкенд (`backend/`: Postgres+PostGIS, Argon2id, ротация refresh-токенов, WS-комнаты — ~30 файлов, 11 таблиц) и Next-роуты (`src/app/api/*`) с фейковой авторизацией и памятью вместо БД. По умолчанию (`NEXT_PUBLIC_API_URL` не задан) приложение ходит **в Next-роуты**, т.е. вся серьёзная серверная работа не используется.
`src/infrastructure/repositories/rest/base-rest-repository.ts:38-56` «на лету» переписывает `/api/groups → /teams`, `/api/routes → /tracks`, `/api/emergency → /emergency/sos` — два разных контракта, поддерживаемых вручную.

**Как исправлять**: выбрать один источник истины (рекомендация: Express+Postgres как API, Next — только BFF/AI-прокси и UI). Удалить второй слой целиком, чтобы не было двух несовместимых схем.

### P1-2. Заявленная функциональность не подключена (мёртвый код)
- `@treeline/lora-mesh` (WebSerial/WebBLE/MQTT/protobuf — реальный радио-стек) **не импортируется ни в одном файле `src/`**. В `TransportManager` жёстко стоит `new MockMeshCoreTransport()` (`src/core/transport/transport-manager.ts:22`).
- В `src/` нет ни одного `new WebSocket(...)`, хотя README обещает realtime через WS-комнаты `emergency:broadcast`.
- `src/app/api/genkit/[...flow]/route.ts` игнорирует параметр `flow` и просто проксирует в `/api/search-areas`.
- `src/ai/flows/*` содержит только Zod-схемы; `src/ai/dev.ts` использует несуществующий id модели `googleai/gemini-4-hydrogen` → `npm run genkit:dev` нерабочий.

**Как исправлять**: подключить реальный mesh-транспорт с переключателем `Mock | WebSerial | MQTT` (интерфейс `ITransport` уже есть), либо честно удалить мёртвый путь и переписать README.

### P1-3. Нарушение объявленной слоистости: core → infrastructure
`src/core/repositories/index.ts:7`: `export * from '@/infrastructure/repositories'`.
По AGENTS.md `core` ниже `infrastructure`; deslop этого не видит из-за re-export. Инверсия зависимости блокирует замену хранилища и создаёт цикл по смыслу.
**Как исправлять**: перенести композицию (фабрику репозиториев) в `src/infrastructure`, а в `core` оставить только интерфейсы.

### P1-4. Координаты хранятся как форматированные строки
`src/core/domain/types.ts:42`: `coords: string; // "43.3550° с.ш., 42.4392° в.д."`, далее парсинг регулярками (`/° с\.ш\.,?|° в\.д\./`) в симуляции и во вью. Это ломается при любом изменении формата/локали, не даёт контролировать точность, мешает использовать PostGIS и геофильтры.
**Как исправлять**: `latitude: number; longitude: number` в модели, строку формировать только на уровне представления.

### P1-5. Демо-симуляция всегда включена в продакшене
`useHikerDataSimulation` монтируется в `AppProvider` (`src/entities/app/context/app-provider.tsx:133`) и подмешивается в группы (`updateGroupsWithSimulatedData`): случайное движение и «садящаяся» батарея отображаются как реальная телеметрия участников.
Для SAR-инструмента это опасно: оператор может принять синтетические координаты за настоящие.
**Как исправлять**: включать только по явному флагу demo-режима с постоянной плашкой в UI; в проде источник данных — только репозиторий/WS.

---

## P2. Качество кода, процессы, эксплуатация

1. **Монолитные файлы**: `analytics-view.tsx` 1560, `map-route-drawer.tsx` 1334, `profile-page.tsx` 1319, `battery-device-health.tsx` 1042, `sidebar.tsx` 770. Декомпозиция по доменным границам (см. правило `long-file` в AGENTS.md).
2. **70 `as any`** и 2 `@ts-ignore` — в первую очередь на границах API (`createGroup(payload as any)`, `updateGroup(id, data as any)`).
3. **Дубликаты тестов**: `src/test/profile-page.test.tsx` (158 строк) и `src/views/__tests__/profile-page.test.tsx` (570) проверяют одно и то же; часть тестов расположена в трёх разных местах (`src/test`, `src/**/__tests__`, `tests/`).
4. **CI сломан/неполон** (`.github/workflows/ci.yml`):
   - `npm test` включает `src/test/deslop-architecture.test.ts`, который требует внешний бинарник `deslop-please`; в CI он не устанавливается → job упадёт на чистом раннере;
   - шаг TruffleHog с `continue-on-error: true` никогда не валит сборку;
   - E2E (`npm run test:e2e`, 4 тира) не запускается;
   - нет сборки Docker-образов и `npm audit`.
5. **Отсутствует `.env.example`** (при этом он исключён из `.gitignore`) → падает тест и ломается onboarding. Заодно нужен `.env.example` для `backend/`.
6. ~~**Обход rate limiting** заголовком `X-Emergency-Priority`~~ — **исправлено в v0.6.3** (`ADR-015`): тир выбирается только по пути. Остаётся: счётчики в памяти процесса (`api-security.ts`, `backend/src/middleware/rate-limiter.ts`) — не работают при нескольких репликах.
7. **Аудит-лог хранится на клиенте** (`localStorage`, `src/core/transport/audit-logger.ts`) — подделывается пользователем; для доказательных SAR-событий нужен серверный append-only лог.
8. **Нет наблюдаемости**: ни структурных логов, ни метрик, ни трейсинга; 14 `console.log/debug`; нет SLO/health-проверок кроме `{status:'ok'}`.
9. **Нет пагинации** на списках (groups/routes/emergency) + молчаливое усечение истории до 500 записей.
10. **Зависимости/тулинг**: `next lint` deprecated (Next уже требует ESLint CLI), `@types/testing-library__dom` (заглушка), recharts 2 EOL, в `package.json` набор `overrides` как заплатка вместо обновления.
11. **Мусор в репозитории**: `.aistudio/artifacts/...`, `public/update.md` (changelog среди статики), 3079 строк документации `docs/` при расхождении с реализацией (ADR-012/README описывают то, что не подключено).
12. **Документация врёт о метриках**: бейдж «457 tests, 100% passed», «Deslop 0 issues» — фактически 316 тестов и 1 падение.

---

## Рекомендованный порядок работ

1. **Неделя 1 (P0)**: реальная серверная аутентификация (cookie+JWT+Argon2id), удаление header/base64-fallback и эвристики роли по email; закрыть SOS-spoofing; секреты только из env, MQTT auth/TLS, убрать публикацию 5432, CORS-allowlist.
2. **Неделя 2**: убрать `server-db.ts` → Postgres/Drizzle; выбрать один бэкенд (удалить дублирующий слой); добавить `.env.example` и починить CI (установка deslop, E2E, Docker build, `npm audit`).
3. **Неделя 3**: числовые координаты в модели; симуляция только в demo-режиме; подключить реальный mesh-транспорт или удалить мёртвый код; серверный аудит-лог.
4. **Неделя 4**: декомпозиция 4 файлов-монолитов, вычистить `as any`, дедуплицировать тесты, обновить README/ADR до фактического состояния.
