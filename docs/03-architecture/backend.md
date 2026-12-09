# Архитектура бэкенда, базы данных и API

**Статус документа:** `CURRENT`  
**Категория:** Архитектура (`03-architecture`)  
**Версия:** `0.6.0` (Self-Hosted Express + Drizzle ORM + PostgreSQL 16 + PostGIS 3.4 + WebSocket + MQTT)

---

## 1. Обзор серверной архитектуры

Серверная часть Treeline Tracker состоит из двух независимых контуров:
1. **Основной бэкенд (`@treeline/backend`, порт `4000`):** сервер на базе Express 4.21 и `ws` 8.18, обеспечивающий персистентное хранение в PostgreSQL 16 + PostGIS 3.4, аутентификацию JWT с ротацией токенов, RBAC, геопространственные вычисления, ретрансляцию телеметрии и координацию LoRa Mesh.
2. **Серверные маршруты Next.js (`src/app/api/*`, порт `3000`):** BFF-прокси, локальные эндпоинты классификации маршрутов и интеграция с **Google Genkit + Gemini 2.5 Flash** для SAR-анализа зон поиска.

Все зависимости бэкенда работают поверх единой точки инициализации `backend/src/app.ts` и единого регистратора маршрутов `mountApiRoutes()` в `backend/src/api/routes/index.ts`, что исключает утечку внутренних роутеров и гарантирует прохождение архитектурного контроля `deslop-please`.

```mermaid
flowchart LR
    Client["Client (REST / WSS)"] --> Helmet["Helmet + CORS + JSON Parser"]
    Helmet --> RateLimit["Sliding Window Rate Limiter"]
    RateLimit --> Router["mountApiRoutes (backend/src/api/routes/index.ts)"]
    Router --> AuthMW["JWT Verify + RBAC Middleware"]
    AuthMW --> ZodMW["Zod Schema Validation"]
    ZodMW --> Repos["Repository Layer (Drizzle / In-Memory)"]
    Repos --> PG[("PostgreSQL 16 + PostGIS 3.4")]

    Client <--> WS["WebSocketServer (/ws)"]
    WS --> WSSessions["Session & Room Registry"]
    WS --> WSRate["WS Token Bucket Limiter"]
    WS --> Repos
    WS <--> MQTT["Eclipse Mosquitto MQTT"]
```

---

## 2. Репозиторный слой и режимы работы

Бэкенд реализует единые доменные контракты репозиториев (`backend/src/repositories/`) в двух взаимозаменяемых реализациях:
- **Drizzle PostgreSQL/PostGIS (`Drizzle*Repository`):** продакшен-реализация поверх пула `pg` и схемы `backend/src/db/schema.ts` с использованием пространственных функций PostGIS (`ST_SetSRID`, `ST_MakePoint`, `ST_DWithin`, `ST_Contains`).
- **In-Memory (`InMemory*Repository`):** детерминированная реализация в памяти для быстрых интеграционных тестов и автономного запуска без внешней БД.

Выбор провайдера выполняется автоматически при старте приложения в зависимости от наличия `DATABASE_URL`.

---

## 3. Схема базы данных PostgreSQL 16 + PostGIS 3.4 (11 таблиц)

Схема описана декларативно в `backend/schema.sql` (DDL) и `backend/src/db/schema.ts` (Drizzle ORM). Активированы расширения `uuid-ossp` и `postgis`, система координат всех геометрий — **WGS 84 (`SRID 4326`)**.

### 3.1. Полная ER-диаграмма базы данных

