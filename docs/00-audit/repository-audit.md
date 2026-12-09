# Комплексный аудит репозитория и технологического стека

**Статус документа:** `CURRENT`  
**Категория:** Аудит (`00-audit`)  
**Версия кодовой базы:** `0.6.0` (Self-Hosted PostgreSQL 16 / PostGIS 3.4, Express REST/WS, `@treeline/lora-mesh`, Unslop Deep Modules)  
**Дата актуализации:** Декабрь 2026 г.

---

## 1. Резюме аудита

Репозиторий **Treeline Tracker** представляет собой монорепозиторий npm workspaces, объединяющий:
1. Корневое веб-приложение **Next.js 15.5.28 / React 18.3.1** (`src/`) с архитектурой Feature-Sliced Design (FSD);
2. Независимый бэкенд **`@treeline/backend`** (`backend/`) на Express 4.21, `ws` 8.18 и Drizzle ORM 0.38 для **PostgreSQL 16 + PostGIS 3.4**;
3. Изоморфную библиотеку радиосвязи **`@treeline/lora-mesh`** (`packages/lora-mesh/`) с поддержкой протоколов Meshtastic / MeshCore (WebSerial, Web Bluetooth, MQTT, Mock).

Облачные зависимости Firebase / Cloud Firestore полностью удалены (`ADR-012`). Кодовая база прошла архитектурный рефакторинг (Unslop) в соответствии с принципами *A Philosophy of Software Design* и соответствует нулевому уровню диагностик `deslop-please` (`0 issues`).

---

## 2. Инвентаризация технологического стека

| Контур | Компоненты и версии |
|---|---|
| **Frontend** | Next.js `15.5.28`, React `18.3.1`, TypeScript `5.x` (`strict: true`), Tailwind CSS `3.4.1`, Radix UI, Leaflet `1.9.4`, Lucide Icons, Zod `3.24.2` |
| **Backend** | Express `4.21.x`, `ws` `8.18.x`, Drizzle ORM `0.38.x`, `pg`, `argon2` `0.41.x`, `jsonwebtoken` `9.0.x`, `helmet` `8.0.x` |
| **База данных** | PostgreSQL 16 + PostGIS 3.4 (`11 таблиц`, `SRID 4326`, GiST-индексы, `RANGE`-партиционирование `telemetry`) |
| **Радио и IoT** | `@treeline/lora-mesh`, Eclipse Mosquitto 2.0 (MQTT), WebSerial API (`0x94 0xC3` FSM), Web Bluetooth API |
| **ИИ (SAR)** | Google Genkit `1.14.x`, `@genkit-ai/googleai`, Gemini 2.5 Flash |
| **QA и статанализ** | Vitest `4.1.9`, React Testing Library `16.3.x`, JSDOM, ESLint `9.20.0`, `deslop-please 0.2.0`, Standalone E2E Runner |

---

## 3. Оценка состояния подсистем

| Подсистема | Статус | Реализация и верификация |
|---|---|---|
| **Самостоятельный бэкенд и PostGIS** | `IMPLEMENTED` | 11 таблиц в `backend/schema.sql` и `backend/src/db/schema.ts`, единая регистрация маршрутов `mountApiRoutes`, Drizzle + In-Memory репозитории |
| **WebSocket-ретрансляция и комнаты** | `IMPLEMENTED` | `backend/src/websocket/` (комнаты `team:*`, `emergency:broadcast`, `mesh:*`, `user:*`, rate limiter, 4 сьюта тестов) |
| **Аутентификация, JWT-ротация и RBAC** | `IMPLEMENTED` | Argon2id, Access 15m + Refresh 7d с отзывом семейства (`user_tokens`), роли `hiker < guide < rescuer < admin`, TOTP MFA |
| **Сквозное шифрование E2EE и Anti-Replay** | `IMPLEMENTED` | `src/core/security/` (AES-256-GCM, Ed25519, 10-минутное окно, монотонный `sequenceNumber`) |
| **Отказоустойчивый транспорт и LoRa Mesh** | `IMPLEMENTED` | `TransportManager`, `OfflineQueue` (IndexedDB + localStorage fallback), `ChaosSimulator`, `@treeline/lora-mesh` |
| **Геозоны и фильтрация координат** | `IMPLEMENTED` | Haversine + PostGIS `ST_DWithin`/`ST_Contains`, Deadband 5м, адаптивный Throttle 5с/30с, Emergency Bypass при SOS |
| **Модульный UI, валидация и адаптивность** | `IMPLEMENTED` | `src/views/navigation/view-registry.ts`, `ViewErrorBoundary`, адаптивное меню без скролла и наложений, строгая валидация email/телефона в `profile-page.tsx` |
| **ИИ-поиск зон пропавшего (SAR)** | `IMPLEMENTED` | `src/ai/` + `/api/search-areas` (Google Genkit + Gemini 2.5 Flash) |
| **Архитектурный контроль (`deslop-please`)** | `VERIFIED` | `npm run deslop` и `src/test/deslop-architecture.test.ts`: **0 ошибок** (workspace + isolated `src/`) |
| **Автоматизированное тестирование** | `VERIFIED` | **457 тестов (100% pass)**: 38 Vitest-сьютов (316 тестов) + 141 E2E тест |

---

## 4. Устраненные архитектурные риски

1. **Удаление Cloud Lock-In:** полностью исключена зависимость от Firebase Auth / Cloud Firestore; все данные перенесены в стандартный PostgreSQL 16 + PostGIS 3.4 с воспроизводимым DDL (`backend/schema.sql`).
2. **Устранение поверхностных модулей и циклических зависимостей (Unslop):**
   - Роутеры бэкенда инкапсулированы за единой точкой `mountApiRoutes` (`backend/src/api/routes/index.ts`);
   - Убраны избыточные barrel-файлы в `src/`, сохранен чистый публичный API `@treeline/lora-mesh`;
   - Крупные UI-компоненты декомпозированы на изолированные модули в `src/features/*` и `src/shared/ui/*`.
3. **Защита от сбоев в пользовательских сценариях:** покрыты сценарии потери сети, повреждения JSON/localStorage, таймаутов API, конфликтов версий OCC (`409 Conflict`), невалидного ввода профиля и ошибок рендеринга отдельных экранов.

---

## 5. Известные ограничения (Production Gap)

- Интеграция с официальными диспетчерскими службами 112 / МЧС эмулируется (требуются юридические соглашения и сертифицированные каналы связи).
- Работа с физическим LoRa-трансивером через WebSerial / Web Bluetooth требует браузера на базе Chromium и локального подключения устройства по USB/BLE.
- Расчет зон поиска ИИ носит рекомендательный характер (Decision Support) и не заменяет профессиональные методики SAR.
