# Команда проекта и зоны ответственности

**Статус документа:** `CURRENT`  
**Категория:** Продуктовая спецификация (`01-product`)  
**Версия:** `0.6.0`

---

## 1. Инженерная структура и роли

Разработка и сопровождение платформы Treeline Tracker организованы по сквозным функциональным зонам ответственности, соответствующим архитектуре монорепозитория (`src/`, `backend/`, `packages/lora-mesh/`):

| Роль | Зона ответственности | Ключевые артефакты |
|---|---|---|
| **System Architect / Tech Lead** | Архитектурные решения (ADR), границы модулей (Unslop / `deslop-please`), проектирование схемы БД и транспортных контрактов | `docs/03-architecture/*`, `backend/schema.sql`, `src/test/deslop-architecture.test.ts` |
| **Frontend Engineer (GIS & UI)** | Next.js 15 App Router, Feature-Sliced Design, картография Leaflet, Service Worker, адаптивная верстка, `ViewRegistry`, валидация форм | `src/views/*`, `src/features/*`, `src/shared/*`, `public/sw.js` |
| **Backend & Geospatial Engineer** | Express REST API v1, Drizzle ORM, PostGIS (`SRID 4326`), WebSocket-сервер и комнаты, Docker Compose / Railway деплой | `backend/src/*`, `docker-compose.yml`, `docs/railway-deployment.md` |
| **Security & Cryptography Engineer** | Сквозное шифрование E2EE (AES-256-GCM, Ed25519), Anti-Replay, Argon2id, ротация JWT (`user_tokens`), RBAC, TOTP MFA, модель угроз STRIDE | `src/core/security/*`, `backend/src/auth/*`, `docs/04-security/*` |
| **Radio / IoT Protocol Engineer** | Пакет `@treeline/lora-mesh`, бинарные кодеки, Protobuf Meshtastic/MeshCore, WebSerial FSM (`0x94 0xC3`), WebBLE, MQTT-интеграция | `packages/lora-mesh/*`, `infra/mosquitto/*`, `docs/05-mesh/*` |
| **AI & QA Automation Engineer** | Потоки Google Genkit / Gemini 2.5 Flash (SAR), unit/integration тесты Vitest (316 тестов), Standalone E2E runner (141 тест), `ChaosSimulator` | `src/ai/*`, `tests/e2e/*`, `src/core/transport/chaos-simulator.ts` |

---

## 2. Инженерные стандарты взаимодействия

1. **Прозрачность границ (ADR-driven):** любое изменение стека, протоколов связи или политики хранения фиксируется в `docs/03-architecture/adr/`.
2. **Обязательные ворота качества (Quality Gates):** перед слиянием изменений должны проходить без ошибок:
   - `npm run typecheck` (`tsc --noEmit`);
   - `npm run lint` (ESLint);
   - `npm run deslop` (`deslop-please` — 0 диагностик);
   - `npm run test` (38 Vitest-сьютов / 316 тестов) и `npm run test:e2e` (141 сценарий).
3. **Ответственность за безопасность:** ни один PR не допускается с отключением проверки подписей, обходом RBAC, ослаблением CSP или утечкой секретов в клиентский бандл.
