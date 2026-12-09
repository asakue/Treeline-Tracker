# Функциональные требования (Functional Requirements)

**Статус документа:** `CURRENT`  
**Категория:** Требования (`02-requirements`)  
**Версия:** `0.6.0`

---

## 1. Реестр функциональных требований

| ID | Название | Описание требования | Приоритет | Статус | Реализация |
|---|---|---|---|---|---|
| **FR-001** | Аутентификация, JWT-ротация и RBAC | Регистрация и вход (Argon2id), выпуск пары Access (15м) / Refresh (7д) с ротацией и отзывом семейства (`user_tokens`), ролевая модель (`hiker`, `guide`, `rescuer`, `admin`) и опциональная TOTP MFA. | Critical | `IMPLEMENTED` | `backend/src/auth/*`, `src/features/auth/ui/*`, `src/core/domain/rbac.ts` |
| **FR-002** | Фильтрация геопозиции | Отсечение дрожания GNSS (Deadband 5м), ограничение частоты отправки (Throttle 5с, адаптация до 30с при заряде <= 15%). | Critical | `IMPLEMENTED` | `src/core/location/location-filter.ts` |
| **FR-003** | Сквозное шифрование телеметрии (E2EE) | Шифрование пакетов локации алгоритмом AES-256-GCM AEAD и цифровая подпись Ed25519 на клиенте до передачи по сети. | Critical | `IMPLEMENTED` | `src/core/security/crypto-service.ts` |
| **FR-004** | Защита от атак повтора (Anti-Replay) | Проверка `packetId`, монотонного `sequenceNumber` и 10-минутного окна актуальности при приеме входящих пакетов. | Critical | `IMPLEMENTED` | `src/core/security/replay-protection.ts` |
| **FR-005** | Приватность геоданных | Поддержка режимов `NORMAL`, `REDUCED` (огрубление через Base32 Geohash) и `STEALTH`. | High | `IMPLEMENTED` | `src/core/location/geohash.ts`, `src/views/profile-page.tsx` |
| **FR-006** | Геозоны безопасности и контроль трека | Настройка радиуса безопасности (`safeRadiusMeters`) и полигональных геозон; вычисление статусов `INSIDE`, `WARNING`, `BREACH` (Haversine / PostGIS `ST_DWithin`, `ST_Contains`). | Critical | `IMPLEMENTED` | `src/core/location/*`, `backend/src/api/routes/geofences.routes.ts` |
| **FR-007** | Каскадный транспорт (Failover) | Автоматическое переключение каналов `Internet -> LoRa Mesh -> OfflineQueue` за < 500 мс без потери пользовательского состояния. | Critical | `IMPLEMENTED` | `src/core/transport/transport-manager.ts` |
| **FR-008** | Очередь Store-and-Forward | Персистентная очередь `OfflineQueue` на IndexedDB (`treeline_tracker_db`) с fallback на `localStorage` и приоритетной выгрузкой пакетов SOS. | Critical | `IMPLEMENTED` | `src/core/transport/offline-queue.ts` |
| **FR-009** | Сигнал бедствия SOS | Активация SOS удержанием кнопки, безусловный обход фильтров и `STEALTH` (`Emergency Bypass`), приоритетная доставка и WS-вещание в `emergency:broadcast`. | Critical | `IMPLEMENTED` | `src/features/emergency-services/ui/*`, `backend/src/api/routes/emergency.routes.ts` |
| **FR-010** | Жизненный цикл инцидентов SOS | Регистрация (`ACTIVE`), подтверждение спасателем (`ACKNOWLEDGED`) и закрытие с отчетом (`RESOLVED` / `CANCELLED`). | Critical | `IMPLEMENTED` | `backend/src/api/routes/emergency.routes.ts`, `backend/src/db/schema.ts` |
| **FR-011** | Конструктор маршрутов и физика рельефа | Рисование треков на карте Leaflet, расчет дистанции, набора/сброса высоты, уклонов и автоклассификация сложности маршрута. | High | `IMPLEMENTED` | `src/features/route-drawing/*`, `src/features/routing/*`, `src/app/api/routes/classify/*` |
| **FR-012** | Экспорт маршрутов в GPX | Генерация валидного GPX 1.1 файла с треком и путевыми точками. | Medium | `IMPLEMENTED` | `src/core/utils/gpx-exporter.ts` |
| **FR-013** | Управление группами и составом | CRUD экспедиционных групп, назначение ролей внутри отряда (`LEADER`, `GUIDE`, `MEDIC`, `MEMBER`, `RESCUER`), хранение в `teams` / `team_members`. | High | `IMPLEMENTED` | `src/features/group-management/*`, `backend/src/api/routes/teams.routes.ts` |
| **FR-014** | Оптимистическая блокировка версий (OCC) | Контроль конкурентных обновлений сущностей `teams` и `tracks` через поле `version` с возвратом `409 Conflict` при рассинхронизации. | High | `IMPLEMENTED` | `src/core/domain/occ.ts`, `backend/src/repositories/*` |
| **FR-015** | Защищенный групповой чат (E2EE) | Обмен сообщениями внутри группы с шифрованием симметричным групповым ключом AES-256-GCM и индикацией отпечатка ключа. | High | `IMPLEMENTED` | `src/features/group-management/ui/*`, `src/core/security/*` |
| **FR-016** | ИИ-анализ зон поиска (SAR) | Генерация вероятных секторов поиска пропавшего туриста через Google Genkit и Gemini 2.5 Flash с отображением полигонов на карте. | High | `IMPLEMENTED` | `src/ai/*`, `src/app/api/search-areas/*`, `src/features/hiker-search/*` |
| **FR-017** | Управление профилем и криптоключами | Редактирование профиля, расчет полноты заполнения, отображение и ротация ключей Ed25519, переключение приватности. | High | `IMPLEMENTED` | `src/views/profile-page.tsx`, `src/core/security/identity-manager.ts` |
| **FR-018** | Панель состояния экспедиции и журнал аудита | Отображение активного канала связи, заряда, размера очереди и локального журнала событий `AuditLogger`. | Medium | `IMPLEMENTED` | `src/features/expedition/ui/expedition-status-bar.tsx`, `audit-log-dialog.tsx` |
| **FR-019** | Хаос-симулятор полевых условий | Интерактивная симуляция обрыва интернета, потерь пакетов LoRa, задержек и разряда аккумулятора. | Medium | `IMPLEMENTED` | `src/core/transport/chaos-simulator.ts`, `src/features/expedition/ui/chaos-dialog.tsx` |
| **FR-020** | Сетевая защита API и OWASP-заголовки | Скользящий Rate Limiter (60 req/min), строгая Zod-валидация DTO (422) и заголовки CSP, HSTS, X-Frame-Options, nosniff. | Critical | `IMPLEMENTED` | `backend/src/middleware/*`, `src/shared/lib/api-security.ts`, `next.config.ts` |
| **FR-021** | Реестр представлений и изоляция сбоев | Ленивая загрузка экранов через `ViewRegistry` и изоляция ошибок рендеринга через `ViewErrorBoundary`. | High | `IMPLEMENTED` | `src/views/navigation/view-registry.ts`, `src/shared/ui/feedback/view-error-boundary.tsx` |
| **FR-022** | Оффлайн-кэширование тайлов карты | Кэширование статических ассетов и тайлов OpenStreetMap / OpenTopoMap через Service Worker. | High | `IMPLEMENTED` | `public/sw.js` |
| **FR-023** | Self-Hosted PostGIS БД и WebSocket-комнаты | Хранение 11 сущностей в PostgreSQL 16 + PostGIS 3.4 (GiST, RANGE-партиции `telemetry`) и ретрансляция событий по комнатам WebSocket. | Critical | `IMPLEMENTED` | `backend/schema.sql`, `backend/src/db/schema.ts`, `backend/src/websocket/*` |
| **FR-024** | Радиосвязь LoRa Mesh (`@treeline/lora-mesh`) | Кодеки, Protobuf Meshtastic/MeshCore, AES-CTR/PSK, flooding-роутер, драйверы WebSerial (`0x94 0xC3` FSM), WebBLE, MQTT и Mock. | High | `IMPLEMENTED` | `packages/lora-mesh/src/*`, `backend/src/api/routes/mesh.routes.ts` |
| **FR-025** | Строгая валидация профиля (Email / Телефон) | Клиентская проверка корректности email и международных телефонных номеров в модальном окне редактирования профиля с блокировкой некорректного сохранения. | High | `IMPLEMENTED` | `src/views/profile-page.tsx`, `src/views/__tests__/profile-page.test.tsx` |
| **FR-026** | Адаптивный UI без прокрутки меню и коллизий иконок | Компактное боковое меню без вертикального скролла и безопасная раскладка элементов управления карты без наложений иконок на всех экранах. | High | `IMPLEMENTED` | `src/shared/ui/layout/*`, `src/features/expedition/ui/*`, `src/views/*` |
| **FR-027** | Контроль архитектурной чистоты (Unslop) | Автоматическая проверка отсутствия циклических зависимостей, утечек полей и поверхностных модулей через `deslop-please` (0 ошибок). | High | `VERIFIED` | `package.json` (`npm run deslop`), `src/test/deslop-architecture.test.ts` |
