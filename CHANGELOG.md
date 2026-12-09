# Журнал изменений (Changelog)

Все значимые изменения проекта **Treeline Tracker** фиксируются в данном документе. Формат основан на принципах [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/) и семантическом версионировании.

---

## [0.6.0] — 2026-12

### Архитектура и качество кода (Unslop)
- Выполнен полный архитектурный рефакторинг всех контуров монорепозитория (`backend/`, `packages/lora-mesh/`, `src/`) по принципам *A Philosophy of Software Design*.
- Объединена регистрация маршрутов бэкенда за единым узким интерфейсом `mountApiRoutes` (`backend/src/api/routes/index.ts`), устранены поверхностные модули (`shallow-module`), утечки полей (`field-leak`), циклические зависимости (`module-cycle`) и лишние barrel-файлы в `src/`.
- Подключен официальный бинарник `deslop-please` (`npm run deslop`) и автоматический архитектурный тест `src/test/deslop-architecture.test.ts` — достигнуто **0 диагностик** во всех пакетах и `src/`.

### Отказоустойчивость, валидация и интерфейс
- Усилена отказоустойчивость клиентских сценариев при обрывах сети, ошибках API, поврежденных локальных данных и сбоях рендеринга отдельных экранов (`src/test/fault-tolerance-scenarios.test.tsx`).
- Добавлена строгая клиентская валидация email и международных номеров телефонов в модальном окне редактирования профиля (`src/views/profile-page.tsx`).
- Улучшена адаптивность интерфейса: боковое навигационное меню переработано без вертикальной прокрутки, устранены наложения иконок и перекрытия контролов карты.
- Количество автоматизированных тестов доведено до **457 тестов** (38 Vitest-сьютов / 316 тестов + 141 E2E тест, 100% pass).

### Документация
- Проведена полная ревизия всей документации (`README.md`, `docs/**/*`, `CHANGELOG.md`, `public/update.md`): удалены неформальные эмодзи/стикеры, актуализированы пути и версии.
- Добавлены и верифицированы UML-диаграммы (C4 Container/Context, Class, Component, Sequence, State Machine, Deployment, Use-Case) и полная ER-диаграмма реальной схемы **PostgreSQL 16 + PostGIS 3.4 (11 таблиц)**.

---

## [0.5.0] — 2026-10

### Self-Hosted Backend, PostGIS и LoRa Mesh (`ADR-012`)
- Полностью удалена зависимость от Firebase / Cloud Firestore.
- Реализован независимый сервер `@treeline/backend` на Express 4.21, Drizzle ORM 0.38 и **PostgreSQL 16 + PostGIS 3.4** (`backend/schema.sql`: 11 таблиц, GiST-индексы, RANGE-партиционирование `telemetry`).
- Добавлен WebSocket-сервер (`backend/src/websocket/`) с комнатами `team:*`, `emergency:broadcast`, `mesh:channel:*`, `mesh:nodes`, `user:*` и token-bucket ограничением частоты.
- Внедрена серверная аутентификация: Argon2id, Access JWT (15 мин) + Refresh Token (7 дней) с ротацией и отзывом семейства (`user_tokens`), RBAC (`hiker`, `guide`, `rescuer`, `admin`).
- Выделен пакет `@treeline/lora-mesh` (кодеки, Protobuf Meshtastic/MeshCore, AES-CTR/PSK, flooding-роутер, драйверы WebSerial `0x94 0xC3` FSM, WebBLE, MQTT Mosquitto, Mock).
- Добавлена оркестрация 4 сервисов в `docker-compose.yml` и руководство по деплою на Railway (`docs/railway-deployment.md`).

---

## [0.4.0] — 2026-08

### Безопасность, FSD и офлайн-возможности
- Миграция фронтенда на Feature-Sliced Design, внедрение `ViewRegistry` (`React.lazy`) и `ViewErrorBoundary` (`ADR-011`).
- Реализованы сквозное шифрование E2EE (AES-256-GCM AEAD, Ed25519), защита от атак повтора (`ReplayProtection`) и Emergency Bypass при SOS.
- Внедрены `TransportManager`, `OfflineQueue` на IndexedDB с `localStorage` fallback, `ChaosSimulator`, OCC-версионирование и Service Worker кэширование тайлов (`public/sw.js`).
- Добавлен ИИ-модуль определения вероятных зон поиска пропавшего (SAR) на базе Google Genkit и Gemini 2.5 Flash.
