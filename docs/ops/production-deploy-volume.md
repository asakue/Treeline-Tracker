# Промышленное развертывание: VM или Railway с постоянным томом

**Статус документа:** `CURRENT`
**Категория:** Эксплуатация и развертывание (`Operations`)
**Версия:** `0.9.1`
**Связанные документы:** [ADR-019](../03-architecture/adr/ADR-019-mesh-transport-and-simulated-planner.md), [ADR-013](../03-architecture/adr/ADR-013-session-authentication.md), [RBAC-матрица](../02-requirements/rbac-matrix.md)

---

## 1. Что именно разворачивается

| Компонент | Роль | Обязателен |
|---|---|---|
| Next.js-приложение (`Dockerfile`) | интерфейс, `/api/auth/*`, прикладные данные, `/api/health` | да |
| Постоянный том на `/app/.data` | аккаунты, сессии, группы, маршруты, координаты | **да** |
| Caddy (TLS) | HTTPS: без него браузер не даёт доступ к USB/BLE-радио | **да** |
| Mosquitto (`9001`, WebSocket) | общий шлюз для LoRa-раций | если нужен шлюз |
| `backend/` (`/api/v1`, PostGIS) | отдельный realtime-сервис | опционально, в этой схеме не используется |

Ключевое правило: **приложение должно работать в одном экземпляре.** Хранилище —
документный JSON на томе с оптимистичной блокировкой; два реплики с одним томом приведут к
потерянным обновлениям. Горизонтальное масштабирование требует перехода на PostgreSQL-адаптеры
(порты `ServerDataDriver` и `AuthStore` уже это позволяют).

## 2. Вариант A — VM (рекомендуется для реальных раций)

```bash
# 1. Подготовка сервера (Ubuntu 22.04+, 2 vCPU / 2 ГБ достаточно на 200 пользователей)
sudo apt update && sudo apt install -y docker.io docker-compose-plugin git
sudo mkdir -p /opt/treeline && cd /opt/treeline
git clone https://github.com/asakue/Treeline-Tracker.git app && cd app

# 2. Окружение
cp deploy/.env.production.example deploy/.env
nano deploy/.env          # APP_PUBLIC_URL, APP_DOMAIN, ACME_EMAIL, AUTH_JWT_SECRET

# 3. Пароль брокера (если нужен меш-шлюз)
docker run --rm -it -v "$PWD/deploy:/work" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /work/mosquitto-password treeline '<пароль из MQTT_PASSWORD>'
chmod 640 deploy/mosquitto-password

# 4. Запуск
docker compose -f deploy/docker-compose.prod.yml up -d --build
docker compose -f deploy/docker-compose.prod.yml ps
curl -fsS https://treeline.example.com/api/health | jq
```

Порты: наружу открыты только `80`/`443` (Caddy). Mosquitto слушает `127.0.0.1:1883`
(мост из локальной сети) и `127.0.0.1:9001` (WebSocket). Для браузерного доступа к шлюзу
опубликуйте `9001` через Caddy с TLS — иначе браузер заблокирует `ws://` со страницы `https://`.

## 3. Вариант B — Railway с томом

**Развернуто:** https://treeline-tracker-production.up.railway.app (проект `treeline-tracker`, сервис
`treeline-tracker`, том `treeline-tracker-volume` на `/app/.data`). Развернуть такой же стенд с нуля:
`npx @railway/cli login && ./scripts/deploy-railway.sh`.

Что выяснилось на первом живом деплое (учтено в образе и скрипте):

| Симптом | Причина | Решение |
|---|---|---|
| `Railway: количествоMount path must start with a /` | Git Bash на Windows переписывает `/app/.data` в путь Windows | `MSYS_NO_PATHCONV=1` перед командами Railway |
| `data-directory: not writable` после привязки тома | том монтируется root:root и перекрывает каталог из образа | `docker-entrypoint.sh` выдаёт каталог пользователю `nextjs` и сбрасывает права |
| Сборка образа падала на `Can't resolve 'argon2'` | на Alpine npm молча пропускает нативную опциональную зависимость | база `node:22-bookworm-slim` + явная проверка `require('argon2')` при сборке |

Проверка после деплоя: `/api/health` → `ok`, регистрация, `/api/account/export`, `railway restart`,
повторный вход тем же аккаунтом (доказывает, что том работает).

1. `railway init` → **Deploy from repo** `asakue/Treeline-Tracker`, builder — `Dockerfile`
   (уже описан в `railway.json`).
2. В сервисе: **Settings → Volumes → Add volume**, mount path **`/app/.data`**.
3. **Variables**: значения из `deploy/.env.production.example`, плюс
   `TREELINE_DATA_DIR=/app/.data` и `AUTH_COOKIE_SECURE=true`.
