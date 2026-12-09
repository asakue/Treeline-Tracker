# Нефункциональные требования (Non-Functional Requirements)

**Статус документа:** `CURRENT`  
**Категория:** Требования (`02-requirements`)  
**Версия:** `0.6.0`

---

## 1. Безопасность и криптостойкость (Security)
- **NFR-001 (Zero-Knowledge Geodata):** промежуточные ретрансляторы и серверная шина не имеют доступа к открытому содержимому зашифрованных E2EE-пакетов телеметрии и чата.
- **NFR-002 (Authenticated Encryption):** шифрование телеметрии и сообщений чата выполняется с аутентификацией (AEAD: AES-256-GCM) и подписью Ed25519.
- **NFR-003 (Replay & Tamper Resistance):** модифицированные пакеты, дубликаты `packetId` и пакеты старше 10 минут отклоняются модулем `ReplayProtection`.
- **NFR-004 (Key Isolation & Session Hardening):** приватные ключи Ed25519 не покидают клиент; пароли хешируются Argon2id; Refresh-токены ротируются с отзывом семейства (`user_tokens.family_id`) при reuse-атаке.
- **NFR-005 (API Protection & OWASP Hardening):** скользящий Rate Limiter (60 req/min на HTTP API и token-bucket на WebSocket), строгая Zod-валидация DTO (422) и заголовки безопасности OWASP (Strict CSP, HSTS, X-Frame-Options: DENY, X-Content-Type-Options: nosniff).

## 2. Приватность (Privacy)
- **NFR-006 (Data Minimization & Geohash):** минимизация передаваемых метаданных, поддержка режимов `NORMAL`, `REDUCED`, `STEALTH` и документированный аварийный байпас `EMERGENCY` при SOS.
- **NFR-007 (Data Ownership):** полный контроль над базой данных на собственной инфраструктуре (PostgreSQL 16 + PostGIS 3.4) без передачи данных в сторонние облачные BaaS.

## 3. Производительность и масштабируемость (Performance)
- **NFR-008 (LoRa Payload Compactness):** бинарное кодирование радиопакетов `@treeline/lora-mesh` укладывается в ограничения MTU LoRa (<= 256 байт).
- **NFR-009 (Battery Efficiency):** адаптивный период опроса и отправки GPS (5с в норме, до 30с при заряде <= 15%, мгновенный байпас при SOS).
- **NFR-010 (Geospatial & Time-Series Indexing):** все пространственные поля PostGIS проиндексированы GiST; таблица `telemetry` партиционирована по `RANGE (recorded_at)`.
- **NFR-011 (UI Responsiveness):** плавная отрисовка карты и адаптивная раскладка без вертикального скролла бокового меню и наложения элементов управления.

## 4. Отказоустойчивость и доступность (Reliability)
- **NFR-012 (Graceful Degradation):** переключение транспорта `Internet -> LoRa -> OfflineQueue` за < 500 мс без падения клиентского процесса.
- **NFR-013 (Offline-First & Persistence):** сохранность неотправленных пакетов и SOS в IndexedDB (с fallback на `localStorage`) и кэширование тайлов карты через Service Worker.
- **NFR-014 (Fault Isolation):** изоляция ошибок рендеринга отдельных экранов через `ViewErrorBoundary` и контроль конкурентных правок через OCC (`version`).

## 5. Сопровождаемость, архитектура и тестируемость (Maintainability)
- **NFR-015 (Deep Modules / Unslop Gate):** 0 диагностик `deslop-please` (отсутствие циклов, утечек полей и поверхностных модулей) во всех пакетах монорепозитория и в `src/`.
- **NFR-016 (Strict Typing):** 100% кодовой базы компилируется в TypeScript `strict: true` (`npm run typecheck` -> 0 ошибок).
- **NFR-017 (Automated Verification):** полное прохождение **457 автоматизированных тестов** (38 Vitest-сьютов / 316 тестов + 141 E2E тест).
- **NFR-018 (Deterministic Simulation):** воспроизводимость отказов сети и радиоэфира через `ChaosSimulator` и `MockMeshTransport`.
