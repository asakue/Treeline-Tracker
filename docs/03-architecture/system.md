# Системная архитектура и UML-спецификация (System Architecture)

**Статус документа:** `CURRENT`  
**Категория:** Архитектура (`03-architecture`)  
**Версия:** `0.6.0`

---

## 1. Архитектурная модель

Treeline Tracker построен на принципах **Hexagonal / Clean Architecture** в ядре (`src/core/`), **Feature-Sliced Design (FSD)** в пользовательском интерфейсе (`src/views/`, `src/features/`, `src/entities/`, `src/shared/`), модульного монолита на бэкенде (`backend/src/`) и независимого радио-пакета (`packages/lora-mesh/`).

Ключевые инварианты архитектуры:
- Доменный и криптографический слой `src/core/` не зависит от React, Next.js или конкретных UI-библиотек.
- Вся работа с данными инкапсулирована за интерфейсами репозиториев (`REST`, `Drizzle/PostGIS`, `In-Memory`).
- Зависимости между модулями ацикличны и верифицируются инструментом `deslop-please` (`npm run deslop` -> 0 ошибок).

---

## 2. Контекстная диаграмма (C4 Level 1 — System Context)

```mermaid
flowchart TB
    Hiker["Турист (hiker)"]
    Guide["Гид / Лидер (guide)"]
    Rescuer["Спасатель SAR (rescuer)"]
    Admin["Администратор (admin)"]

    System["Treeline Tracker Platform (PWA + Express/PostGIS + LoRa Mesh)"]

    OSM["OpenStreetMap / OpenTopoMap (Картографические тайлы)"]
    Gemini["Google Gemini 2.5 Flash (Genkit SAR Analytics)"]
    LoRaHW["LoRa Mesh Transceiver (Meshtastic / MeshCore)"]

    Hiker -->|"Навигация, чат E2EE, SOS"| System
    Guide -->|"Планирование маршрутов, геозоны, контроль отряда"| System
    Rescuer -->|"Мониторинг SOS, зоны поиска SAR, закрытие инцидентов"| System
    Admin -->|"Управление ролями, аудит, симуляция отказов"| System

    System -->|"Загрузка и кэширование тайлов"| OSM
    System -->|"Генерация секторов поиска"| Gemini
    System <-->|"WebSerial / WebBLE / MQTT"| LoRaHW
```

---

## 3. Диаграмма классов доменного ядра и сервисов (UML Class Diagram)

```mermaid
classDiagram
    direction TB

    class TransportManager {
        -transports: ITransport[]
        -offlineQueue: OfflineQueue
        -chaos: ChaosSimulator
        -activeChannel: TransportType
        +send(packet: SecurePacket): Promise~DeliveryResult~
        +flushOfflineQueue(): Promise~number~
        +getActiveTransport(): TransportType
        +setMode(mode: TransportMode): void
    }

    class ITransport {
        <<interface>>
        +type: TransportType
        +isAvailable(): boolean
        +send(packet: SecurePacket): Promise~DeliveryResult~
        +subscribe(handler: PacketHandler): UnsubscribeFn
    }

    class InternetTransport {
        +type: TransportType
        +isAvailable(): boolean
        +send(packet: SecurePacket): Promise~DeliveryResult~
    }

    class MeshTransport {
        -engine: MeshEngine
        +type: TransportType
        +isAvailable(): boolean
        +send(packet: SecurePacket): Promise~DeliveryResult~
    }

    class OfflineQueue {
        -dbName: string
        +enqueue(packet: SecurePacket, priority: Priority): Promise~void~
        +dequeueBatch(limit: number): Promise~SecurePacket[]~
        +ack(packetId: string): Promise~void~
        +size(): Promise~number~
    }

    class CryptoService {
        +generateKeyPair(): Promise~Ed25519KeyPair~
        +generateGroupKey(): Promise~CryptoKey~
        +encryptPayload(data: Uint8Array, key: CryptoKey): Promise~EncryptedPayload~
        +decryptPayload(payload: EncryptedPayload, key: CryptoKey): Promise~Uint8Array~
        +sign(data: Uint8Array, privateKey: CryptoKey): Promise~string~
        +verify(data: Uint8Array, signature: string, publicKey: CryptoKey): Promise~boolean~
    }

    class ReplayProtection {
        -windowMs: number
        -seenIds: Map~string, number~
        -lastSeqBySender: Map~string, number~
        +validate(packetId: string, senderId: string, seq: number, ts: number): boolean
        +pruneExpired(now: number): void
    }

    class LocationFilter {
        -deadbandMeters: number
        -throttleMs: number
        +shouldTransmit(prev: GeoPoint, next: GeoPoint, battery: number, isEmergency: boolean): boolean
        +applyPrivacy(point: GeoPoint, mode: PrivacyMode, isEmergency: boolean): GeoPoint
        +evaluateGeofence(point: GeoPoint, center: GeoPoint, radiusMeters: number): GeofenceStatus
    }

    class MeshEngine {
        -router: FloodingRouter
        -transports: IMeshTransport[]
        -codec: PacketCodec
        +connect(transport: IMeshTransport): Promise~void~
        +sendText(text: string, channel: number): Promise~void~
        +sendPosition(lat: number, lng: number, alt: number): Promise~void~
        +onPacket(listener: MeshListener): UnsubscribeFn
    }

    class RestRepositoryClient {
        -baseUrl: string
        -tokenProvider: TokenProvider
        +getTeams(): Promise~Team[]~
        +getTracks(): Promise~Track[]~
        +sendTelemetryBatch(points: TelemetryPoint[]): Promise~void~
        +triggerSos(payload: SosRequest): Promise~EmergencyRecord~
    }

    class BackendWebSocketServer {
        -sessions: SessionManager
        -rooms: RoomManager
        -rateLimiter: WsRateLimiter
        +handleConnection(ws: WebSocket): void
        +broadcastToRoom(roomId: string, frame: OutboundWsFrame): void
    }

    class DrizzleRepositories {
        -db: DrizzlePgDatabase
        +users: UserRepository
        +teams: TeamRepository
        +tracks: TrackRepository
        +geofences: GeofenceRepository
        +emergencies: EmergencyRepository
        +telemetry: TelemetryRepository
        +mesh: MeshRepository
    }

    TransportManager *-- OfflineQueue : persists unsent packets
    TransportManager o-- ITransport : manages failover
    ITransport <|.. InternetTransport
    ITransport <|.. MeshTransport
    MeshTransport --> MeshEngine : delegates radio I/O
    TransportManager ..> CryptoService : encrypts and signs
    TransportManager ..> ReplayProtection : validates inbound
    LocationFilter ..> TransportManager : produces filtered updates
    InternetTransport --> RestRepositoryClient : HTTP REST v1
    RestRepositoryClient ..> DrizzleRepositories : via Express API
    BackendWebSocketServer --> DrizzleRepositories : reads and persists
```

