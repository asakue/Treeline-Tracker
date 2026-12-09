# Сводная архитектура системы Treeline Tracker

**Статус документа:** `CURRENT`  
**Версия платформы:** `0.6.0` (Self-Hosted PostgreSQL 16 + PostGIS 3.4, Express REST/WS, `@treeline/lora-mesh`, Deep Modules / Unslop)  
**Последняя актуализация:** Декабрь 2026 г.

---

## 1. Архитектурные принципы

Treeline Tracker спроектирован как отказоустойчивая автономная геоинформационная система (ГИС) для горных экспедиций и поисково-спасательных операций. В основе архитектуры лежат пять обязательных принципов:

1. **Zero Cloud Lock-In (Self-Hosted):** полный отказ от проприетарных облачных BaaS-платформ (Firebase/Firestore удалены согласно `ADR-012`). Все компоненты запускаются локально или на собственной инфраструктуре через `docker-compose.yml` либо на PaaS (Railway).
2. **Offline-First & Store-and-Forward:** непрерывная работа карт, навигации, фиксации трека и формирования сигналов SOS при полном отсутствии интернета за счет Service Worker (`public/sw.js`), IndexedDB (`OfflineQueue`) и каскадного `TransportManager`.
3. **Zero-Knowledge End-to-End Encryption (E2EE):** сквозное шифрование координат и сообщений чата на клиенте (AES-256-GCM + Ed25519) с проверкой анти-повторов (`ReplayProtection`) и безусловным аварийным байпасом точности при SOS.
4. **Geospatial Precision (PostGIS SRID 4326):** хранение и индексация маршрутов, путевых точек, геозон, узлов LoRa и телеметрии в нативных типах PostGIS с GiST-индексами и партиционированием временных рядов.
5. **Deep Modules & Narrow Interfaces (Unslop):** строгое соблюдение принципов *A Philosophy of Software Design*, контролируемое автоматическим гейтом `npm run deslop` (`deslop-please`, целевой показатель — 0 предупреждений и ошибок во всех пакетах).

---

## 2. Системная топология (C4 Container Diagram)

```mermaid
flowchart TB
    subgraph Actors["Пользователи и роли RBAC"]
        Hiker["Турист (hiker)"]
        Guide["Гид / Руководитель (guide)"]
        Rescuer["Спасатель SAR (rescuer)"]
        Admin["Администратор (admin)"]
    end

    subgraph Browser["Веб-клиент / PWA (Next.js 15.5.28, React 18)"]
        Views["Views & ViewRegistry (Lazy + ViewErrorBoundary)"]
        Features["Features (Map, Auth, Expedition, Routing, Search, Group)"]
        Core["Core Domain (TransportManager, CryptoService, LocationFilter, OCC)"]
        MeshPkg["@treeline/lora-mesh (MeshEngine, WebSerial FSM, BLE, Codec)"]
        LocalStore[("IndexedDB (OfflineQueue) + SW Tile Cache")]

        Views --> Features
        Features --> Core
        Core --> MeshPkg
        Core --> LocalStore
    end

    subgraph EdgeHW["Радиоуровень (опционально)"]
        LoRaNode["LoRa Transceiver (Meshtastic / MeshCore)"]
    end

    subgraph ServerStack["Self-Hosted Backend Infrastructure"]
        NextServer["Next.js App Router API (/api/*) + Genkit Flows (:3000)"]
        ExpressAPI["Express REST API v1 + WebSocket Server (:4000)"]
        Mosquitto["Eclipse Mosquitto 2.0 MQTT Broker (:1883 / :9001)"]
        PostGIS[("PostgreSQL 16 + PostGIS 3.4 (11 таблиц)")]
    end

    subgraph External["Внешние провайдеры"]
        Gemini["Google Gemini 2.5 Flash"]
        TileServers["OpenStreetMap / OpenTopoMap"]
    end

    Hiker & Guide & Rescuer & Admin --> Views
    MeshPkg <-->|"USB Serial / BLE GATT"| LoRaNode
    Core <-->|"HTTPS REST / WSS"| ExpressAPI
    Features <-->|"HTTPS /api/*"| NextServer
    Features -->|"HTTPS Tiles"| TileServers
    NextServer -->|"Genkit SDK"| Gemini
    ExpressAPI <-->|"Drizzle ORM + PostGIS SQL"| PostGIS
    ExpressAPI <-->|"MQTT Pub/Sub"| Mosquitto
    LoRaNode -.->|"LoRa RF / Gateway"| Mosquitto
```

