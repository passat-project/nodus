# Runbook: первичная установка Nodus на Linux-хосте компании (Ubuntu Server + Caddy)

**Цель:** развернуть боевой контур Nodus на чистом Linux-хосте внутри локальной сети компании (без Cloudflare Tunnel) с валидным HTTPS через Caddy, лимитами памяти контейнеров, автоматическим подъёмом после перезагрузки и ежедневными GFS-бэкапами (`#1221`, ADR-0002, ADR-0036).

**Предусловия:**

- хост: Ubuntu Server 24.04 LTS (минимальная установка без GUI), 4–8 ядер CPU, 16–32 ГБ ОЗУ, SSD (рекомендуется RAID-1), ИБП, в BIOS включён `Restore on AC Power Loss → Power On`;
- статический локальный IP `<SERVER_IP>`, исходящий HTTPS (443) к `github.com` и `ghcr.io` (офлайн-режим без интернета — `#568`);
- локальный DNS компании указывает `<portal-domain>` → `<SERVER_IP>` (при публикации снаружи без VPN — схема Split-DNS через корпоративный шлюз на `:443` с поддержкой WebSockets и телом запроса ≥ 200 МБ).

## Шаги

### 1. Базовая настройка ОС и обязательное ПО

При установке Ubuntu Server включить **OpenSSH server** и **не выбирать** `docker` из списка Snap-пакетов.

```bash
sudo apt update && sudo apt upgrade -y
sudo timedatectl set-timezone Europe/Minsk
sudo apt install -y ca-certificates curl git ufw jq htop ncdu rsync mdadm smartmontools cifs-utils

# Отключить ночной авторебут обновлений безопасности:
# в /etc/apt/apt.conf.d/50unattended-upgrades оставить Automatic-Reboot "false".

# Страховочный swap 4 ГБ, минимальный swappiness=1 (защита NVMe SSD от лишней записи) и TRIM
sudo systemctl enable --now fstrim.timer
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=1' | sudo tee /etc/sysctl.d/99-nodus.conf && sudo sysctl --system

# Файрвол: открыты только SSH (22), HTTP (80) и HTTPS (443)
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
sudo ufw --force enable

# Официальный Docker Engine + Compose plugin (>= 2.24)
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

# Node.js 22 LTS (только для scripts/prod-deploy.mjs и scripts/prod-backup.mjs)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

### 2. Прод-каталог `/srv/nodus`, `.env` и Caddy

```bash
sudo mkdir -p /srv/nodus/{kit,desktop,backup,caddy}
sudo chown -R "$USER:$USER" /srv/nodus && chmod 750 /srv/nodus

sudo mkdir -p /opt/nodus-repo && sudo chown -R "$USER:$USER" /opt/nodus-repo
git clone --filter=blob:none --no-checkout https://github.com/passat-project/nodus.git /opt/nodus-repo
git -C /opt/nodus-repo sparse-checkout init --cone
git -C /opt/nodus-repo sparse-checkout set scripts infra docs/runbooks apps/desktop/src-tauri
git -C /opt/nodus-repo checkout main

