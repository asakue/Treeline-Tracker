# Матрица прослеживаемости требований (Traceability Matrix)

**Статус документа:** `CURRENT`  
**Категория:** Управление проектом (`09-project-management`)  
**Версия:** `0.6.0`

---

## 1. Прослеживаемость функциональных и нефункциональных требований

| Требование | Модуль / Подсистема | Файлы реализации | Автоматизированные тесты | Документация / ADR | Статус |
|---|---|---|---|---|---|
| **FR-001** (Auth, JWT Rotation, RBAC, MFA) | Backend Auth & Frontend Auth | `backend/src/auth/*`, `src/features/auth/ui/*`, `src/core/domain/rbac.ts` | `jwt.test.ts`, `password.test.ts`, `rbac.test.ts`, `auth-api.test.ts`, `resilience-and-rbac.test.ts` | `04-security/identity.md`, `03-architecture/backend.md` | `VERIFIED` |
| **FR-002 / FR-005** (LocationFilter, Geohash Privacy) | Location & Privacy | `src/core/location/location-filter.ts`, `geohash.ts` | `location-and-offline.test.ts`, `route-navigation-and-debounce.test.ts` | `04-security/privacy.md`, `ADR-007` | `VERIFIED` |
| **FR-003 / FR-004 / FR-015** (E2EE AES-GCM, Ed25519, Anti-Replay) | Core Security | `src/core/security/crypto-service.ts`, `replay-protection.ts`, `identity-manager.ts` | `backend-security-e2ee.test.ts`, `security-phase2.test.ts` | `04-security/encryption.md`, `ADR-006` | `VERIFIED` |
| **FR-006** (Geofences & Track Evaluation) | Geospatial / PostGIS | `backend/src/api/routes/geofences.routes.ts`, `tracks.routes.ts`, `src/core/location/*` | `geofences-api.test.ts`, `tracks-api.test.ts`, `geo.test.ts` | `03-architecture/backend.md`, `architecture.md` | `VERIFIED` |
| **FR-007 / FR-008** (Cascade Transport & OfflineQueue) | Transport & Store-and-Forward | `src/core/transport/transport-manager.ts`, `offline-queue.ts` | `location-and-offline.test.ts`, `fault-tolerance-scenarios.test.tsx` | `03-architecture/communication.md`, `ADR-005` | `VERIFIED` |
| **FR-009 / FR-010** (SOS Bypass & Incident Lifecycle) | Emergency / SAR | `src/features/emergency-services/*`, `backend/src/api/routes/emergency.routes.ts` | `emergency-api.test.ts`, `handlers-and-server.test.ts` | `03-architecture/data-flow.md`, `ADR-005` | `VERIFIED` |
| **FR-011 / FR-012** (Route Drawing, Terrain Physics, GPX) | Routing & GIS | `src/features/routing/*`, `src/features/route-drawing/*`, `src/core/utils/gpx-exporter.ts` | `terrain-physics.test.ts`, `auto-classification.test.ts`, `route.test.ts`, `gpx-exporter.test.ts` | `03-architecture/frontend.md`, `ADR-002`, `ADR-010` | `VERIFIED` |
| **FR-013 / FR-014** (Teams CRUD & OCC) | Teams & Concurrency | `backend/src/api/routes/teams.routes.ts`, `src/core/domain/occ.ts` | `teams-api.test.ts`, `rest-repositories.test.ts` | `03-architecture/backend.md`, `ADR-012` | `VERIFIED` |
| **FR-016** (AI SAR Search Areas) | Genkit / Gemini 2.5 | `src/ai/*`, `src/app/api/search-areas/*`, `src/features/hiker-search/*` | E2E SAR scenarios (`tests/e2e/run-e2e.mjs`) | `03-architecture/data-flow.md`, `ADR-008` | `VERIFIED` |
| **FR-017 / FR-025** (Profile, Key Rotation & Strict Validation) | Profile UI | `src/views/profile-page.tsx`, `src/core/security/identity-manager.ts` | `src/views/__tests__/profile-page.test.tsx`, `src/test/profile-page.test.tsx` | `03-architecture/frontend.md`, `04-security/identity.md` | `VERIFIED` |
| **FR-018 / FR-019** (Expedition Status Bar, Audit, Chaos) | Expedition Observability | `src/features/expedition/ui/*`, `src/core/transport/chaos-simulator.ts` | `resilience-and-rbac.test.ts`, `device-health-and-sync.test.tsx` | `ADR-009`, `03-architecture/communication.md` | `VERIFIED` |
| **FR-020** (API Rate Limiting, Zod, OWASP Headers) | API Security | `backend/src/middleware/*`, `src/shared/lib/api-security.ts`, `next.config.ts` | `rate-limiter.test.ts` (backend + ws), `backend-security-e2ee.test.ts` | `02-requirements/non-functional.md` | `VERIFIED` |
| **FR-021 / FR-022 / FR-026** (ViewRegistry, ErrorBoundary, SW, Responsive UI) | Frontend Shell & PWA | `src/views/navigation/view-registry.ts`, `src/shared/ui/feedback/view-error-boundary.tsx`, `public/sw.js` | `view-registry-and-error-boundary.test.tsx`, `fault-tolerance-scenarios.test.tsx` | `03-architecture/frontend.md`, `ADR-001`, `ADR-011` | `VERIFIED` |
| **FR-023** (PostgreSQL 16 + PostGIS 3.4 & WebSocket Rooms) | Backend Data & Realtime | `backend/schema.sql`, `backend/src/db/schema.ts`, `backend/src/websocket/*` | `ddl.test.ts`, `telemetry-api.test.ts`, `waypoints-api.test.ts`, 4 WS test suites | `03-architecture/backend.md`, `ADR-012` | `VERIFIED` |
| **FR-024** (LoRa Mesh Package & MQTT Bridge) | Radio / IoT | `packages/lora-mesh/src/*`, `backend/src/api/routes/mesh.routes.ts` | `codecs.test.ts`, `protobuf.test.ts`, `transports-and-routing.test.ts`, `webserial-fsm.test.ts`, `mesh-api.test.ts` | `03-architecture/communication.md`, `05-mesh/meshcore-research.md`, `ADR-004` | `VERIFIED` |
| **FR-027 / NFR-015** (Deep Modules / Unslop Gate) | Architectural Quality | Весь монорепозиторий (`src/`, `backend/`, `packages/lora-mesh/`) | `src/test/deslop-architecture.test.ts`, `npm run deslop` (0 issues) | `architecture.md`, `00-audit/repository-audit.md` | `VERIFIED` |
| **NFR-017** (Full Automated Verification) | Quality Assurance | Vitest (38 suites / 316 tests) + E2E Runner (141 tests) | **457 / 457 passed (100%)** | `README.md`, `architecture.md` | `VERIFIED` |