---

## 3. Архитектура компонентов монорепозитория (UML Component Diagram)

```mermaid
flowchart LR
    subgraph RootApp["Root Package: treeline-tracker (Next.js Frontend)"]
        AppRouter["src/app/* (Pages & API Routes)"]
        ViewReg["src/views/navigation/view-registry.ts"]
        FeaturesLayer["src/features/* (10 feature-модулей)"]
        EntitiesLayer["src/entities/* (app, group, hiker, route)"]
        CoreLayer["src/core/* (domain, location, security, transport, repositories)"]
        SharedLayer["src/shared/* (ui, hooks, lib)"]
        GenkitAI["src/ai/* (SAR Search Area Flow)"]

        AppRouter --> ViewReg --> FeaturesLayer --> EntitiesLayer --> CoreLayer
        FeaturesLayer --> SharedLayer
        AppRouter --> GenkitAI
    end

    subgraph LoraWorkspace["Workspace: @treeline/lora-mesh"]
        MeshAPI["src/index.ts (Public API)"]
        MeshEngine["src/mesh-engine.ts"]
        Codecs["src/codec/* & src/protobuf/*"]
        MeshCrypto["src/crypto/* (AES-CTR / PSK)"]
        MeshRouter["src/routing/* (Flooding & Dedup)"]
        MeshTransports["src/transports/* (WebSerial, BLE, MQTT, Mock)"]

        MeshAPI --> MeshEngine
        MeshEngine --> Codecs
        MeshEngine --> MeshCrypto
        MeshEngine --> MeshRouter
        MeshEngine --> MeshTransports
    end

    subgraph BackendWorkspace["Workspace: @treeline/backend"]
        BackendApp["src/app.ts & src/server.ts"]
        RoutesIndex["src/api/routes/index.ts (mountApiRoutes)"]
        Middleware["src/middleware/* (auth, rate-limit, validation, error)"]
        AuthMod["src/auth/* (Argon2id, JWT rotation, RBAC)"]
        WSMod["src/websocket/* (Server, Rooms, Sessions, Handlers)"]
        Repos["src/repositories/* (Drizzle + In-Memory)"]
        DBSchema["src/db/schema.ts (11 таблиц PostGIS)"]

        BackendApp --> RoutesIndex
        BackendApp --> WSMod
        RoutesIndex --> Middleware
        RoutesIndex --> AuthMod
        RoutesIndex --> Repos
        WSMod --> AuthMod
        WSMod --> Repos
        Repos --> DBSchema
    end

    CoreLayer --> MeshAPI
    CoreLayer -.->|"REST /api/v1 & WSS"| BackendApp
```

---

## 4. Полная схема базы данных (PostgreSQL 16 + PostGIS 3.4)

Источник истины: `backend/schema.sql` и `backend/src/db/schema.ts`.  
Используются расширения: `uuid-ossp`, `postgis` (проекция `WGS 84 / SRID 4326`).  
База данных включает **11 таблиц**, пространственные **GiST-индексы** на всех геометрических столбцах, оптимистическую блокировку версий (`version`) в `teams` и `tracks`, а также декларативное **RANGE-партиционирование по `recorded_at`** для таблицы `telemetry` (партиции `telemetry_2026`, `telemetry_default`).

