# Бэклог проекта (Project Backlog)

**Статус документа:** `CURRENT`  
**Категория:** Управление проектом (`09-project-management`)  
**Версия:** `0.6.0`

---

## 1. Выполненные задачи (DONE)

| ID | Задача | Приоритет | Артефакт / Результат | Статус | Требование |
|---|---|---|---|---|---|
| **TASK-010** | Доменная фильтрация координат (Deadband 5м, Throttle 5с/30с) и Base32 Geohash | Critical | `src/core/location/location-filter.ts`, `geohash.ts` | `DONE` | FR-002, FR-005 |
| **TASK-015** | E2EE шифрование телеметрии и чата (AES-256-GCM AEAD + Ed25519) и Anti-Replay | Critical | `src/core/security/crypto-service.ts`, `replay-protection.ts` | `DONE` | FR-003, FR-004, FR-015 |
| **TASK-020** | Каскадный `TransportManager`, `OfflineQueue` (IndexedDB + localStorage) и `ChaosSimulator` | Critical | `src/core/transport/*` | `DONE` | FR-007, FR-008, FR-019 |
| **TASK-025** | Сигнал бедствия SOS, Emergency Bypass и жизненный цикл инцидентов | Critical | `src/features/emergency-services/*`, `backend/src/api/routes/emergency.routes.ts` | `DONE` | FR-009, FR-010 |
| **TASK-030** | Оптимистическая блокировка версий (OCC) для групп и маршрутов | High | `src/core/domain/occ.ts`, `backend/src/repositories/*` | `DONE` | FR-014 |
| **TASK-035** | Миграция фронтенда на FSD, `ViewRegistry` и `ViewErrorBoundary` | High | `src/views/navigation/view-registry.ts`, `src/shared/ui/feedback/view-error-boundary.tsx` | `DONE` | FR-021 |
| **TASK-040** | Оффлайн-кэширование тайлов карты через Service Worker | High | `public/sw.js` | `DONE` | FR-022 |
| **TASK-045** | Отказ от Firebase (`ADR-012`), развертывание Self-Hosted Express + Drizzle ORM + PostGIS (11 таблиц) | Critical | `backend/schema.sql`, `backend/src/db/schema.ts`, `docker-compose.yml` | `DONE` | FR-023 |
| **TASK-050** | Серверная аутентификация Argon2id, ротация Refresh JWT (`user_tokens`), RBAC и TOTP MFA | Critical | `backend/src/auth/*`, `src/features/auth/ui/*` | `DONE` | FR-001 |
| **TASK-055** | WebSocket-сервер реального времени с комнатами и token-bucket rate limiter | Critical | `backend/src/websocket/*` | `DONE` | FR-023 |
| **TASK-060** | Пакет `@treeline/lora-mesh`: кодеки, Protobuf, AES-CTR/PSK, Flooding Router, WebSerial `0x94 0xC3` FSM, BLE, MQTT | High | `packages/lora-mesh/src/*`, `infra/mosquitto/*` | `DONE` | FR-024 |
| **TASK-065** | Физика рельефа, автоклассификация маршрутов и экспорт GPX | High | `src/features/routing/*`, `src/core/utils/gpx-exporter.ts` | `DONE` | FR-011, FR-012 |
| **TASK-070** | ИИ-поиск вероятных зон пропавшего туриста (Google Genkit + Gemini 2.5 Flash) | High | `src/ai/*`, `src/app/api/search-areas/*`, `src/features/hiker-search/*` | `DONE` | FR-016 |
| **TASK-075** | Усиление отказоустойчивости при всех пользовательских сценариях и расширение тестов до 457 | Critical | `src/test/fault-tolerance-scenarios.test.tsx`, 38 Vitest suites + 141 E2E | `DONE` | NFR-012..017 |
| **TASK-080** | Полный архитектурный Unslop кодовой базы (`deslop-please` -> 0 ошибок во всех пакетах и `src/`) | High | `backend/src/api/routes/index.ts`, `src/test/deslop-architecture.test.ts` | `DONE` | FR-027, NFR-015 |
| **TASK-081** | Строгая клиентская валидация email и телефонных номеров в модальном окне профиля | High | `src/views/profile-page.tsx`, `src/views/__tests__/profile-page.test.tsx` | `DONE` | FR-025 |
| **TASK-082** | Адаптивная верстка без вертикальной прокрутки в боковом меню и без наложений иконок | High | `src/shared/ui/layout/*`, `src/features/expedition/ui/*` | `DONE` | FR-026, NFR-011 |
| **TASK-083** | Полная актуализация документации, удаление эмодзи, добавление UML и ER-диаграмм | Medium | `README.md`, `docs/**/*`, `CHANGELOG.md`, `public/update.md` | `DONE` | DoD |

---

## 2. Запланированные задачи (NEXT / BACKLOG)

| ID | Задача | Приоритет | Ожидаемый результат | Статус |
|---|---|---|---|---|
| **TASK-090** | Полевые испытания дальности и надежности с физическими ESP32/nRF52 LoRa-трансиверами | High | Протокол RF-испытаний, калибровка `hop_limit` и SNR/RSSI метрик | `PLANNED` |
| **TASK-091** | Подключение локальных высокодетальных DEM-тайлов (SRTM / Copernicus) для оффлайн-профилей высот | Medium | Автономный расчет рельефа и уклонов без обращения к внешним API | `PLANNED` |
| **TASK-092** | Настройка High Availability кластера PostgreSQL/PostGIS (резервирование, PITR, репликация) | Medium | Helm/Compose шаблоны HA-развертывания и скрипты автоматического бэкапа | `PLANNED` |
| **TASK-093** | Автоматизированная ротация групповых E2EE-ключей при исключении участника из группы | High | Интеграция протокола перевыпуска `shared_key_id` при `DELETE /teams/:id/members/:userId` | `PLANNED` |
