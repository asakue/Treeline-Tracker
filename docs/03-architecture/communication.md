# Транспортный стек, отказоустойчивость и LoRa Mesh

**Статус документа:** `CURRENT`  
**Категория:** Архитектура (`03-architecture`)  
**Версия:** `0.6.0` (`src/core/transport/` + `@treeline/lora-mesh`)

---

## 1. Каскадная модель доставки (Transport Failover)

Для работы в горной местности, где сотовая связь нестабильна или полностью отсутствует, Treeline Tracker использует трехуровневый каскадный транспорт под управлением `TransportManager` (`src/core/transport/transport-manager.ts`).

| Приоритет | Канал | Реализация | Типичная задержка | Условия активации |
|---:|---|---|---|---|
| 1 | **Internet (REST / WSS)** | `InternetTransport` -> Express API v1 / WebSocket | 50–300 мс | Наличие стабильного HTTP/WS соединения |
| 2 | **LoRa Mesh** | `MeshTransport` -> `@treeline/lora-mesh` (WebSerial / WebBLE / MQTT / Mock) | 0.5–5 с | Разрыв интернета при наличии радиоузла или MQTT-шлюза |
| 3 | **Store-and-Forward** | `OfflineQueue` (IndexedDB `treeline_tracker_db` + `localStorage` fallback) | Отложенная | Полное отсутствие всех каналов связи |

### UML State Machine: Конечный автомат выбора транспорта

```mermaid
stateDiagram-v2
    [*] --> ONLINE_INTERNET : Соединение доступно

    ONLINE_INTERNET --> LORA_MESH_ACTIVE : Таймаут / обрыв REST или WS (< 500 мс)
    ONLINE_INTERNET --> OFFLINE_BUFFERED : Обрыв интернета и нет LoRa-узла

    LORA_MESH_ACTIVE --> ONLINE_INTERNET : Восстановление интернета + flush OfflineQueue
    LORA_MESH_ACTIVE --> OFFLINE_BUFFERED : Потеря радиоканала / разрыв Serial/BLE

    OFFLINE_BUFFERED --> LORA_MESH_ACTIVE : Подключение LoRa-узла (приоритетная отправка SOS)
    OFFLINE_BUFFERED --> ONLINE_INTERNET : Восстановление интернета (пакетная выгрузка /telemetry/batch)
```

---

## 2. Очередь Store-and-Forward (`OfflineQueue`)

Реализация в `src/core/transport/offline-queue.ts` обеспечивает сохранность пакетов при закрытии вкладки, перезагрузке устройства и длительном отсутствии сети:
- **Хранилище:** IndexedDB (`treeline_tracker_db`) с автоматическим переключением на `localStorage` в приватных режимах браузера или при отказе IDB.
- **Приоритезация:** пакеты извлекаются строго по приоритету:
  1. `CRITICAL` — экстренные сигналы `EMERGENCY_SOS` (выгружаются первыми, не вытесняются при переполнении буфера);
  2. `HIGH` — групповой E2EE-чат и подтверждения статуса;
  3. `NORMAL` — регулярные точки телеметрии.
- **Синхронизация:** при возвращении канала `TransportManager` выгружает накопленные пакеты батчами (`POST /api/v1/telemetry/batch` и `POST /api/v1/emergency/sos`) с фиксацией события в `AuditLogger`.

---

## 3. Пакет `@treeline/lora-mesh`

Изоморфный TypeScript-пакет в `packages/lora-mesh/` инкапсулирует работу с радиосетями **Meshtastic** и **MeshCore**:
- **`src/mesh-engine.ts`** — единый фасад управления соединениями, кодированием и маршрутизацией пакетов;
- **`src/codec/` & `src/protobuf/`** — сериализация/десериализация бинарных радиопакетов и Protobuf-структур (позиция, текст, телеметрия узла, маршрут);
- **`src/crypto/`** — канальное шифрование радиоэфира (AES-CTR / PSK);
- **`src/routing/`** — управляемый flooding-маршрутизатор (`hop_limit`, `hop_start`) с кэшем дедупликации по `(from_node_id, packet_id)`;
- **`src/transports/`** — драйверы физических и сетевых интерфейсов:
  - `WebSerialTransport` (USB Serial API для ESP32 / nRF52);
  - `WebBleTransport` (Web Bluetooth GATT);
  - `MqttTransport` (шлюз через Eclipse Mosquitto `msh/#`);
  - `MockMeshTransport` (детерминированный симулятор радиосети для тестов и Chaos-сценариев).

### UML State Machine: Кадрирование WebSerial (`0x94 0xC3`)

Физический поток байтов по USB Serial разбирается конечным автоматом кадрирования протокола Meshtastic (`0x94 0xC3` + 2 байта длины big-endian + полезная нагрузка Protobuf):

```mermaid
stateDiagram-v2
    [*] --> WAIT_START1
    WAIT_START1 --> WAIT_START2 : byte == 0x94
    WAIT_START1 --> WAIT_START1 : byte != 0x94

    WAIT_START2 --> READ_LEN_MSB : byte == 0xC3
    WAIT_START2 --> WAIT_START2 : byte == 0x94
    WAIT_START2 --> WAIT_START1 : other byte

    READ_LEN_MSB --> READ_LEN_LSB : store msb
    READ_LEN_LSB --> READ_PAYLOAD : length in 1..512
    READ_LEN_LSB --> WAIT_START1 : length == 0 or length > 512 (frame error)

    READ_PAYLOAD --> READ_PAYLOAD : bytesRead < length
    READ_PAYLOAD --> WAIT_START1 : bytesRead == length (emit Protobuf frame)
```

---

## 4. Симулятор полевых отказов (`ChaosSimulator`)

Модуль `src/core/transport/chaos-simulator.ts` и диалог `src/features/expedition/ui/chaos-dialog.tsx` позволяют воспроизводить неблагоприятные условия в реальном времени и в автотестах:
- принудительный разрыв интернет-соединения (`internetDown`);
- деградация радиоэфира и потеря пакетов (`packetLossRate`, `latencyMs`);
- дрейф и зашумление GPS-приемника;
- критический разряд батареи (автоматическая адаптация интервала опроса GPS до 30 с при сохранении мгновенной отправки SOS).

---

## 5. Контракт передачи по LoRa -> MQTT -> WebSocket -> Карта

```mermaid
sequenceDiagram
    participant Radio as LoRa Node (ESP32/nRF52)
    participant Serial as @treeline/lora-mesh (WebSerial FSM)
    participant MQTT as Eclipse Mosquitto (:1883)
    participant Backend as Express + WebSocket (:4000)
    participant DB as PostgreSQL / PostGIS
    participant Map as Карта спасателя (Leaflet)

    Radio->>Serial: Framing 0x94 0xC3 + Protobuf Position/SOS
    Serial->>Serial: Parse Frame + Deduplicate + Decrypt PSK
    Serial->>MQTT: PUBLISH msh/2/json/LongFast/!nodeId
    MQTT->>Backend: Deliver MQTT payload
    Backend->>DB: UPSERT mesh_nodes + INSERT telemetry / lora_messages
    Backend-->>Map: WS Outbound { type: "MESH_PACKET_RECEIVED" / "TELEMETRY_BROADCAST" }
    Map->>Map: Обновление маркера узла, трека и геозоны
```