### 4.1. ER-диаграмма (Entity-Relationship Diagram)

```mermaid
erDiagram
    users {
        uuid id PK
        varchar email UK
        text password_hash
        varchar display_name
        text avatar_url
        varchar phone
        varchar emergency_contact
        varchar role "hiker|guide|rescuer|admin"
        text public_key
        varchar key_fingerprint
        varchar privacy_mode "NORMAL|REDUCED|STEALTH|EMERGENCY"
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    user_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id
        varchar token_hash UK
        varchar device_info
        varchar ip_address
        timestamptz expires_at
        timestamptz revoked_at
        timestamptz created_at
    }

    teams {
        uuid id PK
        varchar name
        varchar callsign
        text description
        varchar location
        varchar distance
        varchar difficulty
        uuid created_by_user_id FK
        uuid admin_id FK
        varchar shared_key_id
        varchar route_id
        varchar start_date
        varchar leader_name
        double safe_radius_meters
        varchar status "PLANNING|ACTIVE|PAUSED|COMPLETED|EMERGENCY"
        integer version "OCC"
        timestamptz created_at
        timestamptz updated_at
    }

    team_members {
        uuid id PK
        uuid team_id FK
        uuid user_id FK
        varchar role "LEADER|GUIDE|MEDIC|MEMBER|RESCUER"
        timestamptz joined_at
    }

    tracks {
        uuid id PK
        uuid team_id FK
        uuid user_id FK
        varchar name
        text description
        varchar location
        varchar difficulty
        varchar distance
        double distance_km
        varchar time
        varchar type
        varchar altitude
        varchar coordinates
        integer estimated_duration_min
        double elevation_gain_m
        double elevation_loss_m
        varchar track_type "PLANNED|RECORDED|RESCUE_SEARCH_CORRIDOR|PATROL"
        jsonb path
        geometry path_geom "LineString 4326 GiST"
        double corridor_width_meters
        boolean is_custom
        boolean is_archived
        timestamptz archived_at
        integer version "OCC"
        timestamptz created_at
        timestamptz updated_at
    }

    waypoints {
        uuid id PK
        uuid track_id FK
        uuid team_id FK
        uuid created_by_user_id FK
        varchar name
        text description
        varchar symbol
        varchar mil_std_2525_code
        double latitude
        double longitude
        double altitude
        geometry geom "Point 4326 GiST"
        integer sequence_order
        boolean is_hazard
        double hazard_radius_meters
        timestamptz created_at
        timestamptz updated_at
    }

    geofences {
        uuid id PK
        uuid team_id FK
        varchar name
        varchar fence_type "SAFETY_BUFFER|EXCLUSION_ZONE|HAZARD_ZONE|SEARCH_SECTOR|CAMP_PERIMETER"
        varchar shape_type "CIRCLE|POLYGON"
        double center_latitude
        double center_longitude
        double radius_meters
        jsonb polygon_coordinates
        geometry geom "Polygon 4326 GiST"
        varchar breach_action "LOG_ONLY|ALERT_USER|ALERT_TEAM|TRIGGER_SOS"
        boolean is_active
        uuid created_by_user_id FK
        timestamptz created_at
        timestamptz updated_at
    }

    emergencies {
        uuid id PK
        varchar sender_id
        varchar sender_name
        uuid team_id FK
        varchar type
        text message
        varchar status "ACTIVE|ACKNOWLEDGED|RESOLVED|CANCELLED"
        double latitude
        double longitude
        double altitude
        double accuracy
        geometry geom "Point 4326 GiST"
        integer battery_level
        jsonb acknowledged_by
        varchar resolved_by
        timestamptz resolved_at
        text notes
        timestamptz created_at
        timestamptz updated_at
    }

    mesh_nodes {
        uuid id PK
        bigint node_num UK
        varchar node_id_str UK
        varchar long_name
        varchar short_name
        varchar hw_model
        varchar mac_address
        text public_key
        uuid user_id FK
        uuid team_id FK
        varchar role
        integer battery_level
        double voltage
        double channel_utilization
        double air_util_tx
        double latitude
        double longitude
        double altitude
        geometry geom "Point 4326 GiST"
        timestamptz last_heard
        timestamptz created_at
        timestamptz updated_at
    }

    telemetry {
        uuid id PK
        timestamptz recorded_at PK "RANGE Partition Key"
        uuid user_id FK
        uuid mesh_node_id FK
        uuid team_id FK
        varchar hiker_id
        double latitude
        double longitude
        double altitude
        double accuracy_m
        double speed_mps
        double heading_deg
        integer battery_level
        varchar transport_type "INTERNET|MESH_LORA|OFFLINE_BUFFER|BLE_GATEWAY"
        varchar privacy_mode
        boolean is_emergency
        jsonb raw_metadata
        geometry geom "Point 4326 GiST"
        timestamptz created_at
    }

    lora_messages {
        uuid id PK
        bigint packet_id
        bigint from_node_id
        bigint to_node_id
        integer channel
        varchar portnum
        integer hop_limit
        integer hop_start
        double rx_snr
        integer rx_rssi
        uuid sender_user_id FK
        uuid team_id FK
        text payload_text
        boolean is_encrypted
        boolean is_emergency
        varchar delivery_status
        timestamptz sent_at
        timestamptz received_at
    }

    users ||--o{ user_tokens : "owns refresh sessions"
    users ||--o{ teams : "creates / administers"
    users ||--o{ team_members : "participates"
    teams ||--o{ team_members : "has members"
    teams ||--o{ tracks : "owns planned tracks"
    users ||--o{ tracks : "authors"
    tracks ||--o{ waypoints : "contains"
    teams ||--o{ waypoints : "scoping"
    users ||--o{ waypoints : "creates"
    teams ||--o{ geofences : "enforces"
    users ||--o{ geofences : "configures"
    teams ||--o{ emergencies : "receives SOS"
    users ||--o{ mesh_nodes : "operates node"
    teams ||--o{ mesh_nodes : "assigns node"
    users ||--o{ telemetry : "emits position"
    mesh_nodes ||--o{ telemetry : "relays position"
    teams ||--o{ telemetry : "tracks group"
    users ||--o{ lora_messages : "sends"
    teams ||--o{ lora_messages : "scopes channel"
```

