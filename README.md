# Treeline Tracker

**Отказоустойчивая автономная геоинформационная и тактическая веб-платформа для горного туризма, экспедиций и поисково-спасательных операций (SAR)**

[![Version](https://img.shields.io/badge/Version-0.6.0-blue?style=flat-square)](#)
[![Architecture](https://img.shields.io/badge/Architecture-Self--Hosted_PostGIS_+_WebSocket_+_LoRa-blue?style=flat-square)](#)
[![Tests](https://img.shields.io/badge/Tests-457%20Passed%20(100%25)-success?style=flat-square)](#)
[![Deslop](https://img.shields.io/badge/Deslop--Please-0%20Issues-brightgreen?style=flat-square)](#)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x_Strict-blue?style=flat-square)](#)
[![Next.js](https://img.shields.io/badge/Next.js-15.5.28-black?style=flat-square)](#)
[![Database](https://img.shields.io/badge/PostgreSQL_16-PostGIS_3.4-336791?style=flat-square)](#)
[![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)](#)

---

## Обзор проекта

**Treeline Tracker** — защищенная полнофункциональная модульная веб-платформа для навигации, координации туристических и спасательных групп в труднодоступных горных районах при нестабильном или полностью отсутствующем интернет-соединении.

Система построена по принципу **Offline-First & Zero-Trust (Self-Hosted Stack)** и не зависит от проприетарных облачных БД (Cloud Firestore / Firebase полностью удалены, см. `ADR-012`). Архитектура объединяет клиентское Next.js-приложение (Feature-Sliced Design), независимый Express REST/WebSocket-бэкенд на **PostgreSQL 16 + PostGIS 3.4** (Drizzle ORM), MQTT-брокер **Eclipse Mosquitto**, изоморфный радио-пакет **`@treeline/lora-mesh`** (Meshtastic / MeshCore по WebSerial, Web Bluetooth и MQTT) и ИИ-модуль поиска пропавших на базе **Google Genkit + Gemini 2.5 Flash**.

> **Важное предупреждение (Safety Disclaimer):** Проект является инженерно-исследовательской платформой и программным прототипом. В реальных чрезвычайных ситуациях, угрожающих жизни, используйте сертифицированное спутниковое или радиооборудование (COSPAS-SARSAT, Garmin inReach, радиостанции VHF/UHF) и звоните в службы экстренной помощи (112 / МЧС).

---

## Ключевые возможности (v0.6.0)

### 1. Картография, геопространственный анализ и навигация
- **Интерактивные топографические карты:** движок Leaflet с поддержкой переключения слоев (OpenStreetMap, OpenTopoMap, спутник) и Service Worker кэшированием тайлов (`public/sw.js`).
- **Редактор маршрутов и профиль высот:** интерактивное рисование треков, оценка сложности по физике рельефа (набор/сброс высоты, уклон, дистанция), автоматическая классификация маршрутов и экспорт в стандартный **GPX**.
- **Геозоны безопасности (`PostGIS ST_DWithin` / `ST_Contains`):** настраиваемый радиус безопасности группы (`safeRadiusMeters`), автоматический контроль отклонений от коридора трека и срабатывание тревог (`INSIDE` / `WARNING` / `BREACH`).
- **Адаптивный интерфейс:** боковое меню без вертикальной прокрутки на целевых разрешениях, отсутствие наложений иконок и элементов управления, ленивая загрузка экранов через `ViewRegistry` с изоляцией сбоев (`ViewErrorBoundary`).

### 2. Сквозное шифрование (E2EE), приватность и RBAC
- **Криптография Zero-Knowledge:** сквозное шифрование телеметрии и сообщений группового чата алгоритмом **AES-256-GCM AEAD** (Web Crypto API) с цифровой подписью **Ed25519** и защитой от атак повтора (`ReplayProtection`: 10-минутное скользящее окно + монотонный `sequenceNumber`).
- **Управление приватностью координат:** режимы `NORMAL`, `REDUCED` (огрубление через Base32 Geohash), `STEALTH` и безусловный аварийный байпас `EMERGENCY` при активации SOS.
- **Серверная аутентификация и RBAC:** пароли хешируются **Argon2id**, сессии защищены **JWT** (Access 15 мин + Refresh 7 дней с ротацией и отзывом семейства токенов при повторном использовании в таблице `user_tokens`). Иерархия ролей: `hiker < guide < rescuer < admin` с опциональной двухфакторной верификацией (TOTP).
- **Строгая клиентская и серверная валидация:** Zod-схемы на всех API-эндпоинтах и строгая клиентская валидация профиля (email и международные номера телефонов в модальном окне `src/views/profile-page.tsx`).

### 3. Отказоустойчивый транспорт, Store-and-Forward и LoRa Mesh
- **Каскадный маршрутизатор (`TransportManager`):** автоматический failover за < 500 мс: `InternetTransport (REST/WS)` -> `MeshTransport (WebSerial / WebBLE / MQTT / Mock)` -> `OfflineQueue (IndexedDB + localStorage fallback)`.
- **Приоритетная очередь SOS:** сигналы бедствия с удержанием кнопки подтверждения обходят фильтры Deadband/Throttle и режим `STEALTH`, получают наивысший приоритет в очереди Store-and-Forward и рассылаются по WebSocket-комнате `emergency:broadcast`.
- **Пакет `@treeline/lora-mesh`:** собственный бинарный протокол и обертки Protobuf для Meshtastic / MeshCore, конечный автомат кадрирования WebSerial (`0x94 0xC3`), дедупликация пакетов и управляемый flooding-роутер (`hop_limit`).
- **Симулятор отказов (`ChaosSimulator`):** воспроизводимое тестирование обрывов связи, радиопомех, потерь пакетов и деградации батареи прямо из интерфейса.

### 4. ИИ-аналитика поисково-спасательных операций (SAR)
- **Определение зон поиска (`Google Genkit + Gemini 2.5 Flash`):** расчет вероятных секторов обнаружения пропавшего участника с учетом последней известной точки, направления движения, запланированного трека, рельефа и погодных факторов.

### 5. Архитектурное качество (Deep Modules / Unslop)
- Кодовая база приведена к принципам *A Philosophy of Software Design* (глубокие модули, узкие публичные интерфейсы, отсутствие циклических зависимостей и утечек внутренних полей).
- Подключен автоматизированный архитектурный гейт `npm run deslop` на базе официального бинарника `deslop-please` (0 ошибок во всех пакетах монорепозитория и в `src/`).

---

## Высокоуровневая архитектура (C4 Container Diagram)

```mermaid
graph TD
    subgraph Client["Клиент (Браузер / PWA)"]
        UI["Next.js 15 App (FSD: views, features, entities, shared)"]
        Core["Core Engine (TransportManager, CryptoService E2EE, LocationFilter, OfflineQueue)"]
        LoraClient["@treeline/lora-mesh (WebSerial / WebBLE / Codec / MeshEngine)"]
        IDB[("IndexedDB / Cache Storage (SW)")]
        UI --> Core
        Core --> LoraClient
        Core --> IDB
    end

    subgraph Hardware["Радиооборудование (опционально)"]
        Radio["LoRa Transceiver (ESP32 / nRF52 — Meshtastic / MeshCore)"]
    end

    subgraph Backend["Self-Hosted Backend (Docker Compose / Railway)"]
        Express["Express REST API v1 + WebSocket Server (:4000)"]
        NextAPI["Next.js Server Routes + Genkit AI Flows (:3000)"]
        PG[("PostgreSQL 16 + PostGIS 3.4 (11 таблиц, GiST, Partitioning)")]
        MQTT["Eclipse Mosquitto 2.0 MQTT Broker (:1883 / :9001)"]
    end

    subgraph External["Внешние сервисы"]
        Gemini["Google Gemini 2.5 Flash API"]
        OSM["OpenStreetMap / OpenTopoMap Tiles"]
    end

    LoraClient <-->|"USB Serial (0x94 0xC3) / BLE GATT"| Radio
    Core <-->|"HTTPS REST / WSS JWT"| Express
    UI <-->|"HTTP /api/*"| NextAPI
    UI -->|"HTTPS Tiles"| OSM
    NextAPI -->|"Genkit SDK"| Gemini
    Express <-->|"Drizzle ORM + SQL/PostGIS"| PG
    Express <-->|"MQTT Pub/Sub (msh/#)"| MQTT
    Radio -.->|"LoRa RF / Wi-Fi Gateway"| MQTT
```

Подробные UML-диаграммы (Class, Component, Sequence, State Machine, Deployment, Use-Case) и полная ER-схема базы данных вынесены в [docs/architecture.md](./docs/architecture.md), [docs/03-architecture/system.md](./docs/03-architecture/system.md) и [docs/03-architecture/backend.md](./docs/03-architecture/backend.md).

---

## Структура монорепозитория

```text
treeline-tracker/
├── src/                               # Frontend (Next.js 15.5.28, React 18, FSD)
│   ├── ai/                            # Google Genkit flows (SAR search areas)
│   ├── app/                           # App Router pages & /api/* route handlers
│   ├── core/                          # Доменное ядро (не зависит от React)
│   │   ├── domain/                    # Типы, RBAC-модель, OCC, константы
│   │   ├── location/                  # Haversine, Geohash, Deadband/Throttle, навигация
│   │   ├── repositories/              # REST-репозитории и провайдеры данных
│   │   ├── security/                  # AES-256-GCM, Ed25519, ReplayProtection, AuditLogger
│   │   ├── transport/                 # TransportManager, OfflineQueue, ChaosSimulator
│   │   └── utils/                     # GPX-экспортер и утилиты
│   ├── entities/                      # Бизнес-сущности (app, group, hiker, route)
│   ├── features/                      # Прикладные фичи (auth, expedition, map, routing,
│   │                                  #   device-health, elevation, emergency-services,
│   │                                  #   group-management, hiker-search, route-drawing)
│   ├── shared/                        # Переиспользуемые UI-примитивы, хуки, утилиты
│   ├── views/                         # Страницы и ViewRegistry (src/views/navigation/)
│   └── test/                          # Интеграционные и UI-тесты фронтенда
├── backend/                           # Self-Hosted Backend (@treeline/backend)
│   ├── schema.sql                     # Полный SQL DDL (PostgreSQL 16 + PostGIS 3.4)
│   ├── src/
│   │   ├── api/routes/                # Единая точка монтирования REST API v1
│   │   ├── auth/                      # Argon2id, JWT rotation, RBAC-политики
│   │   ├── db/                        # Drizzle ORM schema (11 таблиц), пул подключений
│   │   ├── middleware/                # Auth, rate limiter, валидация, error handler
│   │   ├── repositories/              # Drizzle + In-Memory репозитории
│   │   └── websocket/                 # WS-сервер, комнаты, сессии, обработчики фреймов
│   └── tests/                         # Unit и Integration тесты бэкенда
├── packages/
│   └── lora-mesh/                     # Пакет @treeline/lora-mesh
│       ├── src/
│       │   ├── codec/                 # Бинарные кодеки пакетов
│       │   ├── crypto/                # Криптография радиоканалов (AES-CTR / PSK)
│       │   ├── protobuf/              # Структуры Meshtastic / MeshCore
│       │   ├── routing/               # Flooding-маршрутизатор и кэш дедупликации
│       │   └── transports/            # WebSerial FSM, WebBLE, MQTT, Mock
│       └── __tests__/                 # Тесты кодеков, FSM и маршрутизации
├── tests/e2e/                         # Standalone E2E runner (141 сценарий)
├── docs/                              # Полная инженерная документация и UML-диаграммы
├── infra/mosquitto/                   # Конфигурация MQTT-брокера Mosquitto
├── docker-compose.yml                 # Оркестрация 4 сервисов (DB, MQTT, Backend, Frontend)
└── package.json                       # Workspace-скрипты и зависимости
```

---

## Технологический стек

| Слой | Технологии и версии |
|---|---|
| **Frontend** | Next.js 15.5.28, React 18.3.1, TypeScript 5 (strict), Tailwind CSS 3.4, Radix UI, Leaflet 1.9, Lucide Icons, Zod 3.24 |
| **Backend API & Realtime** | Node.js 20+, Express 4.21, `ws` 8.18 (WebSocket), Drizzle ORM 0.38, `argon2` 0.41, `jsonwebtoken` 9.0, `helmet` 8.0 |
| **База данных** | PostgreSQL 16 + PostGIS 3.4 (`SRID 4326`, GiST-индексы, `RANGE`-партиционирование `telemetry`) |
| **Радио и IoT** | `@treeline/lora-mesh`, Eclipse Mosquitto 2.0 (MQTT 3.1.1 / WebSockets), WebSerial API, Web Bluetooth API |
| **Искусственный интеллект** | Google Genkit 1.14, `@genkit-ai/googleai`, Gemini 2.5 Flash |
| **Тестирование и контроль качества** | Vitest 4.1.9, React Testing Library 16.3, Standalone E2E Runner, ESLint 9, `deslop-please` |
| **Контейнеризация и деплой** | Docker, Docker Compose, Railway (`docs/railway-deployment.md`) |

---

## Быстрый старт

### Требования
- Node.js >= 20.x и npm >= 10.x
- Docker и Docker Compose (для запуска PostgreSQL + PostGIS и Mosquitto)

### 1. Локальный запуск (Development)

```bash
# 1. Установка зависимостей всех рабочих пространств
npm install

# 2. Создание файла окружения из шаблона
cp .env.example .env

# 3. Запуск инфраструктуры (PostgreSQL + PostGIS и Mosquitto)
docker compose up -d postgres mosquitto

# 4. Запуск backend-сервера (порт 4000) в отдельном терминале
npm --workspace=@treeline/backend run dev

# 5. Запуск frontend-приложения (порт 3000)
npm run dev
```

### 2. Полный запуск через Docker Compose

```bash
cp .env.example .env
docker compose up --build -d
```

Сервисы будут доступны по адресам:
- Frontend: `http://localhost:3000`
- Backend REST API v1: `http://localhost:4000/api/v1` (Health: `http://localhost:4000/health`)
- Backend WebSocket: `ws://localhost:4000/ws`
- PostgreSQL + PostGIS: `localhost:5432`
- Mosquitto MQTT / WS: `localhost:1883` / `ws://localhost:9001`

---

## Команды разработки и проверки качества

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск Next.js dev-сервера (порт 3000) |
| `npm run build` | Продакшен-сборка фронтенда |
| `npm run typecheck` | Проверка типов TypeScript (`tsc --noEmit`) |
| `npm run lint` | Линтинг ESLint |
| `npm run test` | Запуск всех Vitest-сьютов монорепозитория (38 сьютов, 316 тестов) |
| `npm run test:e2e` | Запуск E2E-прогона (141 сценарий) |
| `npm run deslop` | Архитектурный аудит `deslop-please` (0 допустимых ошибок) |
| `npm run genkit:dev` | Запуск локальной консоли Google Genkit |
| `npm run security:scan` | Базовая проверка зависимостей и безопасности |

---

## Покрытие тестированием

| Контур | Инструмент | Сьюты | Тесты | Статус |
|---|---|---:|---:|---|
| Frontend (`src/`) | Vitest + React Testing Library + JSDOM | 16 | 145 | `PASS` |
| Backend (`backend/`) | Vitest + Supertest (Unit, REST API, WebSocket) | 18 | 124 | `PASS` |
| LoRa Mesh (`packages/lora-mesh/`) | Vitest (Codecs, Protobuf, Routing, WebSerial FSM) | 4 | 47 | `PASS` |
| End-to-End (`tests/e2e/`) | Standalone E2E Runner | 1 | 141 | `PASS` |
| Архитектурный анализ | `deslop-please` (workspace + isolated `src/`) | 2 | 0 issues | `PASS` |
| **Итого** | | **39** | **457 тестов** | **100% PASS** |

---

## Навигация по документации

Полный каталог инженерной документации находится в [docs/README.md](./docs/README.md):

- [Сводная архитектура и схема БД (ER, C4, UML)](./docs/architecture.md)
- [Системная архитектура: UML Class, Component, State Machine, Deployment](./docs/03-architecture/system.md)
- [Бэкенд, PostgreSQL/PostGIS (11 таблиц), REST API v1 и WebSocket](./docs/03-architecture/backend.md)
- [Фронтенд (Next.js 15, FSD, ViewRegistry, валидация, адаптивность)](./docs/03-architecture/frontend.md)
- [Транспорт, отказоустойчивость и LoRa Mesh (`@treeline/lora-mesh`)](./docs/03-architecture/communication.md)
- [Потоки данных и UML Sequence-диаграммы](./docs/03-architecture/data-flow.md)
- [Криптография E2EE, идентичность и RBAC](./docs/04-security/encryption.md)
- [Функциональные и нефункциональные требования](./docs/02-requirements/functional.md)
- [Развертывание на Railway и в Docker](./docs/railway-deployment.md)
- [Журнал изменений (CHANGELOG)](./CHANGELOG.md)

---

## Лицензия

Проект распространяется под лицензией MIT.
