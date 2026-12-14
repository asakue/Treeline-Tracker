# ADR-019: Рабочий LoRa-меш через MQTT/WebSocket и честная имитация ИИ-планировщика

**Статус:** Принято  
**Дата:** 2026-12  
**Контекст:** Аудит v0.6.0, дефект P1-2 (мёртвый код меша и фальшивый Genkit-роут)  
**Затрагивает:** `packages/lora-mesh/src/transports/{mqtt-websocket-client,mqtt-bridge}.ts`, `src/infrastructure/mesh/**`, `src/core/transport/**`, `src/app/api/search-areas/route.ts`, `src/ai/dev.ts`

---

## 1. Что было не так

1. **Меш не существовал.** Пакет `@treeline/lora-mesh` (protobuf-кодек, кодировщики, WebSerial/WebBluetooth/MQTT-транспорты, движок) не импортировался ни из одного файла приложения. Вместо него работал `MockMeshCoreTransport`, который после случайного `setTimeout` **всегда** отвечал `success: true` с выдуманным RSSI и числом хопов. Ни одного `new WebSocket` в проекте не было, хотя `docker-compose.yml` поднимал Mosquitto с WS-listener'ом.
2. **Genkit-роут имитировал ответ, не признаваясь в этом.** `/api/search-areas` вызывал несуществующую модель `gemini-4-hydrogen` и при ошибке молча отдавал эвристику — клиент не мог отличить расчёт от ответа модели. `src/ai/dev.ts` использовал тот же несуществующий id, поэтому `npm run genkit:dev` не запускался.

## 2. Решение — часть 1: реальный меш

### 2.1. Свой MQTT 3.1.1 клиент поверх WebSocket

`packages/lora-mesh/src/transports/mqtt-websocket-client.ts` (без единой зависимости):

- кодирует/декодирует `CONNECT`, `CONNACK`, `SUBSCRIBE`, `SUBACK`, `PUBLISH` (QoS 0), `PINGREQ/PINGRESP`, `DISCONNECT`;
- корректно собирает пакеты из потока (varint remaining length, частичные кадры);
- keep-alive, автопереподключение с экспоненциальной задержкой, повторная подписка после реконнекта;
- сообщает причину отказа брокера (`bad username or password`, `not authorised`, …);
- `socketFactory` позволяет подставить реальный сокет (`ws` в Node, `WebSocket` в браузере) — использует `globalThis.WebSocket` с подпротоколом `mqtt` по умолчанию.

`MqttBridgeTransport` исправлен: **без клиента он больше не объявляет себя подключённым**, `connect()` дожидается `SUBACK`, подписка выполняется один раз (раньше — дважды).

### 2.2. Рантайм в приложении

`src/infrastructure/mesh/`:

| Файл | Роль |
| --- | --- |
| `mesh-config.ts` | читает `NEXT_PUBLIC_TREELINE_MESH_WS_URL` (только `ws://`/`wss://`), префикс топика, канал; пустой/некорректный URL = «не настроено» |
| `mesh-runtime.ts` | владеет клиентом, мостом и `LoRaMeshEngine`; `connect()`, `send()`, `onInbound()`, наблюдаемое состояние (`configured/connected/status/lastError`) |
| `mesh-link.ts` | адаптер `MeshLink` (порт из `core`) вокруг рантайма |
| `wire-mesh.ts` | `wireMeshTransport()` — инъекция в `TransportManager`, аудит-лог состояний, отключение при выходе |

Пакет `@treeline/lora-mesh` теперь реально используется: `TransportPacket` кодируется JSON-конвертом `{ app: 'treeline', packet }` в `PortNum.PRIVATE_APP`, кодируется protobuf'ом и уходит в топик `treeline/<channel>/x/2/e/<channel>/downlink`. Входящие кадры декодируются движком; чужие payload'ы (другие Meshtastic-приложения на том же канале) игнорируются.

### 2.3. Слоистость

`core` не может зависеть от `infrastructure` (это ловит `deslop`), поэтому:

- `core/transport/mesh-link.ts` — **порт** `MeshLink`;
- `core/transport/meshcore-transport.ts` — `MeshCoreTransport`, которому линк **инжектируется**;
- `infrastructure/mesh/mesh-link.ts` — реализация порта;
- `wireMeshTransport()` вызывается из `AppProvider` — единственная точка сборки.