### 4.2. Индексация, ограничения и партиционирование

| Таблица | Ключи и уникальность | Пространственные и составные индексы | Особые политики |
|---|---|---|---|
| `users` | PK `id`, UNIQUE `email` | `idx_users_email`, `idx_users_role` | `role` и `privacy_mode` ограничены `CHECK` |
| `user_tokens` | PK `id`, UNIQUE `token_hash` | `idx_user_tokens_user_id`, `idx_user_tokens_family_id`, partial `idx_user_tokens_active WHERE revoked_at IS NULL` | `ON DELETE CASCADE`, отзыв по `family_id` при reuse-атаке |
| `teams` | PK `id` | `idx_teams_created_by`, `idx_teams_status` | OCC-версионирование (`version`), `safe_radius_meters DEFAULT 500.0` |
| `team_members` | PK `id`, UNIQUE `(team_id, user_id)` | `uq_team_member` | `ON DELETE CASCADE` на `team_id` и `user_id` |
| `tracks` | PK `id` | `idx_tracks_user`, `idx_tracks_team`, `idx_tracks_archived`, GiST `idx_tracks_path_geom` | `path_geom GEOMETRY(LineString, 4326)`, OCC `version`, мягкое архивирование |
| `waypoints` | PK `id` | `idx_waypoints_track`, `idx_waypoints_team`, GiST `idx_waypoints_geom` | Поддержка тактических символов `mil_std_2525_code` и зон опасности |
| `geofences` | PK `id` | `idx_geofences_team`, GiST `idx_geofences_geom` | Поддержка `CIRCLE` и `POLYGON`, действия `LOG_ONLY`..`TRIGGER_SOS` |
| `emergencies` | PK `id` | `idx_emergencies_status`, `idx_emergencies_team`, GiST `idx_emergencies_geom` | Жизненный цикл `ACTIVE -> ACKNOWLEDGED -> RESOLVED / CANCELLED` |
| `mesh_nodes` | PK `id`, UNIQUE `node_num`, UNIQUE `node_id_str` | `idx_mesh_nodes_node_num`, `idx_mesh_nodes_id_str`, `idx_mesh_nodes_team`, GiST `idx_mesh_nodes_geom` | Телеметрия радиоузлов (`battery_level`, `voltage`, `channel_utilization`) |
| `telemetry` | Composite PK `(id, recorded_at)` | `idx_telemetry_user_time`, `idx_telemetry_team_time`, `idx_telemetry_node_time`, GiST `idx_telemetry_geom` | `PARTITION BY RANGE (recorded_at)` (`telemetry_2026`, `telemetry_default`) |
| `lora_messages` | PK `id` | `idx_lora_messages_from`, `idx_lora_messages_to`, `idx_lora_messages_team`, `idx_lora_messages_received` | Радиометрики (`rx_snr`, `rx_rssi`, `hop_limit`, `hop_start`) |

