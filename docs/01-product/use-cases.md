# Сценарии использования (Use Cases) и UML-диаграммы

**Статус документа:** `CURRENT`  
**Категория:** Продуктовая спецификация (`01-product`)  
**Версия:** `0.6.0`

---

## 1. Глобальная диаграмма прецедентов (UML Use-Case Diagram)

```mermaid
flowchart LR
    Hiker(["Турист (hiker)"])
    Guide(["Гид / Лидер (guide)"])
    Rescuer(["Спасатель SAR (rescuer)"])
    Admin(["Администратор (admin)"])
    AI(["Google Genkit / Gemini 2.5"])

    subgraph Platform["Treeline Tracker Platform"]
        UC1["UC-01: Навигация по карте и запись трека"]
        UC2["UC-02: E2EE-чат и обмен телеметрией"]
        UC3["UC-03: Управление приватностью и профилем"]
        UC4["UC-04: Активация сигнала бедствия SOS"]
        UC5["UC-05: Создание маршрутов, групп и геозон"]
        UC6["UC-06: Контроль геозоны и отклонения от трека"]
        UC7["UC-07: Прием SOS и координация спасения"]
        UC8["UC-08: ИИ-анализ вероятных секторов поиска (SAR)"]
        UC9["UC-09: Подключение и мониторинг LoRa Mesh узлов"]
        UC10["UC-10: Управление RBAC, аудитом и Chaos-симуляцией"]
    end

    Hiker --> UC1 & UC2 & UC3 & UC4 & UC9
    Guide --> UC1 & UC2 & UC4 & UC5 & UC6 & UC9
    Rescuer --> UC6 & UC7 & UC8 & UC9
    Admin --> UC5 & UC7 & UC10
    UC8 --> AI
```

---

## 2. Детальные сценарии и UML Sequence-диаграммы

### UC-01: Планирование и классификация маршрута с контролем геозоны
- **Акторы:** Гид (`guide`), Турист (`hiker`).
- **Предусловия:** Пользователь авторизован, выбрана или создана группа.
- **Основной поток:**
  1. Гид строит маршрут в редакторе (`src/features/route-drawing/`), система вычисляет дистанцию, набор высоты (`terrain-physics.ts`) и автоматически классифицирует сложность (`POST /api/routes/classify`).
  2. Маршрут сохраняется в PostGIS (`POST /api/v1/tracks`, `LineString SRID 4326`), настраивается `safeRadiusMeters` и геозоны (`POST /api/v1/geofences`).
  3. Во время движения координаты туристов проходят фильтр `LocationFilter` и проверяются на нарушение геозоны (`INSIDE` -> `WARNING` -> `BREACH`).

```mermaid
sequenceDiagram
    participant Guide as Гид
    participant UI as RouteDrawer / Map UI
    participant NextAPI as /api/routes/classify
    participant Backend as Express /api/v1/tracks & geofences
    participant PostGIS as PostgreSQL + PostGIS

    Guide->>UI: Рисует контрольные точки маршрута
    UI->>NextAPI: POST { points, elevationProfile }
    NextAPI-->>UI: { difficulty, distanceKm, elevationGainM, estimatedDurationMin }
    Guide->>UI: Сохраняет маршрут и задает радиус геозоны (500 м)
    UI->>Backend: POST /api/v1/tracks + POST /api/v1/geofences
    Backend->>PostGIS: INSERT tracks (LineString 4326) & geofences (Polygon/Circle)
    PostGIS-->>Backend: 201 Created
    Backend-->>UI: Маршрут и контур геозоны отображаются на карте
```

---

### UC-02: Отказоустойчивый переход на LoRa Mesh и Store-and-Forward при потере сети
- **Акторы:** Турист (`hiker`), Группа (`team`).
- **Предусловия:** Группа находится в активной экспедиции; пропадает сотовая связь.
- **Основной поток:**
  1. GPS формирует обновление координат; `CryptoService` шифрует его AES-256-GCM и подписывает Ed25519.
  2. `TransportManager` фиксирует отказ `InternetTransport` (< 500 мс) и переключается на `@treeline/lora-mesh`.
  3. Если радиоканал также недоступен, пакет помещается в `OfflineQueue` (IndexedDB).
  4. При восстановлении сети или появлении LoRa-узла очередь выгружается, а карта синхронизирует маркеры участников.