4. **Settings → Networking → Generate domain**; этот адрес пропишите в `APP_PUBLIC_URL`.
5. Для раций по USB шлюз не нужен — браузер обращается к устройству напрямую, но только по
   HTTPS (домен Railway уже защищён TLS).
6. `numReplicas: 1` — не увеличивать (см. §1).

## 4. Прямое подключение раций (USB / Bluetooth)

Требования, без которых кнопки в профиле будут неактивны:

| Требование | Проверка |
|---|---|
| HTTPS или `localhost` | `window.isSecureContext === true` |
| Chromium-браузер (Chrome, Edge) | Firefox и Safari не поддерживают WebSerial |
| Meshtastic-прошивка на рации | приложение не настраивает радио, а передаёт кадры |
| Одинаковые канал и частота | иначе кадры не примут другие участники |

Проверка в поле: **Профиль → Канал связи → «USB-рация»** → «Тест канала». Успех означает, что
кадр ушёл в эфир; ошибка показывается текстом причины (нет устройства, занято другим
приложением, не HTTPS).

## 5. Резервное копирование

Данные лежат в одном томе — копируйте том, а не контейнер:

```bash
# Атомарный снимок каталога данных (сервис продолжает работать)
docker run --rm -v treeline_treeline_data:/data -v "$PWD/backups:/backup" alpine \
  tar czf "/backup/treeline-$(date +%F-%H%M).tar.gz" -C /data .

# Ежедневно в 03:30 через cron
30 3 * * * cd /opt/treeline/app && docker run --rm -v treeline_treeline_data:/data \
  -v /opt/treeline/backups:/backup alpine tar czf /backup/treeline-$(date +\%F).tar.gz -C /data .
```

Проверка восстановления (делать раз в квартал):

```bash
docker compose -f deploy/docker-compose.prod.yml down
docker run --rm -v treeline_treeline_data:/data -v "$PWD/backups:/backup" alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/treeline-2026-01-01.tar.gz -C /data"
docker compose -f deploy/docker-compose.prod.yml up -d
# затем: вход существующим аккаунтом и наличие групп
```

## 6. Обновление и откат

```bash
git pull && docker compose -f deploy/docker-compose.prod.yml up -d --build
curl -fsS https://treeline.example.com/api/health | jq .status   # ожидаем "ok"
```

Откат: `git checkout <предыдущий-тег> && docker compose -f deploy/docker-compose.prod.yml up -d --build`.
Тома `treeline_data` и `caddy_data` при откате не трогаются. Перед обновлением — снимок по §5.

## 7. Чек-лист публичного запуска

- [ ] `AUTH_JWT_SECRET` ≥ 32 символов, сгенерирован случайно, лежит в менеджере секретов.
- [ ] `AUTH_ALLOW_ROLE_SELECTION=false`; первый аккаунт создан сразу после деплоя и получил `admin`.
- [ ] `/api/health` → `status: ok`, все проверки `true`.
- [ ] HTTPS работает, HTTP редиректит; HSTS отдаётся.
- [ ] `AUTH_RESET_DELIVERY` настроен и письмо реально приходит (иначе забытый пароль = потерянный аккаунт).
- [ ] Том примонтирован в `/app/.data`; после `docker compose restart` данные на месте.
- [ ] Бэкап снят и восстановление проверено на копии.
- [ ] `AUTH_COOKIE_SECURE=true`, `CORS_ORIGINS` = публичный адрес.
- [ ] Мониторинг: внешний uptime-чек на `/api/health` каждые 5 минут, алерт на 503/`degraded`.
- [ ] Логи собираются (`docker compose logs -f app`), в них нет токенов и секретов.
- [ ] Проверены все четыре роли на реальных учётках (турист / инструктор / спасатель / админ).
- [ ] Тексты «О системе» и «О нас» соответствуют реальному состоянию (`SAR_AI_MODE=simulated`, если модель не подключена).

## 8. Известные ограничения текущей схемы

| Ограничение | Следствие | Когда закрывать |
|---|---|---|
| Один экземпляр приложения | нет горизонтального масштабирования | переход на PostgreSQL-адаптеры |
| Rate limit в памяти процесса | лимит действует на один процесс | общий счётчик в Postgres/Redis |
| MFA проверяется по формату кода | второй фактор не защищает от подбора пароля | серверный TOTP (план этапа 2) |
| Аудит-журнал в браузере | события не видны эксплуатации | серверная таблица `audit_events` |
| Нет удаления аккаунта самообслуживанием | требуется ручное удаление | до публичного запуска по ПДн |