```mermaid
erDiagram
    users ||--o{ user_tokens : "user_id (CASCADE)"
    users ||--o{ teams : "created_by_user_id (RESTRICT) / admin_id (SET NULL)"
    users ||--o{ team_members : "user_id (CASCADE)"
    teams ||--o{ team_members : "team_id (CASCADE)"
    teams ||--o{ tracks : "team_id (SET NULL)"
    users ||--o{ tracks : "user_id (RESTRICT)"
    tracks ||--o{ waypoints : "track_id (CASCADE)"
    teams ||--o{ waypoints : "team_id (CASCADE)"
    users ||--o{ waypoints : "created_by_user_id (SET NULL)"
    teams ||--o{ geofences : "team_id (CASCADE)"
    users ||--o{ geofences : "created_by_user_id (SET NULL)"
    teams ||--o{ emergencies : "team_id (SET NULL)"
    users ||--o{ mesh_nodes : "user_id (SET NULL)"
    teams ||--o{ mesh_nodes : "team_id (SET NULL)"
    users ||--o{ telemetry : "user_id (SET NULL)"
    mesh_nodes ||--o{ telemetry : "mesh_node_id (SET NULL)"
    teams ||--o{ telemetry : "team_id (SET NULL)"
    users ||--o{ lora_messages : "sender_user_id (SET NULL)"
    teams ||--o{ lora_messages : "team_id (SET NULL)"

    users {
        uuid id PK
        varchar email UK
        text password_hash
        varchar display_name
        text avatar_url
        varchar phone
        varchar emergency_contact
        varchar role
        text public_key
        varchar key_fingerprint
        varchar privacy_mode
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
        varchar status
        integer version
        timestamptz created_at
        timestamptz updated_at
    }

    team_members {
        uuid id PK
        uuid team_id FK
        uuid user_id FK
        varchar role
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
        varchar track_type
        jsonb path
        geometry path_geom
        double corridor_width_meters
        boolean is_custom
        boolean is_archived
        timestamptz archived_at
        integer version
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
        geometry geom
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
        varchar fence_type
        varchar shape_type
        double center_latitude
        double center_longitude
        double radius_meters
        jsonb polygon_coordinates
        geometry geom
        varchar breach_action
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
        varchar status
        double latitude
        double longitude
        double altitude
        double accuracy
        geometry geom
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
        geometry geom
        timestamptz last_heard
        timestamptz created_at
        timestamptz updated_at
    }

    telemetry {
        uuid id PK
        timestamptz recorded_at PK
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
        varchar transport_type
        varchar privacy_mode
        boolean is_emergency
        jsonb raw_metadata
        geometry geom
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
```

### 3.2. Спецификация таблиц и геоиндексов

