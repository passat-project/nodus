# Runbook: обновление прода (Linux-сервер `nodus-server`, `/srv/nodus`)

**Цель:** выкатить выпуск `vX.Y.Z` на боевой прод-контур (`nodus-server`, `/srv/nodus`, домен `nodus.passatproekt.by`, контейнеры `nodus_*`) так, чтобы пользователи получили новую версию и окно «Что нового».

Полный цикл выпуска (сбор изменений, тексты, релизный PR, тег, GitHub Release) — навык `nodus-release`; этот runbook — шаги выкатки, смок и откат. Устройство прода — ADR-0036, `#1221`: на сервере ничего не собирается, версия берётся из готовых образов GHCR, а «что сейчас на проде» определяется `/srv/nodus/.env`.

**Штатный способ выкатки (одной кнопкой):**
- В приватном репозитории `passat-project/nodus-ops` → Actions → **«Обновить портал Nodus»** (`deploy-portal.yml`, self-hosted GitHub Runner на `nodus-server`) или из CLI:
  ```bash
  gh workflow run deploy-portal.yml -R passat-project/nodus-ops -f version=X.Y.Z
  ```
  Скрипт на сервере сам подтянет теги, снимет предрелизный бэкап БД, выкатит `X.Y.Z`, прогонит смок и запишет отчёт.
- **Прямой способ через SSH (`ssh nodus-server`):** команды ниже выполняются на сервере `nodus-server` из `/opt/nodus-repo` с `--prod-dir /srv/nodus`.

**Предусловия:**

- выпуск смержен в `main`, тег `vX.Y.Z` создан и запушен;
- workflow `images` по этому тегу зелёный (образы портала и инфраструктуры в GHCR):
  `gh run list --workflow=images.yml --limit 3`;
