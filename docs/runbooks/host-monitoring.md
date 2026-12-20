# Runbook: мониторинг Linux-хоста Nodus (Beszel)

**Цель:** развернуть независимый лёгкий self-hosted мониторинг ресурсов корпоративного Linux-хоста Nodus на базе **Beszel** (100% zero-cloud, инвариант **I11**, `#1349`): CPU, ОЗУ, Swap, диск + S.M.A.R.T., NVIDIA GPU, статистика по каждому Docker-контейнеру и автоматические алерты на корпоративную почту (SMTP).

**Почему отдельный стек (`/srv/monitoring`), а не экран внутри `nodus_api`:**

- `/var/run/docker.sock` не пробрасывается ни в публичный веб-бэкенд `nodus_api`, ни напрямую в `beszel-agent`: доступ к Docker API изолирован read-only прокси `docker-socket-proxy` (`CONTAINERS=1`, `INFO=1`, `POST=0`) на loopback `127.0.0.1:2375`; сам агент слушает только локальный Unix socket с Ed25519-ключом Hub (`CONTAINER_DETAILS=false`), без выдачи `CAP_SYS_ADMIN` / `CAP_SYS_RAWIO`;
- мониторинг остаётся живым и отправляет алерты, даже если стек Nodus остановлен или перегружен;
- потребление ~30–50 МБ ОЗУ, закреплённые по `@sha256:` образы, `read_only: true`, сброшенные Linux capabilities (`cap_drop: ALL`), шифрование настроек БД (`--encryptionEnv`).

**Предусловия:**

- Linux-хост с Docker Engine + Compose plugin (развёрнут по `docs/runbooks/company-server-setup.md`);
- для S.M.A.R.T. на хосте установлен пакет `smartmontools` (`sudo smartctl --scan` видит диск);
- для мониторинга NVIDIA GPU установлен NVIDIA Container Toolkit (`nvidia-smi` отвечает);
- у администратора есть SSH-доступ к хосту.

## Шаги

### 1. Подготовка каталога `/srv/monitoring`

> **Права каталогов при `cap_drop: ALL`:** контейнеры `nodus_beszel` и `nodus_beszel_agent` работают от `uid=0` без `CAP_DAC_OVERRIDE`. Каталог `beszel_data` (содержит `id_ed25519` и `data.db`) обязан принадлежать `0:0` с правами `0700`; состояние агента и Unix socket вынесены в именованные Docker-тома (`beszel_agent_data`, `beszel_socket`).

```bash
sudo mkdir -p /srv/monitoring/beszel_data
sudo chown "$USER:$USER" /srv/monitoring
sudo chmod 750 /srv/monitoring
sudo chown 0:0 /srv/monitoring/beszel_data
sudo chmod 700 /srv/monitoring/beszel_data

cp /opt/nodus-repo/infra/monitoring/beszel/docker-compose.yml /srv/monitoring/
cp /opt/nodus-repo/infra/monitoring/beszel/docker-compose.nvidia.yml /srv/monitoring/
cp /opt/nodus-repo/infra/monitoring/beszel/.env.example /srv/monitoring/.env
chmod 600 /srv/monitoring/.env
```

Сгенерируйте 32-символьный ключ шифрования настроек (`BESZEL_ENCRYPTION_KEY`) и проверьте `/srv/monitoring/.env`:

```bash
ENC_KEY=$(openssl rand -hex 16)
sed -i "s/^BESZEL_ENCRYPTION_KEY=.*/BESZEL_ENCRYPTION_KEY=${ENC_KEY}/" /srv/monitoring/.env
```

Значения по умолчанию (`BESZEL_LISTEN=127.0.0.1:8090`, `BESZEL_APP_URL=http://127.0.0.1:8090`) **оставьте на loopback** — это исключает перехват паролей и окно first-run takeover из локальной сети.

### 2. Первичный запуск Hub и создание учётки администратора (строго через loopback / SSH-туннель)

```bash
cd /srv/monitoring
docker compose up -d beszel
docker compose ps
```

