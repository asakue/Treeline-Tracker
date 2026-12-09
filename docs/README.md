# Инженерная документация Treeline Tracker

Добро пожаловать в центральный реестр проектной и архитектурной документации **Treeline Tracker** (версия **0.6.0**). Документация поддерживается в актуальном соответствии с кодовой базой монорепозитория (`src/`, `backend/`, `packages/lora-mesh/`), схемой PostgreSQL 16 / PostGIS 3.4 и автоматизированным набором проверок (457 тестов + `deslop-please`).

---

## 0. Аудит и исходное состояние
- [Комплексный аудит репозитория и технологического стека](./00-audit/repository-audit.md)
- [Сводная архитектура и ER-схема базы данных](./architecture.md)

## 1. Продуктовая спецификация (Product)
- [Видение продукта и ценностное предложение (Vision)](./01-product/vision.md)
- [Границы проекта и матрица зрелости (Project Scope)](./01-product/scope.md)
- [Сценарии использования: UML Use-Case и Sequence-диаграммы](./01-product/use-cases.md)
- [Команда, роли и ответственность](./01-product/team.md)
- [Исходный дизайн-бриф (Blueprint)](./blueprint.md)

## 2. Требования и критерии приемки (Requirements)
- [Функциональные требования (FR-001 .. FR-035)](./02-requirements/functional.md)
- [Нефункциональные требования (NFR-001 .. NFR-018)](./02-requirements/non-functional.md)
- [Критерии приемки и Definition of Done (AC-01 .. AC-12)](./02-requirements/acceptance-criteria.md)

## 3. Архитектура и проектирование (Architecture & UML)
- [Системная архитектура: C4, UML Class, Component, State Machine, Deployment](./03-architecture/system.md)
- [Архитектура фронтенда: Next.js 15, FSD, ViewRegistry, валидация и адаптивный UI](./03-architecture/frontend.md)
- [Архитектура бэкенда: Express, Drizzle ORM, PostGIS (11 таблиц), REST API v1, WebSocket](./03-architecture/backend.md)
- [Транспортный стек, Failover, Store-and-Forward и LoRa Mesh (`@treeline/lora-mesh`)](./03-architecture/communication.md)
- [Потоки данных и UML Sequence-диаграммы (Auth, E2EE Telemetry, SOS, LoRa, AI SAR)](./03-architecture/data-flow.md)
- **Архитектурные решения (ADR):**
  - [ADR-001: Выбор Next.js (App Router)](./03-architecture/adr/ADR-001-why-nextjs.md)
  - [ADR-002: Выбор картографического движка Leaflet](./03-architecture/adr/ADR-002-why-leaflet.md)
  - [ADR-003: Репозиторный паттерн хранилищ (устарело, заменено ADR-012)](./03-architecture/adr/ADR-003-why-firebase-and-mock-repositories.md)
  - [ADR-004: Выбор протокола радиосвязи LoRa / MeshCore](./03-architecture/adr/ADR-004-why-meshcore.md)
  - [ADR-005: Гибридная связность и каскадный failover](./03-architecture/adr/ADR-005-hybrid-connectivity-and-failover.md)
  - [ADR-006: Стратегия сквозного шифрования (E2EE)](./03-architecture/adr/ADR-006-encryption-strategy.md)
  - [ADR-007: Политика хранения и минимизации геоданных](./03-architecture/adr/ADR-007-location-retention-policy.md)
  - [ADR-008: ИИ как система поддержки принятия решений (SAR Decision Support)](./03-architecture/adr/ADR-008-ai-as-decision-support.md)
  - [ADR-009: Архитектура модуля симуляции и тестирования (Chaos Simulator)](./03-architecture/adr/ADR-009-simulation-architecture.md)
  - [ADR-010: Автономный анализ рельефа и классификация маршрутов](./03-architecture/adr/ADR-010-autonomous-terrain-and-geographic-classification.md)
  - [ADR-011: Реестр представлений (ViewRegistry) и изоляция сбоев](./03-architecture/adr/ADR-011-view-registry-and-error-isolation.md)
  - [ADR-012: Миграция на Self-Hosted PostgreSQL/PostGIS и REST/WebSocket](./03-architecture/adr/ADR-012-self-hosted-postgis-and-rest-migration.md)

## 4. Информационная безопасность и криптография (Security)
- [Модель угроз (STRIDE Threat Model)](./04-security/threat-model.md)
- [Спецификация шифрования и аутентификации пакетов (AES-256-GCM, Ed25519)](./04-security/encryption.md)
- [Управление ключами (Key Management & Rotation)](./04-security/key-management.md)
- [Идентификация, JWT-ротация, RBAC и TOTP MFA](./04-security/identity.md)
- [Приватность и минимизация данных (Geohash & Emergency Bypass)](./04-security/privacy.md)

## 5. Радиосвязь и Mesh-сети (LoRa / MeshCore)
- [Исследование протоколов MeshCore / Meshtastic и BLE/Serial Companion](./05-mesh/meshcore-research.md)

## 6. Развертывание и эксплуатация (Operations & Deployment)
- [Руководство по развертыванию на Railway и в Docker Compose](./railway-deployment.md)

## 7. Управление проектом и прослеживаемость (Project Management)
- [Дорожная карта развития (Roadmap)](./09-project-management/roadmap.md)
- [Бэклог задач и статус исполнения (Backlog)](./09-project-management/backlog.md)
- [Матрица прослеживаемости требований (Traceability Matrix)](./09-project-management/traceability-matrix.md)

---

## Сводный статус документации

| Раздел | Актуальная версия | Диаграммы UML / ER | Статус |
|---|---|---|---|
| Архитектура (`architecture.md`, `03-architecture/`) | 0.6.0 | C4, ER (11 таблиц), Class, Component, Sequence, State, Deployment | Актуально |
| Продукт (`01-product/`) | 0.6.0 | Use-Case, Sequence | Актуально |
| Требования (`02-requirements/`) | 0.6.0 | Матрица приемки и DoD | Актуально |
| Безопасность (`04-security/`) | 0.6.0 | Auth & E2EE Sequence, STRIDE | Актуально |
| Mesh и развертывание (`05-mesh/`, `railway-deployment.md`) | 0.6.0 | WebSerial FSM, Deployment | Актуально |
| Управление проектом (`09-project-management/`) | 0.6.0 | Roadmap, Backlog, Traceability | Актуально |
