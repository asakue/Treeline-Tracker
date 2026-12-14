# Развертывание Treeline Tracker на Railway и в Docker Compose

**Статус документа:** `CURRENT`  
**Категория:** Эксплуатация и развертывание (`Operations`)  
**Версия:** `0.6.0`

---

## 1. Архитектура развертывания (UML Deployment Diagram)

Treeline Tracker разворачивается как самодостаточный стек из четырех сервисов без зависимости от внешних облачных BaaS:
1. **Frontend** (`Dockerfile`, Next.js 15.5.28, порт `3000`);
2. **Backend** (`backend/Dockerfile`, Express 4.21 + WebSocket, порт `4000`);
3. **PostgreSQL 16 + PostGIS 3.4** (`postgis/postgis:16-3.4-alpine`, порт `5432`);
4. **Eclipse Mosquitto 2.0** (опциональный MQTT-брокер для LoRa-шлюзов, порты `1883` и `9001`).

```mermaid
flowchart TB
    Users["Браузеры / PWA пользователей"]

    subgraph Platform["Railway Project / Docker Host"]
        Frontend["Service: treeline-frontend (Next.js :3000)"]
        Backend["Service: treeline-backend (Express + WS :4000)"]
        DB[("Service: PostgreSQL 16 + PostGIS 3.4 (:5432)")]
        MQTT["Service: Eclipse Mosquitto (:1883 / :9001)"]
    end

    Gemini["Google Gemini 2.5 Flash API"]

    Users -->|"HTTPS"| Frontend
    Users <-->|"HTTPS REST / WSS"| Backend
    Frontend -->|"HTTPS Genkit"| Gemini
    Backend -->|"Private Network TCP :5432"| DB
    Backend <-->|"Private Network TCP :1883"| MQTT
```

---

## 2. Локальное развертывание через Docker Compose

```bash
# 1. Подготовить переменные окружения
cp .env.example .env

# 2. Заполнить обязательные секреты (JWT_SECRET, POSTGRES_PASSWORD, GEMINI_API_KEY)
# 3. Собрать и запустить все 4 контейнера
docker compose up --build -d

# 4. Проверить статус сервисов и healthcheck бэкенда
docker compose ps
curl -s http://localhost:4000/health
```

Файл `docker-compose.yml` автоматически монтирует `backend/schema.sql` в `/docker-entrypoint-initdb.d/01-schema.sql` при первичной инициализации базы данных, создавая расширения `uuid-ossp`, `postgis`, все 11 таблиц, GiST-индексы и партиции `telemetry_2026` / `telemetry_default`.

---

## 3. Пошаговое развертывание на Railway

### Шаг 1. Подготовка проекта и базы данных PostGIS
1. Создайте новый проект в Railway и подключите репозиторий `Treeline-Tracker`.
2. Добавьте сервис **PostgreSQL** на базе образа с PostGIS (`postgis/postgis:16-3.4-alpine`) либо активируйте расширение `postgis` в базе данных.
3. Примените схему `backend/schema.sql` к созданной базе данных:

```bash
psql "$DATABASE_URL" -f backend/schema.sql
```

### Шаг 2. Развертывание Backend (`@treeline/backend`)
1. Создайте сервис в Railway, укажите Dockerfile: `backend/Dockerfile` (контекст сборки — корень репозитория).
2. Настройте переменные окружения:

| Переменная | Обязательность | Описание |
|---|---|---|
| `NODE_ENV` | Да | `production` |
| `PORT` | Да | `4000` (или порт, назначаемый Railway) |
| `DATABASE_URL` | Да | Строка подключения PostgreSQL + PostGIS |
| `JWT_SECRET` | Да | Криптостойкий секрет (>= 32 байта) для подписи Access JWT |
| `JWT_REFRESH_SECRET` | Да | Отдельный криптостойкий секрет для Refresh-токенов |
| `CORS_ORIGINS` | Да | Список доверенных origin'ов фронтенда через запятую (например `https://app.example.up.railway.app`). `*` в production отклоняется на старте |
| `MQTT_BROKER_URL` | Опционально | `mqtt://<mosquitto-host>:1883` для LoRa-шлюза |
| `MQTT_USERNAME` | Да при использовании MQTT | Учётная запись моста (создаётся в `passwd` брокера) |
| `MQTT_PASSWORD` | Да при использовании MQTT | Пароль моста |

3. Включите публичный домен Railway и настройте Healthcheck Path: `/health`.

### Шаг 3. Развертывание Frontend (`Next.js`)
1. Создайте второй сервис в том же проекте Railway с корневым `Dockerfile`.
2. Настройте переменные окружения:

| Переменная | Обязательность | Описание |
|---|---|---|
| `NODE_ENV` | Да | `production` |
| `PORT` | Да | `3000` |
| `NEXT_PUBLIC_API_URL` | Да | Публичный URL бэкенда (например, `https://api.example.up.railway.app/api/v1`) |
| `NEXT_PUBLIC_WS_URL` | Да | Публичный WSS URL бэкенда (например, `wss://api.example.up.railway.app/ws`) |
| `GEMINI_API_KEY` | Опционально | Ключ Google AI для SAR-анализа зон поиска (Genkit) |
| `AUTH_JWT_SECRET` | Да | Секрет подписи сессий Next.js-контура (>= 32 символов). Без него сервис отвечает `503 AUTH_UNAVAILABLE` |
| `TREELINE_DATA_DIR` | Нет | Каталог долговременного состояния (по умолчанию `/app/.data`); подключите volume |

### Шаг 4. (Опционально) Развертывание MQTT-брокера Mosquitto
1. Добавьте сервис из Docker-образа `eclipse-mosquitto:2`.
2. Подключите конфигурацию `mosquitto/mosquitto.conf` и ACL `mosquitto/acl`; создайте `passwd` через `scripts/mosquitto-setup.sh` (анонимный доступ отключён, брокер без `passwd` не стартует).
3. Пробросьте внутренний порт `1883` только для бэкенда; наружу публикуйте 9001 (WebSockets) лишь через reverse proxy с TLS.

---

## 4. Чек-лист проверки после деплоя

- [ ] `GET https://<backend-domain>/health` возвращает `200 OK` и подтверждает подключение к БД.
- [ ] `POST /api/v1/auth/register` и `POST /api/v1/auth/login` выдают валидные Access/Refresh токены.
- [ ] Подключение к `wss://<backend-domain>/ws` успешно проходит фрейм `AUTH` и подписку на комнаты.
- [ ] Карта Leaflet загружает тайлы OpenStreetMap / OpenTopoMap, Service Worker регистрируется без ошибок.
- [ ] Создание маршрута и геозоны сохраняется в PostGIS и переживает перезапуск контейнера бэкенда.
- [ ] HTTP-заголовки ответа включают OWASP-политики (`Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, CSP).