cp /opt/nodus-repo/infra/caddy/Caddyfile.example /srv/nodus/caddy/Caddyfile
cp /opt/nodus-repo/.env.example /srv/nodus/.env
chmod 600 /srv/nodus/.env
```

Заполнить `/srv/nodus/.env` (строго ASCII-пароли, секреты `openssl rand -hex 32`):

- `COMPOSE_PROFILES=office,caddy` (на Docker Compose v5+ временно оставить `NODUS_TUNNEL_TOKEN=unused-caddy-profile`, т.к. Compose проверяет `:?` даже у неактивного профиля `tunnel`)
- `NODUS_WEB_BIND=127.0.0.1`
- `NODUS_DESKTOP_DIR=/srv/nodus/desktop`
- `NODUS_CADDYFILE=/srv/nodus/caddy/Caddyfile`, `NODUS_DOMAIN=<portal-domain>`, `NODUS_PUBLIC_URL=https://<portal-domain>`
- Для 32 ГБ ОЗУ: `NODUS_POSTGRES_SHARED_BUFFERS=4GB`, `NODUS_POSTGRES_EFFECTIVE_CACHE_SIZE=12GB` (дефолт `NODUS_POSTGRES_MEM_LIMIT=9g` оставляет запас `shared_buffers + 5 ГБ` под коннекты и page cache; в `compose.prod.yaml` swap контейнеров отключён через `memswap_limit == memory`, чтобы защитить NVMe SSD от своп-трешинга, `#1773`, `#1775`; для 16 ГБ уменьшить `NODUS_OFFICE_MEM_LIMIT=3g` и `NODUS_POSTGRES_MEM_LIMIT=4g`).
- Для гибридных CPU (например, `Intel Core i5-13600K` с P-ядрами `0–11` и E-ядрами `12–19`): **не привязывайте `nodus_ocr` к E-ядрам `OCR_CPUSET=12-19`** (на Gracemont E-ядрах ONNX `det_server` замедляется в ~35× и уходит в `504` — `#1899`). Оставляйте `OCR_CPUSET` пустым: приоритет пользовательского контура обеспечивает `NODUS_OCR_CPU_SHARES=256` + `OCR_ALLOW_SPINNING=false`, либо выделяйте 2 P-ядра (`OCR_CPUSET=8-11`). При необходимости глубину логов `nodus_api` можно менять через `NODUS_API_LOG_MAX_SIZE` / `NODUS_API_LOG_MAX_FILE` (дефолт `100m × 5` = 500 МБ, ≥ 24 ч).
- Для доверенного Let's Encrypt через **Cloudflare DNS-01** (без открытия портов наружу):
  ```bash
  docker build -f /opt/nodus-repo/infra/caddy/Dockerfile.cloudflare -t nodus-caddy-cf:2.10 /opt/nodus-repo
  ```
  Задать `NODUS_CADDY_IMAGE=nodus-caddy-cf:2.10`, `CF_DNS_API_TOKEN=<токен>` и раскомментировать блок `tls { dns cloudflare ... }` в `/srv/nodus/caddy/Caddyfile`.

### 3. Первый запуск

```bash
cd /opt/nodus-repo && git fetch --tags origin
node scripts/prod-deploy.mjs --version <X.Y.Z> --prod-dir /srv/nodus --dry-run
# При первом запуске без установщиков в /srv/nodus/desktop добавьте --allow-no-desktop:
node scripts/prod-deploy.mjs --version <X.Y.Z> --prod-dir /srv/nodus --allow-no-desktop
```

### 4. Автоматические GFS-бэкапы (cron)