---

## 5. Контракт API и реального времени

### 5.1. Express REST API v1 (`backend/src/api/routes/index.ts`)
Все маршруты подключаются через единый узкий интерфейс `mountApiRoutes(app, context)`:

- **Health:** `GET /health`, `GET /api/v1/health`
- **Auth (`/api/v1/auth`):** `POST /register`, `POST /login`, `POST /refresh`, `POST /logout`, `GET /me`
- **Teams (`/api/v1/teams`):** `GET /`, `POST /`, `GET /:id`, `PUT /:id`, `DELETE /:id`, `POST /:id/members`, `DELETE /:id/members/:userId`
- **Tracks (`/api/v1/tracks`):** `GET /`, `POST /`, `GET /:id`, `PUT /:id`, `DELETE /:id`, `POST /:id/evaluate`
- **Waypoints (`/api/v1/waypoints`):** `GET /`, `POST /`, `GET /:id`, `DELETE /:id`
- **Geofences (`/api/v1/geofences`):** `GET /`, `POST /`, `GET /:id`, `DELETE /:id`, `POST /:id/check`
- **Telemetry (`/api/v1/telemetry`):** `POST /batch`, `GET /history`
- **Emergency (`/api/v1/emergency`):** `POST /sos`, `GET /active` (алиасы `GET /sos`, `GET /`), `POST /:id/acknowledge`, `POST /:id/resolve`
- **Mesh (`/api/v1/mesh`):** `GET /nodes`, `POST /nodes`, `POST /nodes/heartbeat`, `GET /messages`

### 5.2. Next.js Server Routes (`src/app/api/*`)
- `/api/emergency`, `/api/groups`, `/api/locations`, `/api/profile`, `/api/routes`, `/api/routes/classify`, `/api/navigation/evaluate`, `/api/search-areas`, `/api/genkit/[...flow]`

### 5.3. WebSocket-протокол (`backend/src/websocket/types.ts`)
- **Комнаты (Rooms):** `team:<id>`, `emergency:broadcast`, `mesh:channel:<n>`, `mesh:nodes`, `user:<id>`
- **Входящие фреймы (Client -> Server):** `AUTH`, `SUBSCRIBE`, `UNSUBSCRIBE`, `SEND_MESH_PACKET`, `SEND_CHAT`, `SEND_TELEMETRY`, `SEND_SOS`, `PING`
- **Исходящие фреймы (Server -> Client):** `AUTH_SUCCESS`, `SUBSCRIBED`, `UNSUBSCRIBED`, `MESH_PACKET_RECEIVED`, `TELEMETRY_BROADCAST`, `EMERGENCY_ALERT`, `NODE_STATUS_UPDATE`, `SOS_ACK`, `RATE_LIMIT_EXCEEDED`, `ERROR`, `PONG`