---

## 4. Диаграмма компонентов (UML Component Diagram)

```mermaid
flowchart TB
    subgraph Presentation["Presentation Layer (Next.js App Router + FSD)"]
        Shell["App Shell & Responsive Navigation"]
        ViewRegistry["ViewRegistry (Lazy Views + ViewErrorBoundary)"]
        FeatureUI["Feature Modules (Map, Auth, Expedition, Routing, Profile, SAR)"]
    end

    subgraph DomainCore["Domain & Core Services (src/core)"]
        LocationMod["Location & Geofence Engine"]
        SecurityMod["E2EE Crypto, Identity, RBAC, AuditLogger"]
        TransportMod["TransportManager, OfflineQueue, ChaosSimulator"]
        RepoMod["REST Repositories & Local State"]
    end

    subgraph RadioPkg["@treeline/lora-mesh"]
        MeshCore["MeshEngine + FloodingRouter + Dedup Cache"]
        RadioIO["WebSerial FSM / WebBLE / MQTT / Mock"]
    end

    subgraph BackendSrv["@treeline/backend (Express + WS)"]
        ApiMount["mountApiRoutes (/api/v1/*)"]
        AuthSrv["Argon2id + JWT Rotation + RBAC"]
        WsSrv["WebSocket Rooms & Handlers"]
        DbLayer["Drizzle ORM + PostGIS (11 tables)"]
    end

    Shell --> ViewRegistry --> FeatureUI
    FeatureUI --> LocationMod & SecurityMod & TransportMod & RepoMod
    TransportMod --> MeshCore --> RadioIO
    RepoMod & TransportMod -->|"HTTPS / WSS"| ApiMount & WsSrv
    ApiMount & WsSrv --> AuthSrv --> DbLayer
```

---

## 5. Диаграмма состояний экспедиции (UML State Machine Diagram)

```mermaid
stateDiagram-v2
    [*] --> PLANNING : Создание группы и маршрута

    PLANNING --> ACTIVE : Старт экспедиции (guide / admin)
    ACTIVE --> PAUSED : Привал / временная остановка
    PAUSED --> ACTIVE : Возобновление движения

    ACTIVE --> DEGRADED : Потеря интернета (переход на LoRa / OfflineQueue)
    DEGRADED --> ACTIVE : Восстановление связи и синхронизация очереди

    ACTIVE --> EMERGENCY : Сигнал SOS или критическое нарушение геозоны
    DEGRADED --> EMERGENCY : SOS через LoRa Mesh / приоритетную очередь
    PAUSED --> EMERGENCY : Активация SOS на стоянке

    EMERGENCY --> ACKNOWLEDGED : Подтверждение принятия спасателем (rescuer)
    ACKNOWLEDGED --> ACTIVE : Инцидент разрешен, группа продолжает маршрут
    ACKNOWLEDGED --> COMPLETED : Эвакуация завершена

    ACTIVE --> COMPLETED : Финиш маршрута и архивация трека
    PAUSED --> COMPLETED : Досрочное завершение экспедиции
    COMPLETED --> [*]
```

---

## 6. Инварианты отказоустойчивости и изоляции сбоев

1. **Изоляция ошибок UI:** каждый экран, зарегистрированный в `src/views/navigation/view-registry.ts`, оборачивается в `ViewErrorBoundary` (`src/shared/ui/feedback/view-error-boundary.tsx`), что позволяет восстановить работу отдельной вкладки без перезагрузки всей карты или потери активной телеметрии.
2. **Адаптивность и защита от переполнения:** боковое навигационное меню спроектировано без вертикальной прокрутки с компактным распределением элементов и безопасными отступами, исключающими наложение иконок и контролов карты.
3. **Оптимистическая блокировка версий (OCC):** сущности `teams` и `tracks` версионируются полем `version`; конфликт параллельного редактирования возвращает `409 Conflict` вместо тихой перезаписи данных.
4. **Двухуровневое хранилище очереди:** `OfflineQueue` использует IndexedDB (`treeline_tracker_db`), а при ограничении квот или приватном режиме браузера автоматически переключается на `localStorage` fallback.
5. **Чистая модульность (`deslop-please`):** публичные границы пакетов и директорий проверяются в автоматическом тесте `src/test/deslop-architecture.test.ts` и скриптом `npm run deslop`.