1. **`users`** — учетные записи пользователей, хеши паролей Argon2id, публичный ключ Ed25519 (`public_key`, `key_fingerprint`), роль (`hiker`, `guide`, `rescuer`, `admin`) и режим приватности (`NORMAL`, `REDUCED`, `STEALTH`, `EMERGENCY`). Индексы: `idx_users_email`, `idx_users_role`.
2. **`user_tokens`** — хранилище хешей Refresh-токенов (SHA-256) с группировкой по `family_id`. При попытке повторного использования отозванного токена отзывается все семейство сессии. Индексы: `idx_user_tokens_user_id`, `idx_user_tokens_family_id`, `idx_user_tokens_hash`, частичный `idx_user_tokens_active WHERE revoked_at IS NULL`.
3. **`teams`** — экспедиционные и спасательные группы. Поддерживают оптимистическую блокировку версий (`version`), радиус безопасности (`safe_radius_meters`, по умолчанию `500.0`), идентификатор группового E2EE-ключа (`shared_key_id`) и статус (`PLANNING`, `ACTIVE`, `PAUSED`, `COMPLETED`, `EMERGENCY`).
4. **`team_members`** — связь многие-ко-многим между `teams` и `users` с ролью внутри отряда (`LEADER`, `GUIDE`, `MEDIC`, `MEMBER`, `RESCUER`) и ограничением уникальности `uq_team_member (team_id, user_id)`.
5. **`tracks`** — запланированные, записанные и поисковые маршруты (`PLANNED`, `RECORDED`, `RESCUE_SEARCH_CORRIDOR`, `PATROL`). Геометрия хранится одновременно в `path` (JSONB) и в PostGIS `path_geom GEOMETRY(LineString, 4326)` с GiST-индексом `idx_tracks_path_geom`. Поддерживается `corridor_width_meters`, `version` (OCC) и мягкое архивирование (`is_archived`, `archived_at`).
6. **`waypoints`** — путевые точки, стоянки, источники воды и опасные участки (`is_hazard`, `hazard_radius_meters`), включая тактические коды `mil_std_2525_code` и геометрию `geom GEOMETRY(Point, 4326)` (GiST `idx_waypoints_geom`).
7. **`geofences`** — круговые (`CIRCLE`) и полигональные (`POLYGON`) геозоны типов `SAFETY_BUFFER`, `EXCLUSION_ZONE`, `HAZARD_ZONE`, `SEARCH_SECTOR`, `CAMP_PERIMETER` с политикой реакции `breach_action` (`LOG_ONLY`, `ALERT_USER`, `ALERT_TEAM`, `TRIGGER_SOS`) и GiST-индексом `idx_geofences_geom`.
8. **`emergencies`** — активные и архивные инциденты SOS (`ACTIVE`, `ACKNOWLEDGED`, `RESOLVED`, `CANCELLED`), координаты, точность, заряд батареи, журнал подтверждений `acknowledged_by` (JSONB) и GiST-индекс `idx_emergencies_geom`.
9. **`mesh_nodes`** — реестр физических и виртуальных радиоузлов LoRa (`node_num`, `node_id_str`, `hw_model`, `mac_address`, `role`), телеметрия питания и эфира (`battery_level`, `voltage`, `channel_utilization`, `air_util_tx`), координаты и GiST-индекс `idx_mesh_nodes_geom`.
10. **`telemetry`** — высоконагруженная таблица координат, **партиционированная по диапазонам времени (`PARTITION BY RANGE (recorded_at)`)** с составным первичным ключом `(id, recorded_at)` и партициями `telemetry_2026` и `telemetry_default`. Индексы: `idx_telemetry_user_time`, `idx_telemetry_team_time`, `idx_telemetry_node_time`, GiST `idx_telemetry_geom`.
11. **`lora_messages`** — журнал радиопакетов LoRa/MQTT (`packet_id`, `from_node_id`, `to_node_id`, `channel`, `portnum`, `hop_limit`, `hop_start`, `rx_snr`, `rx_rssi`, `is_encrypted`, `is_emergency`, `delivery_status`).

---

## 4. Спецификация REST API v1 (`@treeline/backend`)

### 4.1. Служебные маршруты и аутентификация
| Метод | Путь | Доступ | Назначение |
|---|---|---|---|
| `GET` | `/health`, `/api/v1/health` | Public | Проверка доступности сервиса и БД |
| `POST` | `/api/v1/auth/register` | Public | Регистрация пользователя (Argon2id + выдача пары JWT) |
| `POST` | `/api/v1/auth/login` | Public | Аутентификация и создание семейства Refresh-токенов |
| `POST` | `/api/v1/auth/refresh` | Public (Refresh Token) | Ротация пары токенов с защитой от replay/reuse |
| `POST` | `/api/v1/auth/logout` | Authenticated | Отзыв текущего Refresh-токена / семейства сессии |
| `GET` | `/api/v1/auth/me` | Authenticated | Получение профиля текущего авторизованного пользователя |