---

## 6. Развертывание (UML Deployment Diagram)

```mermaid
flowchart TB
    subgraph ClientDevice["Устройство пользователя (Desktop / Mobile Browser)"]
        PWA["PWA Bundle (Next.js CSR + SW + IndexedDB)"]
        WebSerial["WebSerial / WebBLE Driver"]
    end

    subgraph DockerHost["Серверный узел (Docker Compose / Railway)"]
        subgraph AppTier["Application Tier"]
            FrontendC["Container: treeline-frontend (Next.js :3000)"]
            BackendC["Container: treeline-backend (Express + WS :4000)"]
        end

        subgraph DataTier["Data & Messaging Tier"]
            PostgresC[("Container: postgis/postgis:16-3.4 (:5432)")]
            MosquittoC["Container: eclipse-mosquitto:2 (:1883, :9001)"]
        end
    end

    subgraph CloudAI["Внешний API"]
        GeminiAPI["Google Generative AI (Gemini 2.5 Flash)"]
    end

    PWA -->|"HTTPS :3000"| FrontendC
    PWA <-->|"HTTPS REST / WSS :4000"| BackendC
    FrontendC -->|"HTTPS"| GeminiAPI
    BackendC -->|"TCP :5432 (Drizzle Pool)"| PostgresC
    BackendC <-->|"TCP :1883 (MQTT)"| MosquittoC
    WebSerial -.->|"LoRa Hardware Link"| MosquittoC
```

---

## 7. Контроль качества, архитектура и верификация

### 7.1. Архитектурный гейт `deslop-please`
В проекте действует обязательная проверка качества модульной структуры (`npm run deslop`), запускающая официальный бинарник `deslop-please` как в режиме рабочих пространств (`backend/`, `packages/lora-mesh/`), так и в изолированном режиме для `src/`.

Контролируются следующие классы дефектов (текущее значение по всем категориям — **0**):
- `module-cycle` — отсутствие циклических зависимостей;
- `tangle` — отсутствие взаимных зависимостей родительских и дочерних модулей;
- `field-leak` — отсутствие утечек внутренних структур данных через публичные API;
- `shallow-module` — отсутствие «мелких» прокси-модулей без инкапсуляции;
- `wide-directory` и `long-file` — сбалансированная декомпозиция директорий и файлов.

### 7.2. Матрица автоматизированного тестирования (457 тестов)

| Пакет / Контур | Инструмент | Сьюты | Тесты | Охват |
|---|---|---:|---:|---|
| Frontend (`src/`) | Vitest + RTL + JSDOM | 16 | 145 | E2EE, Anti-Replay, LocationFilter, RBAC, ViewRegistry, Fault Tolerance, Profile Validation, Terrain Physics, GPX, Deslop Gate |
| Backend (`backend/`) | Vitest + Supertest | 18 | 124 | DDL/PostGIS, Geo math, Argon2id, JWT rotation, RBAC, Rate limiter, все 8 REST-групп, 4 WebSocket-сьюта |
| LoRa Mesh (`packages/lora-mesh/`) | Vitest | 4 | 47 | Бинарные кодеки, Protobuf, AES-CTR/PSK, Flooding routing, WebSerial `0x94 0xC3` FSM |
| End-to-End (`tests/e2e/`) | Standalone E2E Runner | 1 | 141 | Полные сквозные сценарии: Auth, Teams, Tracks, Geofences, Telemetry, SOS, Mesh, Offline Recovery |
| **Итого** | | **39** | **457** | **100% PASSED** |