Скрипт `scripts/prod-backup.mjs` потоково сохраняет сжатый дамп PostgreSQL (`daily`: по умолчанию GFS 7 дневных + 4 воскресных + 3 первых числа месяца = ≤ 14 файлов; глубина настраивается флагами `--keep-daily` / `--keep-weekly` / `--keep-monthly` / `--keep-pre-release` или env `NODUS_BACKUP_KEEP_*`) с записью SHA-256 в локальный доверенный реестр `/srv/nodus/backup/.checksums.json` (`0600`) и опционально инкрементально зеркалирует бакет SILO в `--silo-dest` (`0700`/`umask 077`, креды через `MC_HOST_local`). По умолчанию `daily` и `pre-release` пишутся в режиме **`lite`** (#1864): схема сохраняется целиком, но исключаются пересчитываемые данные поиска и векторов (`search_chunks`, `search_documents`, `search_document_files`, `search_tombstones`, `search_chat_backfill_state`) — это уменьшает дамп в 4–6× и бережёт SSD, при этом дорогие таблицы OCR (`file_text_pages`, `file_text_extracts`) **всегда сохраняются**. Для полного дампа со всеми векторами передайте `--full` (или `--include-search-data`). После восстановления `lite`-дампа перестройте текстовый поиск командой `docker exec nodus_api node dist/modules/search/cli/reindex.js` (по умолчанию без заливки `search-embed`, #1861), после чего векторы доберутся фоновым авто-добором или порционно через `embed-backfill.js`. Режим `--mode verify` сверяет SHA-256 архива и разворачивает его в изолированном эфемерном контейнере (`--network none --user postgres`, потолок распаковки по умолчанию `64 ГиБ`, настраивается `--max-verify-sql-gb` / `NODUS_BACKUP_MAX_VERIFY_SQL_GB`).

```bash
# Пример в crontab -e (03:00 — ночной бэкап, 1-го числа в 04:00 — проверка восстановления):
0 3 * * * /usr/bin/node /opt/nodus-repo/scripts/prod-backup.mjs --mode daily --prod-dir /srv/nodus --dest /mnt/backup/nodus --silo-dest /mnt/backup/nodus/silo >> /srv/nodus/backup/cron.log 2>&1
0 4 1 * * /usr/bin/node /opt/nodus-repo/scripts/prod-backup.mjs --mode verify --prod-dir /srv/nodus --dest /mnt/backup/nodus >> /srv/nodus/backup/cron.log 2>&1
```

Перед каждым обновлением портала:
```bash
node /opt/nodus-repo/scripts/prod-backup.mjs --mode pre-release --prod-dir /srv/nodus
```

## Проверка результата

- `docker ps` — `nodus_web`, `nodus_api`, `nodus_gateway`, `nodus_postgres`, `nodus_redis`, `nodus_minio`, `nodus_documentserver`, `nodus_caddy` в статусе `healthy`.
- `https://<portal-domain>` открывается по валидному HTTPS, вход сохраняется после перезагрузки страницы, чаты (WebSocket), ONLYOFFICE и загрузка файла > 100 МБ работают.
- `sudo reboot` → через 2–3 минуты стек поднимается автоматически без ручного вмешательства.
- `node /opt/nodus-repo/scripts/prod-backup.mjs --mode verify --prod-dir /srv/nodus` → зелёный итог проверки восстановления.
- Нагрузочный прогон k6 (`apps/gateway/perf`, `#473`) подтверждает `p95 < 200 мс`.
- Для постоянного контроля диска, ОЗУ, S.M.A.R.T., GPU и контейнеров с алертами на почту разверните независимый стек мониторинга в `/srv/monitoring` и включите системный таймер `nodus-disks-health.timer` (экспорт S.M.A.R.T. физических дисков в `/srv/nodus/status/disks-health.json` для раздела «Хранилище» портала) по `docs/runbooks/host-monitoring.md` (`#1349`, `#1609`).

## Откат

- Переключение версии портала за 1 минуту без пересборки:
  `node /opt/nodus-repo/scripts/prod-deploy.mjs --version <предыдущая> --prod-dir /srv/nodus`
- Полное восстановление БД из дампа (только с подтверждением владельца) — см. `docs/runbooks/prod-update.md`.

## Web Push уведомления на телефоны (#1283)

По умолчанию Web Push выключен (`WEB_PUSH_ENABLED=false`, инвариант **I11**): портал не делает исходящих запросов к Apple/Google.

Чтобы включить push-уведомления на iPhone и Android:

1. **Обязателен публичный доверенный HTTPS-домен** (Let's Encrypt или Cloudflare Tunnel). На самоподписанных сертификатах и `tls internal` браузеры блокируют установку PWA и Web Push.
2. **Сгенерируйте пару VAPID-ключей** один раз (при смене ключей всем сотрудникам придётся переподписать устройства):
   ```bash
   docker compose exec api npx web-push generate-vapid-keys
   # или локально:
   pnpm --filter @nodus/api exec web-push generate-vapid-keys
   ```
3. **Заполните в `/srv/nodus/.env`:**
   ```dotenv
   WEB_PUSH_ENABLED=true
   WEB_PUSH_VAPID_PUBLIC_KEY=<публичный-ключ>
   WEB_PUSH_VAPID_PRIVATE_KEY=<приватный-ключ>
   WEB_PUSH_VAPID_SUBJECT=mailto:admin@company.by
   WEB_PUSH_PUBLIC_ORIGIN=https://nodus.company.by
   ```
4. **Проверьте исходящий порт `443/tcp`** с сервера до `https://*.push.apple.com` (Apple APNs) и `https://fcm.googleapis.com` (Google FCM).
5. Перезапустите `api`: `docker compose up -d api`. После этого в мобильном разделе **«Меню → Push-уведомления»** и в настройках колокольчика автоматически появится переключатель включения уведомлений. Памятка для сотрудников — `docs/runbooks/mobile-pwa-install-guide.md`.
