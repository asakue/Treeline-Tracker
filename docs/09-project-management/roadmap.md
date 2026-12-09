# Дорожная карта развития проекта (Roadmap)

**Статус документа:** `CURRENT`  
**Категория:** Управление проектом (`09-project-management`)  
**Версия:** `0.6.0`

---

## 1. Обзор фаз разработки

| Фаза | Наименование | Ключевой результат | Статус |
|---|---|---|---|
| **Фаза 0** | Базовая ГИС и ИИ-прототип | Карта Leaflet, маршруты, группы, SAR-поток Genkit/Gemini | `COMPLETED` |
| **Фаза 1** | Доменное ядро и криптография | E2EE (AES-256-GCM, Ed25519), Anti-Replay, `LocationFilter`, Geohash | `COMPLETED` |
| **Фаза 2** | Отказоустойчивый транспорт | `TransportManager`, `OfflineQueue` (IndexedDB), `ChaosSimulator`, OCC | `COMPLETED` |
| **Фаза 3** | Приватность, SOS и RBAC | Emergency Bypass, удержание кнопки SOS, RBAC + TOTP MFA, `AuditLogger` | `COMPLETED` |
| **Фаза 4** | Модульный фронтенд (FSD) и PWA | Миграция на FSD, `ViewRegistry` и изоляция сбоев (`ADR-011`), Service Worker | `COMPLETED` |
| **Фаза 5** | Self-Hosted Backend и PostGIS | Полный отказ от Firebase (`ADR-012`), Express REST API v1, 11 таблиц PostgreSQL 16 + PostGIS 3.4, Drizzle ORM, Docker Compose | `COMPLETED` |
| **Фаза 6** | WebSocket Realtime и `@treeline/lora-mesh` | WS-сервер с комнатами, MQTT Mosquitto, пакет `@treeline/lora-mesh` (WebSerial `0x94 0xC3` FSM, WebBLE, MQTT, Flooding Router) | `COMPLETED` |
| **Фаза 7** | Отказоустойчивость пользовательских сценариев | Комплексное тестирование сбоев (316 Vitest + 141 E2E = 457 тестов), устойчивость к обрывам и битым данным | `COMPLETED` |
| **Фаза 8** | Unslop, строгая валидация и адаптивный UI | Деслоп кодовой базы (`deslop-please` -> 0 ошибок), строгая валидация email/телефона в профиле, адаптивное боковое меню без скролла и наложений, актуализация всей документации и UML | `COMPLETED` |
| **Фаза 9** | Полевые испытания и HA-инфраструктура | Нагрузочные полевые тесты с физическими ESP32/nRF52 LoRa-трансиверами, офлайн-DEM высокого разрешения, PostgreSQL HA (Patroni/PITR) | `PLANNED` |

---

## 2. Детализация завершенных этапов (Фазы 5–8)

### Фаза 5: Self-Hosted PostgreSQL 16 + PostGIS 3.4 (`ADR-012`)
- Удалены зависимости Firebase / Cloud Firestore.
- Разработан `backend/schema.sql` и `backend/src/db/schema.ts` на **11 таблиц** с геометрическими типами PostGIS (`SRID 4326`), GiST-индексами и `RANGE`-партиционированием таблицы `telemetry`.
- Реализована серверная аутентификация на Argon2id и JWT (Access 15м + Refresh 7д с ротацией и отзывом семейства в `user_tokens`).

### Фаза 6: WebSocket Realtime и пакет `@treeline/lora-mesh`
- Внедрен сервер реального времени `backend/src/websocket/` с комнатами `team:*`, `emergency:broadcast`, `mesh:channel:*`, `mesh:nodes`, `user:*` и token-bucket ограничением частоты.
- Выделен изоморфный пакет `@treeline/lora-mesh` с бинарными кодеками, Protobuf Meshtastic/MeshCore, канальным шифрованием AES-CTR/PSK, flooding-маршрутизатором и драйверами WebSerial (`0x94 0xC3` FSM), WebBLE, MQTT и Mock.

### Фаза 7: Отказоустойчивость и сквозное тестирование
- Доведено покрытие автоматических тестов до **457 тестов (100% pass)**: 38 Vitest-сьютов (316 тестов: 16 frontend, 18 backend, 4 lora-mesh) + 141 сценарий Standalone E2E runner.
- Верифицированы сценарии деградации сети, отказа хранилищ, конфликтов OCC (`409 Conflict`), перегрузки API и аварийного SOS-байпаса.

### Фаза 8: Архитектурный Unslop, валидация профиля и полировка UI
- Проведен полный рефакторинг всех трех контуров (`backend/`, `packages/lora-mesh/`, `src/`) по принципам *A Philosophy of Software Design*: объединение роутов бэкенда за `mountApiRoutes`, углубление модулей и очистка лишних barrel-файлов в `src/`, достигнуто **0 диагностик `deslop-please`**.
- Добавлена строгая клиентская валидация email и телефонных номеров в модальном окне редактирования профиля (`src/views/profile-page.tsx`).
- Переработана адаптивность интерфейса: боковое навигационное меню работает без вертикальной прокрутки, устранены все наложения иконок и контролов.
- Полностью актуализирована инженерная документация, удалены неформальные стикеры/эмодзи, добавлены точные ER- и UML-диаграммы.