### 4.2. Группы, маршруты, путевые точки и геозоны
| Метод | Путь | Доступ | Назначение |
|---|---|---|---|
| `GET` | `/api/v1/teams` | Authenticated | Список экспедиционных групп |
| `POST` | `/api/v1/teams` | `guide`, `rescuer`, `admin` | Создание группы и назначение лидера |
| `GET` | `/api/v1/teams/:id` | Authenticated | Детали группы и список участников |
| `PUT` | `/api/v1/teams/:id` | `guide`, `rescuer`, `admin` | Обновление группы с проверкой OCC `version` |
| `DELETE` | `/api/v1/teams/:id` | `guide`, `admin` | Удаление группы |
| `POST` | `/api/v1/teams/:id/members` | `guide`, `rescuer`, `admin` | Добавление участника в группу |
| `DELETE` | `/api/v1/teams/:id/members/:userId` | `guide`, `rescuer`, `admin` | Исключение участника из группы |
| `GET` | `/api/v1/tracks` | Authenticated | Список маршрутов (фильтрация по `teamId`, архиву) |
| `POST` | `/api/v1/tracks` | Authenticated | Создание маршрута с построением `LineString` |
| `GET` | `/api/v1/tracks/:id` | Authenticated | Получение маршрута и его путевых точек |
| `PUT` | `/api/v1/tracks/:id` | Authenticated | Обновление маршрута с OCC-проверкой |
| `DELETE` | `/api/v1/tracks/:id` | Authenticated | Архивирование / удаление маршрута |
| `POST` | `/api/v1/tracks/:id/evaluate` | Authenticated | Оценка отклонения текущей точки от коридора трека |
| `GET` | `/api/v1/waypoints` | Authenticated | Список путевых точек |
| `POST` | `/api/v1/waypoints` | Authenticated | Создание путевой точки / маркера опасности |
| `GET` | `/api/v1/waypoints/:id` | Authenticated | Получение путевой точки |
| `DELETE` | `/api/v1/waypoints/:id` | Authenticated | Удаление путевой точки |
| `GET` | `/api/v1/geofences` | Authenticated | Список геозон |
| `POST` | `/api/v1/geofences` | `guide`, `rescuer`, `admin` | Создание круговой или полигональной геозоны |
| `GET` | `/api/v1/geofences/:id` | Authenticated | Детали геозоны |
| `DELETE` | `/api/v1/geofences/:id` | `guide`, `rescuer`, `admin` | Удаление геозоны |
| `POST` | `/api/v1/geofences/:id/check` | Authenticated | Проверка вхождения / нарушения геозоны |

### 4.3. Телеметрия, SOS и LoRa Mesh
| Метод | Путь | Доступ | Назначение |
|---|---|---|---|
| `POST` | `/api/v1/telemetry/batch` | Authenticated | Пакетный прием точек телеметрии (включая выгрузку из `OfflineQueue`) |
| `GET` | `/api/v1/telemetry/history` | Authenticated | Выборка истории трека по пользователю / группе / интервалу |
| `POST` | `/api/v1/emergency/sos` | Authenticated | Регистрация сигнала бедствия SOS и немедленный WS-бродкаст |
| `GET` | `/api/v1/emergency/active` | Authenticated | Список активных инцидентов SOS (алиасы `GET /sos`, `GET /`) |
| `POST` | `/api/v1/emergency/:id/acknowledge` | `guide`, `rescuer`, `admin` | Подтверждение принятия сигнала спасателем |
| `POST` | `/api/v1/emergency/:id/resolve` | `rescuer`, `admin` | Закрытие инцидента с заметкой |
| `GET` | `/api/v1/mesh/nodes` | Authenticated | Список зарегистрированных LoRa-узлов |
| `POST` | `/api/v1/mesh/nodes` | Authenticated | Регистрация / обновление карточки LoRa-узла |
| `POST` | `/api/v1/mesh/nodes/heartbeat` | Authenticated | Прием heartbeat-телеметрии радиоузла |
| `GET` | `/api/v1/mesh/messages` | Authenticated | История сообщений и пакетов LoRa Mesh |

### 4.4. Next.js Server Routes (`src/app/api/*`)
| Путь | Назначение |
|---|---|
| `/api/emergency` | Прокси/локальная обработка инцидентов SOS с валидацией и rate-limiting |
| `/api/groups` | Операции с экспедиционными группами |
| `/api/locations` | Прием и выдача обновлений геопозиции |
| `/api/navigation/evaluate` | Серверная оценка отклонения от трека и навигационных метрик |
| `/api/profile` | Чтение и обновление профиля пользователя и ключей |
| `/api/routes` | CRUD маршрутов на стороне фронтенд-сервера |
| `/api/routes/classify` | Автоматическая классификация сложности маршрута по рельефу |
| `/api/search-areas` | Генерация вероятных секторов поиска пропавшего (SAR) |
| `/api/genkit/[...flow]` | Исполнение потоков Google Genkit (Gemini 2.5 Flash) |