С рабочей станции администратора откройте зашифрованный SSH-туннель (внешние порты на сервере и в UFW открывать не требуется):

```bash
ssh -L 8090:127.0.0.1:8090 <user>@<SERVER_IP>
```

1. Откройте `http://localhost:8090` в браузере.
2. Создайте учётную запись администратора (e-mail + надёжный пароль).
3. Нажмите **Add System**:
   - **Name:** имя хоста (например `nodus-server`);
   - **Host / IP:** `/beszel_socket/beszel.sock` (локальный Unix socket, TCP-порт агента в сеть не открывается);
   - скопируйте показанный **Public Key** (`KEY`) в `/srv/monitoring/.env`:
     ```dotenv
     BESZEL_KEY=<скопированный-публичный-ключ>
     ```
   - нажмите **Add System** для сохранения узла.

### 3. Запуск локального агента (Docker stats через socket-proxy + опционально NVIDIA GPU)

S.M.A.R.T. физических дисков собирается безопасным хостовым systemd-таймером `scripts/prod-disks-health.mjs` (раздел 7) — выдавать контейнеру `CAP_SYS_ADMIN` / `CAP_SYS_RAWIO` и `/dev/nvme*` не требуется.
Docker-метрики читаются через локальный read-only `socket-proxy` (`127.0.0.1:2375`, `CONTAINERS=1`, `INFO=1`, `POST=0`, `EXEC=0`). Допущение доверия: `nodus-server` — выделенный хост без посторонних локальных пользователей; при необходимости дополнительной изоляции доступ к `127.0.0.1:2375` ограничивается правилом `iptables -m owner`.

```bash
cd /srv/monitoring

# Хост с NVIDIA GPU:
docker compose -f docker-compose.yml -f docker-compose.nvidia.yml up -d

# Базовый вариант без NVIDIA GPU:
# docker compose up -d
```

> Чтобы `docker compose up -d` всегда применял GPU-оверлей без флагов `-f`, добавьте в `/srv/monitoring/.env` строку `COMPOSE_FILE=docker-compose.yml:docker-compose.nvidia.yml`.

### 4. Опциональный прямой веб-доступ без SSH (только HTTPS + IP администраторов)

По умолчанию SSH-туннеля (`127.0.0.1:8090`) достаточно — панель вообще не слушает сеть, а трафик и пароль администратора шифруются SSH.

Если нужен прямой вход в браузере без SSH:

- **Не публикуйте** `BESZEL_LISTEN=<SERVER_IP>:8090` по открытому HTTP на всю офисную подсеть (по HTTP передаются пароль администратора, JWT и `MAIL_SMTP_PASSWORD`).
- Оставьте `BESZEL_LISTEN=127.0.0.1:8090` и проксируйте его через внутренний **HTTPS** vhost/порт локального Caddy (TLS) с доступом в UFW **только** с конкретных адресов администраторов (`<ADMIN_IP>/32` и админ-VPN), без публикации на внешнем шлюзе / Reverse Proxy:
  ```bash
  sudo ufw allow from <ADMIN_IP>/32 to any port <INTERNAL_HTTPS_PORT> proto tcp comment 'Beszel HTTPS (admin)'
  ```

### 5. Настройка SMTP-алертов на корпоративную почту

1. В панели Beszel (через SSH-туннель `http://localhost:8090`) перейдите в **Settings → Notifications** и системные настройки почты (`/_/` → **Settings → Mail settings**).
2. Укажите параметры корпоративного SMTP-сервера (рекомендуется отдельная сервисная учётка или те же параметры `MAIL_SMTP_*`, что в `/srv/nodus/.env`; благодаря `--encryptionEnv` пароль шифруется в `data.db`) и нажмите **Send test email**.
3. Нажмите на иконку колокольчика у узла и включите базовые алерты:
   - **Status (Down):** 1 мин — сервер или агент недоступны;
   - **Disk usage:** ≥ 80% — предупреждение заранее до переполнения диска;
   - **Memory usage:** ≥ 90% (5 мин) — риск OOM-killer;
   - **CPU usage:** ≥ 90% (10 мин) — затяжная перегрузка;
   - **Temperature:** раннее предупреждение о перегреве хоста/GPU (S.M.A.R.T. дисков контролируется хостовым таймером в разделе 7 и вкладке «Хранилище» Nodus).