```mermaid
sequenceDiagram
    participant User as Турист
    participant TM as TransportManager
    participant Mesh as @treeline/lora-mesh
    participant Queue as OfflineQueue (IndexedDB)
    participant Backend as Backend API / WS
    participant Map as Карта группы (Leaflet)

    User->>TM: Отправка зашифрованного пакета локации
    TM--xBackend: InternetTransport Timeout / Offline
    TM->>Mesh: Попытка передачи через LoRa (WebSerial/BLE/MQTT)
    alt LoRa-канал доступен
        Mesh->>Backend: Доставка через MQTT-шлюз
        Backend-->>Map: WS TELEMETRY_BROADCAST
    else Все каналы недоступны
        TM->>Queue: enqueue(packet, priority=NORMAL)
        Note over TM,Queue: Ожидание восстановления связи
        TM->>Backend: Восстановление сети -> POST /api/v1/telemetry/batch
        Backend-->>Map: Обновление трека и отметка синхронизации
    end
```

---

### UC-03: Активация сигнала бедствия SOS и координация спасателями
- **Акторы:** Турист (`hiker`), Спасатель (`rescuer`).
- **Предусловия:** Экстренная ситуация на маршруте (травма, потеря ориентации, резкое ухудшение погоды).
- **Основной поток:**
  1. Турист удерживает кнопку SOS для защиты от случайного нажатия.
  2. Включается режим `EMERGENCY`: отменяются `STEALTH`, `REDUCED`, `Deadband` и `Throttle` — извлекаются точные GNSS-координаты, высота и заряд батареи.
  3. Пакет получает приоритет `CRITICAL`, немедленно отправляется в `POST /api/v1/emergency/sos` / WS `SEND_SOS` (или ставится в голову `OfflineQueue` и транслируется в LoRa).
  4. Спасатели в комнате `emergency:broadcast` получают `EMERGENCY_ALERT`, подтверждают принятие (`acknowledge`) и после завершения операции закрывают инцидент (`resolve`).

```mermaid
sequenceDiagram
    participant Hiker as Турист
    participant SOS as EmergencyUI + LocationFilter
    participant Backend as Express /api/v1/emergency + WS
    participant Rescuer as Спасатель (rescuer)

    Hiker->>SOS: Удержание кнопки SOS
    SOS->>SOS: Emergency Bypass (точные координаты + Ed25519 подпись)
    SOS->>Backend: POST /api/v1/emergency/sos & WS SEND_SOS
    Backend-->>Hiker: SOS_ACK (статус ACTIVE)
    Backend-->>Rescuer: EMERGENCY_ALERT (room: emergency:broadcast)
    Rescuer->>Backend: POST /api/v1/emergency/:id/acknowledge
    Backend-->>Hiker: Уведомление: спасатель принял сигнал
    Rescuer->>Backend: POST /api/v1/emergency/:id/resolve { notes }
    Backend-->>Hiker: Инцидент закрыт (RESOLVED)
```

---

### UC-04: ИИ-генерация вероятных зон поиска пропавшего участника (SAR)
- **Акторы:** Спасатель (`rescuer`) или Гид (`guide`), Google Genkit / Gemini 2.5 Flash.
- **Основной поток:**
  1. Спасатель выбирает пропавшего участника на экране поиска (`src/features/hiker-search/`), указывает погодные условия и время последнего контакта.
  2. Клиент отправляет запрос на `POST /api/search-areas` (с проверкой Zod и rate limit).
  3. Поток Genkit обращается к Gemini 2.5 Flash, анализируя последний зафиксированный трек, профиль рельефа и погодные ограничения.
  4. Возвращаются ранжированные полигоны вероятных секторов поиска с оценкой уверенности и рекомендациями по обследованию; полигоны отрисовываются на карте Leaflet.

---

### UC-05: Редактирование профиля, строгая валидация контактов и ротация криптоключей
- **Акторы:** Любой авторизованный пользователь.
- **Основной поток:**
  1. Пользователь открывает модальное окно редактирования профиля в `src/views/profile-page.tsx`.
  2. Клиентская валидация проверяет корректность email и формата телефонного номера; невалидные значения блокируют отправку с понятным сообщением об ошибке.
  3. Во вкладке безопасности пользователь может просмотреть отпечаток публичного ключа Ed25519, переключить режим приватности (`NORMAL`, `REDUCED`, `STEALTH`) или выполнить ротацию ключевой пары.