---

## 5. Протокол реального времени WebSocket (`backend/src/websocket/`)

Сервер WebSocket поддерживает аутентификацию через первый фрейм `AUTH` (JWT), изоляцию подписок по комнатам, контроль частоты сообщений (`rate-limiter.ts`) и heartbeat (`PING`/`PONG`).

### 5.1. Комнаты подписки (`RoomId`)
- `team:<teamId>` — телеметрия, чат и события конкретной группы;
- `emergency:broadcast` — глобальный канал оповещений SOS для спасателей и координаторов;
- `mesh:channel:<channelIndex>` — ретрансляция пакетов определенного радиоканала LoRa;
- `mesh:nodes` — обновления статусов и заряда радиоузлов;
- `user:<userId>` — персональные системные уведомления и подтверждения.

### 5.2. Контракт фреймов (`backend/src/websocket/types.ts`)
- **Входящие (`InboundWsFrame`):** `AUTH`, `SUBSCRIBE`, `UNSUBSCRIBE`, `SEND_MESH_PACKET`, `SEND_CHAT`, `SEND_TELEMETRY`, `SEND_SOS`, `PING`.
- **Исходящие (`OutboundWsFrame`):** `AUTH_SUCCESS`, `SUBSCRIBED`, `UNSUBSCRIBED`, `MESH_PACKET_RECEIVED`, `TELEMETRY_BROADCAST`, `EMERGENCY_ALERT`, `NODE_STATUS_UPDATE`, `SOS_ACK`, `RATE_LIMIT_EXCEEDED`, `ERROR`, `PONG`.

### 5.3. UML Sequence-диаграмма WebSocket-сессии и SOS-вещания

```mermaid
sequenceDiagram
    participant Hiker as Клиент туриста
    participant WS as Backend WebSocketServer
    participant DB as PostgreSQL / PostGIS
    participant Rescuer as Клиент спасателя

    Hiker->>WS: connect /ws
    Hiker->>WS: { type: "AUTH", token: "<JWT>" }
    WS->>WS: verifyAccessToken() + createSession()
    WS-->>Hiker: { type: "AUTH_SUCCESS", userId, role }
    Hiker->>WS: { type: "SUBSCRIBE", rooms: ["team:t1", "emergency:broadcast"] }
    WS-->>Hiker: { type: "SUBSCRIBED", rooms: ["team:t1", "emergency:broadcast"] }

    Rescuer->>WS: { type: "SUBSCRIBE", rooms: ["emergency:broadcast"] }

    Hiker->>WS: { type: "SEND_SOS", lat, lng, altitude, batteryLevel, message }
    WS->>DB: INSERT INTO emergencies (status='ACTIVE', geom=ST_Point(lng, lat))
    WS-->>Hiker: { type: "SOS_ACK", emergencyId, status: "ACTIVE" }
    WS-->>Rescuer: { type: "EMERGENCY_ALERT", emergencyId, sender, coords, batteryLevel }
```

---

## 6. Инфраструктура Docker Compose (`docker-compose.yml`)

| Сервис | Образ / Сборка | Порты | Зависимости и проверки |
|---|---|---|---|
| `postgres` | `postgis/postgis:16-3.4-alpine` | `5432:5432` | Монтирует `backend/schema.sql`, `pg_isready` healthcheck |
| `mosquitto` | `eclipse-mosquitto:2` | `1883:1883`, `9001:9001` | Монтирует `infra/mosquitto/mosquitto.conf` |
| `backend` | `./backend/Dockerfile` | `4000:4000` | Зависит от `postgres` (`service_healthy`) и `mosquitto` |
| `frontend` | `./Dockerfile` | `3000:3000` | Зависит от `backend`, проксирует API и WS |
