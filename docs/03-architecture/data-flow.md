# Потоки данных и UML Sequence-диаграммы (Data Flow)

**Статус документа:** `CURRENT`  
**Категория:** Архитектура (`03-architecture`)  
**Версия:** `0.6.0`

---

## 1. Аутентификация, ротация JWT и защита от повторного использования

Серверная аутентификация (`backend/src/auth/`) использует Argon2id для паролей, короткоживущие Access JWT (15 мин) и Refresh-токены (7 дней), хеши которых хранятся в таблице `user_tokens` с привязкой к `family_id`.

```mermaid
sequenceDiagram
    participant Client as Frontend Client
    participant API as Express /api/v1/auth
    participant Auth as Argon2 + JWT Service
    participant DB as PostgreSQL (users, user_tokens)

    Client->>API: POST /api/v1/auth/login { email, password }
    API->>DB: SELECT user WHERE email = $1
    API->>Auth: argon2.verify(passwordHash, password)
    Auth-->>API: valid = true
    API->>Auth: issueAccessJwt(15m) + generateRefreshToken()
    API->>DB: INSERT INTO user_tokens (family_id, token_hash, expires_at)
    API-->>Client: 200 OK { accessToken, refreshToken, user }

    Note over Client,DB: Обновление токена (Refresh Rotation)
    Client->>API: POST /api/v1/auth/refresh { refreshToken }
    API->>DB: SELECT token BY sha256(refreshToken)
    alt Токен активен (revoked_at IS NULL)
        API->>DB: UPDATE user_tokens SET revoked_at = NOW() WHERE id = oldId
        API->>DB: INSERT INTO user_tokens (same family_id, new token_hash)
        API-->>Client: 200 OK { newAccessToken, newRefreshToken }
    else Попытка повторного использования (reuse attack)
        API->>DB: UPDATE user_tokens SET revoked_at = NOW() WHERE family_id = $1
        API-->>Client: 401 Unauthorized (Session family revoked)
    end
```

---

## 2. Конвейер E2EE-телеметрии и контроля геозон

Поток обработки координат от GPS-приемника до карты других участников группы с сохранением принципа Zero-Knowledge на транспорте и проверкой геозон на базе Haversine / PostGIS.

```mermaid
sequenceDiagram
    participant GPS as Geolocation API
    participant Filter as LocationFilter (Deadband/Throttle/Privacy)
    participant Crypto as CryptoService (AES-256-GCM + Ed25519)
    participant TM as TransportManager
    participant Queue as OfflineQueue (IndexedDB)
    participant Backend as Express API / WebSocket + PostGIS
    participant Peer as Получатель (ReplayProtection + Decrypt)

    GPS->>Filter: RawPosition { lat, lng, alt, accuracy, battery }
    Filter->>Filter: Deadband (5m) + Throttle (5s / 30s) + Geohash Privacy
    alt Точка прошла фильтрацию
        Filter->>Crypto: LocationUpdate { coords, seq, timestamp }
        Crypto->>Crypto: AES-256-GCM encrypt + Ed25519 sign
        Crypto->>TM: SecurePacket (ciphertext, iv, authTag, signature)
        alt Интернет или LoRa доступны
            TM->>Backend: POST /api/v1/telemetry/batch или WS SEND_TELEMETRY
            Backend->>Backend: INSERT telemetry (PostGIS Point) + Geofence ST_DWithin
            Backend-->>Peer: WS TELEMETRY_BROADCAST
            Peer->>Peer: ReplayProtection (10m window + seq) -> Verify Ed25519 -> Decrypt AES-GCM
            Peer->>Peer: Отрисовка маркера и проверка safeRadiusMeters
        else Полный оффлайн
            TM->>Queue: enqueue(SecurePacket, priority=NORMAL)
            Note over TM,Queue: Автоматическая выгрузка при восстановлении связи
        end
    end
```

---

## 3. Аварийный конвейер SOS (Emergency Bypass & Priority Broadcast)

При удержании кнопки SOS активируется безусловный аварийный байпас: отключаются ограничения Deadband, Throttle и режим скрытия координат `STEALTH`/`REDUCED`, пакет получает наивысший приоритет доставки и транслируется в комнату `emergency:broadcast`.

```mermaid
sequenceDiagram
    participant User as Турист (SOS Button Hold)
    participant Filter as LocationFilter
    participant Crypto as CryptoService
    participant TM as TransportManager
    participant Queue as OfflineQueue (CRITICAL)
    participant Backend as Express /api/v1/emergency + WS
    participant Rescuer as Спасатель (rescuer / admin)

    User->>Filter: triggerSOS(isEmergency=true)
    Note over Filter: Bypass Deadband, Throttle, STEALTH & Geohash
    Filter->>Crypto: Exact GNSS Coordinates + Altitude + Battery
    Crypto->>TM: Signed SOS Packet (priority=CRITICAL)

    alt Онлайн (Internet / WS)
        TM->>Backend: POST /api/v1/emergency/sos & WS SEND_SOS
        Backend->>Backend: INSERT INTO emergencies (status='ACTIVE')
        Backend-->>User: SOS_ACK (emergencyId)
        Backend-->>Rescuer: WS EMERGENCY_ALERT (room: emergency:broadcast)
    else Нет интернета
        TM->>Queue: enqueue(SOS, priority=CRITICAL — head of queue)
        TM->>TM: Попытка немедленной отправки по @treeline/lora-mesh
    end

    Rescuer->>Backend: POST /api/v1/emergency/:id/acknowledge
    Backend-->>User: Статус инцидента: ACKNOWLEDGED
    Rescuer->>Backend: POST /api/v1/emergency/:id/resolve { notes }
    Backend-->>User: Статус инцидента: RESOLVED
```

---

## 4. Поток ИИ-анализа зон поиска пропавшего (SAR Search Area Flow)

```mermaid
sequenceDiagram
    participant Rescuer as Координатор / Спасатель
    participant UI as HikerSearch UI (src/features/hiker-search)
    participant NextAPI as Next.js /api/search-areas
    participant Genkit as Google Genkit Flow (src/ai)
    participant Gemini as Gemini 2.5 Flash API

    Rescuer->>UI: Выбор пропавшего участника, ввод времени пропажи и погоды
    UI->>NextAPI: POST /api/search-areas (Zod-валидация + Rate Limit 60 rpm)
    NextAPI->>Genkit: runFlow(suggestSearchAreas, input)
    Genkit->>Gemini: Структурированный промпт (последняя точка, трек, рельеф, ветер)
    Gemini-->>Genkit: JSON-полигоны вероятных секторов + confidence score + обоснование
    Genkit-->>NextAPI: Валидированный SearchAreaResult
    NextAPI-->>UI: 200 OK (список секторов поиска)
    UI->>UI: Отрисовка полигонов поиска и приоритетных коридоров на карте Leaflet
```
