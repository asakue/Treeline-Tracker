# Спецификация шифрования и аутентификации пакетов (Encryption)

**Статус документа:** `CURRENT`  
**Категория:** Информационная безопасность (`04-security`)  
**Версия:** `0.6.0`

---

## 1. Архитектура криптографической защиты

Treeline Tracker применяет двухуровневую криптографическую модель:
1. **Прикладной уровень E2EE (`src/core/security/crypto-service.ts`):** сквозное аутентифицированное шифрование телеметрии и группового чата на клиенте через стандартный **Web Crypto API** (`ADR-006`) с алгоритмами **AES-256-GCM (AEAD)** и цифровой подписью **Ed25519**.
2. **Канальный уровень радиосвязи (`packages/lora-mesh/src/crypto/`):** шифрование полезных нагрузок LoRa-пакетов Meshtastic / MeshCore алгоритмом **AES-CTR / PSK** для совместимости с физическими радиоузлами.

Серверная инфраструктура (Express API, WebSocket, Mosquitto MQTT) выступает в роли недоверенного ретранслятора для E2EE-конвертов и не владеет групповыми симметричными ключами и приватными ключами пользователей.

---

## 2. Примитивы и параметры

| Назначение | Алгоритм | Параметры | Модуль |
|---|---|---|---|
| Шифрование телеметрии и чата (E2EE) | AES-256-GCM (AEAD) | Ключ 256 бит, случайный IV 96 бит, тег аутентификации 128 бит | `src/core/security/crypto-service.ts` |
| Цифровая подпись и аутентификация отправителя | Ed25519 | 256-битная ключевая пара, SHA-256 fingerprint публичного ключа | `src/core/security/identity-manager.ts` |
| Защита от атак повтора (Anti-Replay) | Sliding Window + Sequence | Окно 10 минут, уникальность `packetId`, монотонный `sequenceNumber` | `src/core/security/replay-protection.ts` |
| Канальное шифрование LoRa | AES-CTR (PSK) | Совместимость с каналами Meshtastic / MeshCore | `packages/lora-mesh/src/crypto/` |
| Хеширование паролей пользователей | Argon2id | Серверное хеширование при регистрации и входе | `backend/src/auth/password.ts` |
| Хеширование Refresh-токенов | SHA-256 | Хранение только хеша в `user_tokens.token_hash` | `backend/src/auth/jwt.ts` |

---

## 3. Структура защищенного пакета (`SecurePacket`)

```text
+-----------------------------------------------------------------------+
| Header (AAD — аутентифицируется в AES-GCM, но не шифруется)           |
|   packetId | senderId | teamId | sequenceNumber | timestamp | flags   |
+-----------------------------------------------------------------------+
| IV / Nonce (12 байт, CSPRNG для каждого пакета)                       |
+-----------------------------------------------------------------------+
| Ciphertext (AES-256-GCM: LocationUpdate / ChatMessage / SOS Payload)  |
+-----------------------------------------------------------------------+
| AuthTag (16 байт, контроль целостности Ciphertext + AAD)              |
+-----------------------------------------------------------------------+
| Signature (Ed25519 подпись отправителя по Header || IV || Ciphertext) |
+-----------------------------------------------------------------------+
```

---

## 4. Конвейер обработки E2EE-пакета (UML Sequence Diagram)

```mermaid
sequenceDiagram
    participant Sender as Отправитель (CryptoService)
    participant Transport as Transport / WS / MQTT
    participant Replay as ReplayProtection
    participant Receiver as Получатель (CryptoService)

    Sender->>Sender: Сформировать AAD + IV (96 бит CSPRNG)
    Sender->>Sender: AES-256-GCM Encrypt(plaintext, groupKey, iv, aad)
    Sender->>Sender: Ed25519 Sign(envelope, senderPrivateKey)
    Sender->>Transport: Передача SecurePacket

    Transport->>Replay: Доставка SecurePacket
    Replay->>Replay: Проверка timestamp (<= 10 мин), packetId, sequenceNumber
    alt Пакет устарел или повторен
        Replay-->>Receiver: Отклонить (ReplayError)
    else Пакет свежий
        Replay->>Receiver: Передать на криптопроверку
        Receiver->>Receiver: Ed25519 Verify(signature, senderPublicKey)
        Receiver->>Receiver: AES-256-GCM Decrypt(ciphertext, authTag, groupKey, iv, aad)
        alt Неверная подпись или тег целостности
            Receiver-->>Receiver: Отклонить (AuthenticationError)
        else Успешная расшифровка
            Receiver-->>Receiver: Обновить карту / отобразить сообщение чата
        end
    end
```

---

## 5. Инварианты безопасности

1. **Запрет повторного использования IV:** каждый пакет получает новый 96-битный вектор инициализации через `crypto.getRandomValues`.
2. **Немедленное отклонение при подмене:** модификация любого байта заголовка (AAD), шифротекста, IV или тега приводит к выбросу ошибки аутентификации до передачи данных в UI.
3. **Изоляция приватных ключей:** закрытый ключ Ed25519 генерируется локально на устройстве и никогда не передается на бэкенд; на сервер отправляются только `public_key` и `key_fingerprint` (таблица `users`).
4. **Аварийный байпас (`EMERGENCY`):** при активации SOS отключается огрубление координат (Geohash / `STEALTH`), однако подпись Ed25519 и контроль целостности сохраняются в полном объеме.