- прод-каталог `/srv/nodus` на `nodus-server` существует: `.env` (`0600`), `desktop/`, `backup/`, `caddy/`, `kit/`, `deployments.log`; исходников и `.git` там нет;
- в `/srv/nodus/.env` заданы `NODUS_DESKTOP_DIR=/srv/nodus/desktop` (абсолютный путь, #560) и `COMPOSE_PROFILES=office,caddy` (или временно `office,tunnel`).

## Шаги

1. Проверить, есть ли в выпуске миграции — сравнить каталоги с прошлым тегом:
   ```bash
   git fetch --tags origin
   prev=$(git describe --tags --abbrev=0 --match 'v*' vX.Y.Z^)
   git diff --name-only "$prev..vX.Y.Z" -- apps/api/prisma/migrations/
   ```
   Пусто — миграций в выпуске нет. Не пусто — **сначала бэкап БД** (файл
   вне репо):
   ```bash
   node /opt/nodus-repo/scripts/prod-backup.mjs --mode pre-release --prod-dir /srv/nodus
   ```
   «No pending migrations» в логе — не доказательство: применённость
   верифицируется по `_prisma_migrations` (список = локальные миграции
   `apps/api/prisma/migrations/`).
2. Проверить выкатку без изменений на хосте:
   ```bash
   cd /opt/nodus-repo && node scripts/prod-deploy.mjs --version X.Y.Z --prod-dir /srv/nodus --dry-run
   ```
   Скрипт проверяет `.env`, достаёт kit версии из тега и прогоняет
   `docker compose config --quiet`; `.env`, образы и контейнеры не трогаются.
3. Выкатить:
   ```bash
   cd /opt/nodus-repo && node scripts/prod-deploy.mjs --version X.Y.Z --prod-dir /srv/nodus
   ```
   Что происходит: kit `/srv/nodus/kit/vX.Y.Z` собирается из тега
   (`git show`, рабочее дерево не трогается) → `NODUS_VERSION` и
   content-hash-теги инфраструктуры `NODUS_POSTGRES_TAG`/`NODUS_OCR_TAG`
   пишутся в `.env` → `config --quiet` → `pull web api gateway postgres
   [ocr]` (инфраструктура — по content-hash-тегу) → проверка привязки
   образов портала к коммиту тега и `org.nodus.infra.contentHash` у
   postgres/ocr → `up -d` → ожидание `healthy` (до 180 с) → обязательный
   смок → строка в `deployments.log` с digest → автоочистка старых образов
   Nodus (оставляет текущую и 2 последние прошлые версии каждого репозитория;
   не запускается при `--dry-run`, `--current` и откате, #1777). Сборки на хосте нет. Тег на
   `origin` не должен быть перемещён, а label
   `org.opencontainers.image.revision` вытянутых образов портала — совпадать
   с коммитом тега: kit и образы обязаны быть одной поставкой. У
   инфраструктурных образов проверяется `org.nodus.infra.contentHash`,
   потому что их тег не равен версии портала. Повторная выкатка версии
   сверяется ещё и с digest первой выкатки (`kit/vX.Y.Z/digests.json`).
   Если `infra/postgres` и `infra/ocr` не менялись, content-hash-теги
   совпадают с прошлым релизом, и `docker compose up -d` НЕ пересоздаёт
   `nodus_postgres`/`nodus_ocr` — простой сокращается до переключения
   web/api/gateway. Ручная правка `NODUS_POSTGRES_TAG`/`NODUS_OCR_TAG` в
   `.env` запрещена: их пишет `prod-deploy.mjs` из тега.
   **Первый релиз после перехода на content-hash-теги:** в summary прогона
   `images` для каждого `infra-…` записан digest (если тег уже существовал,
   сборка пропущена — digest всё равно выводится). После выкатки сверьте
   digest `postgres`/`ocr` в `deployments.log` с этим summary; расхождение —
   стоп и разбор registry, это признак подмены ранее опубликованного образа.
4. Дождаться итога смока в выводе. Красный смок = выкатка не принята, скрипт
   печатает команду отката.
5. Бэкфилл поисковой проекции (#952) — один раз после выкатки выпуска с
   поиском (идемпотентно, повторный прогон строк не меняет):
   ```bash
   docker exec nodus_api node apps/api/dist/modules/search/cli/reindex.js
   docker exec nodus_postgres psql -U nodus -d nodus -c "SELECT count(*) FROM search_documents"
   ```
   Второй счётчик должен быть > 0; окно поиска на проде отдаёт строки
   (проверка владельцем живым взглядом: Ctrl+K).
6. Включение Web Push на телефоны (#1283, однократно на сервер — по умолчанию выключено, `WEB_PUSH_ENABLED=false`):
   сгенерировать пару VAPID-ключей (`docker exec nodus_api npx web-push generate-vapid-keys`), добавить в `/srv/nodus/.env` переменные `WEB_PUSH_ENABLED=true`, `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT`, `WEB_PUSH_PUBLIC_ORIGIN=https://<домен>` и перезапустить `api`. Подробная инструкция и проверка портов — в `docs/runbooks/company-server-setup.md` (раздел «Web Push уведомления на телефоны»), памятка для сотрудников — `docs/runbooks/mobile-pwa-install-guide.md`.
7. Экспорт S.M.A.R.T. физических дисков для вкладки «Хранилище» (#1609, однократно на сервер):
   проверить на хосте активность таймера `systemctl is-active nodus-disks-health.timer` и наличие файла `/srv/nodus/status/disks-health.json` (каталог `/srv/nodus/status` монтируется в `nodus_api` как `/run/nodus-status:ro`, поэтому без таймера кнопка ресурса дисков в интерфейсе не появляется). Если таймер не настроен — создать и запустить `nodus-disks-health.service` и `nodus-disks-health.timer` по `docs/runbooks/host-monitoring.md` (раздел «Экспорт S.M.A.R.T. физических дисков»).

Миграции БД применяет api при старте (`prisma migrate deploy` в CMD образа) —
отдельной команды нет.

## Смок (только чтение — создавать данные и гонять пробы на проде запрещено)

`prod-deploy.mjs` запускает смок сам; вручную (например, после перезагрузки):

```bash
node scripts/prod-smoke.mjs                           # главная, api, манифест оболочки, установщик
curl -fsS http://localhost:3001/api/v1/health          # api жив, JSON 200
docker exec nodus_web sh -c "grep -l 'releases/X.Y.Z.json' /usr/share/nginx/html/assets/*.js" \
  | head -1                                             # бандл несёт новый выпуск
docker logs --since 5m nodus_api 2>&1 | grep -iE "error|migrat" | tail -20
```

`prod-smoke.mjs` проверяет то, чего старый чеклист не видел: `/desktop/latest.json`
отдаётся, URL установщика абсолютный, файл скачивается. Сверка версии оболочки
(`--desktop-version`) — отдельная операция при выпуске самой оболочки (runbook
`desktop-deploy.md`): версия оболочки 1.0.x и версия портала vX.Y.Z — разные
шкалы. Портал без раздачи оболочки — флаг `--allow-no-desktop`.

Последняя команда — только у выпусков с текстами «Что нового» (технический
выпуск JSON не добавляет).

## Откат

Выпуск сломал прод (контейнер не healthy, смок красный):

1. `node /opt/nodus-repo/scripts/prod-deploy.mjs --version <предыдущая> --prod-dir /srv/nodus` (или кнопка `deploy-portal.yml` в `passat-project/nodus-ops`) — переключение на прошлые образы без пересборки (предыдущая версия — в `/srv/nodus/deployments.log`).
2. **Миграции назад не откатываются** (только вперёд, навык
   `prisma-migrations`): expand-миграции (новые таблицы/колонки) старому коду
   не мешают; если выпуск содержал не-expand изменение (drop/rename, например
   `20270101100000_assistant_context_checkpoints`) — простой откат
   `--version <предыдущая>` несовместим со схемой БД и требует восстановления
   из предрелизного `pg_dump` бэкапа (`pre-YYYYMMDD-HHMMSS.sql.gz`), STOP & ASK владельца.
3. Доклад владельцу + issue `type:bug` с механизмом; тег сломанного выпуска не
   удаляется (история), исправление выходит следующим патчем.

## Прерванная миграция (api не стартует, P3009)

Симптом: после выкатки `nodus_api` не выходит в `healthy` и рестартит; в логе
`Error: P3009` — «migrate found failed migrations in the target database, new
migrations will not be applied». Контейнер убит (kill/OOM/перезагрузка)
посреди `prisma migrate deploy`, и в `_prisma_migrations` осталась строка без
`finished_at`. Остальной портал жив, api — нет; дальнейшие миграции не
применяются.

1. Диагностика — какая миграция прервана и что она успела применить:
   ```bash
   docker logs --tail 200 nodus_api 2>&1 | grep -E "P3009|migration"
   docker exec nodus_postgres psql -U <pguser> -d <db> -c \
     "SELECT migration_name, started_at, finished_at, rolled_back_at FROM \"_prisma_migrations\" ORDER BY started_at DESC LIMIT 5;"
   ```
   Прерванная — запись с пустыми `finished_at` и `rolled_back_at`. Её SQL —
   `apps/api/prisma/migrations/<migration_name>/migration.sql`; сверьте с
   фактической схемой (`\d <таблица>` в psql), успела ли миграция что-то
   изменить.
2. Миграция не успела ничего изменить — пометить её откаченной; api при
   следующем старте применит её заново. Команда — из образа api одноразовым
   контейнером (работает, даже когда api рестартит в цикле):
   ```bash
   docker run --rm --network nodus_net \
     -e DATABASE_URL="postgresql://<pguser>:<пароль>@nodus_postgres:5432/<db>" \
     --entrypoint sh ghcr.io/passat-project/nodus-api:<версия> \
     -c 'cd apps/api && ./node_modules/.bin/prisma migrate resolve --rolled-back <migration_name>'
   node scripts/prod-deploy.mjs --version X.Y.Z
   ```
   Если же объекты миграции применены вручную и совпадают со схемой —
   вместо `--rolled-back` используется `migrate resolve --applied
   <migration_name>` (Prisma CLI reference, `migrate resolve`).
3. Миграция изменила часть схемы и повторно не применяется (например,
   таблица уже создана) — **восстановление из дампа**: крайняя мера, теряются
   данные, записанные после снятия дампа. Только со STOP & ASK владельца:
   ```bash
   docker stop nodus_api
   docker exec nodus_postgres psql -U <pguser> -d postgres \
     -c 'DROP DATABASE <db> WITH (FORCE);' -c 'CREATE DATABASE <db> OWNER <pguser>;'
   gunzip -c /srv/nodus/backup/pre-<дата>.sql.gz | \
     docker exec -i nodus_postgres psql -U <pguser> -d <db>
   node /opt/nodus-repo/scripts/prod-deploy.mjs --version X.Y.Z --prod-dir /srv/nodus
   ```
   Дамп — из шага 1 (снимается до миграции). Дамп отсутствует — STOP: ручная
   доводка схемы только вместе с владельцем.
4. Записать в issue механизм и выполненные шаги; тег выпуска не удаляется,
   исправление выходит следующим патчем (как в «Откат»).

## Перезагрузка хоста

На боевом Linux-сервере `nodus-server` контейнеры (включая Caddy) имеют `restart: unless-stopped` и поднимаются автоматически после перезагрузки ОС за ~1–2 минуты (`company-server-setup.md`). Проверка: `gh workflow run server-maintenance.yml -R passat-project/nodus-ops -f action=smoke` или `node /opt/nodus-repo/scripts/prod-smoke.mjs` на сервере. Для резервного dev/демо-контура с профилем `tunnel` на Windows — `host-reboot.md`.