### 6. Подключение дополнительных серверов компании (опционально)

На любой другой Linux- или Windows-сервер компании можно поставить бинарный `beszel-agent` (без Docker) и подключить его в тот же Hub:

1. В Hub нажмите **Add System**, укажите внутренний IP второго сервера и порт `45876`.
2. Установите агент на целевой сервер с выданным `KEY` и откройте порт `45876/tcp` на целевом сервере строго от `<SERVER_IP>` мониторинга.

### 7. Экспорт S.M.A.R.T. физических дисков в раздел «Хранилище» Nodus (`#1609`)

Чтобы администратор видел остаток ресурса (`%`) и состояние всех физических дисков (`NVMe`, `SSD`, `SAS`, `HDD`) прямо в карточке **Диск сервера** в Nodus без выдачи привилегий и `/dev/*` контейнеру `nodus_api`, на хосте настраивается системный таймер, который раз в 30 минут атомарно обновляет read-only JSON в `/srv/nodus/status/disks-health.json` (в `compose.prod.yaml` каталог `/srv/nodus/status` монтируется в `/run/nodus-status:ro` целиком, поэтому обновления видны контейнеру сразу без перезапуска):

```bash
sudo mkdir -p /srv/nodus/status
sudo chown root:root /srv/nodus/status
sudo chmod 755 /srv/nodus/status

sudo tee /etc/systemd/system/nodus-disks-health.service >/dev/null <<'EOF'
[Unit]
Description=Collect physical disks S.M.A.R.T. health snapshot for Nodus

[Service]
Type=oneshot
ExecStart=/usr/bin/node /opt/nodus-repo/scripts/prod-disks-health.mjs --out /srv/nodus/status/disks-health.json
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/srv/nodus/status
# Опционально для серверов с аппаратным RAID-контроллером:
# Environment="SMARTCTL_EXTRA_DEVICES=/dev/bus/0:megaraid,0;/dev/bus/0:megaraid,1"
EOF

sudo tee /etc/systemd/system/nodus-disks-health.timer >/dev/null <<'EOF'
[Unit]
Description=Refresh Nodus physical disks S.M.A.R.T. snapshot every 30 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=30min
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now nodus-disks-health.timer
sudo systemctl start nodus-disks-health.service
cat /srv/nodus/status/disks-health.json
```

При добавлении, замене или переносе системы на новые диски скрипт автоматически обнаружит актуальное железо через `smartctl --scan-open -j` при следующем запуске таймера; если таймер перестанет обновлять файл более 24 часов, портал подсветит индикатор предупреждением.

## Проверка результата

- `docker ps --filter name=nodus_beszel` — все три контейнера (`nodus_beszel_socket_proxy`, `nodus_beszel` и `nodus_beszel_agent`) в статусе `Up` / `Up (healthy)`.
- Через SSH-туннель `http://localhost:8090` видны графики CPU, ОЗУ, свободное место на диске, GPU (при оверлее NVIDIA) и все контейнеры Nodus (без вывода их логов: `CONTAINER_DETAILS=false`); состояние S.M.A.R.T. физических дисков отображается во вкладке «Хранилище» Nodus (раздел 7).
- Порт `8090` слушает только `127.0.0.1` (`ss -tlnp | grep 8090`), из интернета и общей LAN недоступен.
- Доставлено тестовое письмо-алерт на корпоративную почту.
- После `sudo reboot` все три контейнера поднимаются автоматически (`restart: unless-stopped`).

## Откат

```bash
cd /srv/monitoring && docker compose down
```

Если настраивались опциональные правила UFW для админского HTTPS-порта — удалите их (`sudo ufw delete allow ...`). Основной стек `/srv/nodus` от остановки или удаления мониторинга не зависит.