### 2.4. Честность состояния

| Ситуация | `isAvailable()` | `send()` |
| --- | --- | --- |
| Меш настроен и брокер подтвердил сессию | `true` | реальная отправка, замеренная задержка |
| Меш не настроен | `false` | ошибка `Меш-канал не подключён: задайте NEXT_PUBLIC_TREELINE_MESH_WS_URL` |
| Брокер недоступен/отказал | `false` | ошибка с причиной от брокера |
| Демо-режим включён | по переключателю хаос-симулятора | синтетика, в аудит-логе помечена `simulated: true` |

`TransportManager.getStatus()` в демо-режиме берёт синтетический переключатель, иначе — реальное состояние линка (кэшируется, потому что UI читает статус синхронно).

## 3. Решение — часть 2: ИИ-планировщик остаётся имитацией, но признаётся в этом

По требованию заказчика ответ остаётся демонстрационным, но теперь он:

- **всегда** помечен `meta: { mode: 'simulated', simulated: true, note: … }`;
- не вызывает несуществующую модель: `gemini-4-hydrogen` заменён на `SAR_MODEL_ID` (`gemini-2.5-flash` по умолчанию), а вызов выполняется **только** при `SAR_AI_MODE=live` и наличии `GEMINI_API_KEY`;
- при живом режиме возвращает `meta.mode = 'live'` и `meta.model`, то есть клиент всегда знает происхождение ответа;
- `src/ai/dev.ts` использует реальный id модели (`GENKIT_MODEL`, по умолчанию `googleai/gemini-2.5-flash`), поэтому `npm run genkit:dev` запускается.

## 4. Проверки

**Пакет (48 тестов):**
- `mqtt-websocket-client.test.ts` (12) — varint/remaining length, флаги CONNECT с логином и паролем, обязательный флаг `0b0010` у SUBSCRIBE, round-trip PUBLISH, частичные кадры, а затем **реальный сокет**: подключение двух клиентов к loopback-брокеру, доставка сообщения, проверка пароля брокером, обрыв и автопереподключение, доставка `MeshPacket` через `MqttBridgeTransport`.
- `transports-and-routing.test.ts` — добавлено: мост без клиента обязан бросить ошибку, а не имитировать подключение.

**Приложение (новые 10 тестов, `src/infrastructure/mesh/__tests__`):**
- конфиг: пустой/`http:`/`ftp:` URL → «не настроено»; `ws://`/`wss://` + дефолты;
- рантайм без настройки: `connect()` → `false`, `send()` → понятная ошибка;
- подключение к реальному брокеру: статусы `CONNECTING → CONNECTED`;
- **доставка `TransportPacket` между двумя рантаймами** с проверкой содержимого и того, что кадр реально прошёл через брокер;
- игнорирование чужих payload'ов;
- недоступный брокер → ошибка, без ложного успеха;
- `MeshCoreTransport` с инжектированным линком: измеренная задержка; без линка — `false`; в демо-режиме — синтетика.

**Живые проверки:**
- `tsx .smoke/mesh-client.ts ws://127.0.0.1:9101` — два рантайма через настоящий брокер: `A connected: true`, `sent: {"success":true}`, `B received: ["LOCATION_UPDATE:pkt_smoke_1"]`;
- `next start` с `NEXT_PUBLIC_TREELINE_MESH_WS_URL`: `GET /` → 200 (SSR не падает), `POST /api/search-areas` → `meta.mode = simulated`, `POST /api/genkit/search-areas` → `meta.simulated = true`.

## 5. Остаётся

- **Учётные данные моста в браузере.** Сейчас логин/пароль брокера передаются через `NEXT_PUBLIC_*` (общая учётная запись с ACL `treeline/#`). Для production нужен короткоживущий тикет: сервер выдаёт per-user JWT, а брокер проверяет его плагином (`mosquitto-go-auth`). Пока это задокументировано в `.env.example`.
- WebSerial/WebBluetooth транспорты пакета остаются для прямого подключения к рации и в приложении не используются.
- `SAR_AI_MODE=live` не покрыт автотестами (требует внешнего ключа); покрыт только путь симуляции.
