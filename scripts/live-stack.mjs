#!/usr/bin/env node
/* eslint-disable nodus-internal/max-lines-warn -- оркестратор live-stack держит единый сценарий up/down/bootstrap; разрез затруднял бы аварийную диагностику контура */
/**
 * Песочница агента — контур разработки ветки (ADR-0002, карта портов в
 * AGENTS.md): api :3011 + gateway :3012 + web :4173 (non-mock). Режимы web
 * (#247): `up --dev` — vite dev-сервер (правки фронта видны за секунды, цикл
 * приёмки и правок), `up` / `up --preview` — собранная копия (финальная
 * проверка перед вердиктом владельцу). Исключение «песочница non-mock» —
 * `up --dev --mock <домены|all>` (#431, ADR-0001): UI-чекпоинт ДО бэкенда —
 * MSW в vite dev, вход любыми данными; пробы поведения и e2e — без моков.
 * Живой стек для приёмки владельцем и локальных e2e; прод-контейнеры docker
 * НЕ трогает. PID-файл .live-stack/pids.json убивает «сирот» прошлых сессий:
 * перед up порты проверяются, чужой процесс на порту = громкая ошибка, а не
 * молчаливый EADDRINUSE свежеподнятого.
 *
 * Команды: up [--dev] [--mock <домены|all>] | up [--preview] | down | status |
 * bootstrap (pnpm live-stack <команда>).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { dbName, loadDotEnv, sandboxMailEnv, sandboxSecrets } from './live-stack-env.mjs';
import { replaceDatabaseName, resolveLiveStackInstance } from './live-stack-instance.mjs';
import { mockEnvOf } from './live-stack-mock.mjs';
import { printStatus } from './live-stack-status.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, '.live-stack');
const PID_FILE = path.join(STATE_DIR, 'pids.json');
const MODE_FILE = path.join(STATE_DIR, 'mode');
/** Единый источник тестовых пользователей сред (#247): CI, песочница, e2e. */
const E2E_USERS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/e2e/e2e-users.json'), 'utf8'));

const INSTANCE = resolveLiveStackInstance({ root: ROOT });
const PORTS = INSTANCE.ports;
const HEALTH = {
  api: `http://127.0.0.1:${PORTS.api}/api/v1/health/ready`,
  gateway: `http://127.0.0.1:${PORTS.gateway}/health`,
  web: `http://127.0.0.1:${PORTS.web}/`,
};

/** Прослушивает ли кто-то порт (connect-проба; ошибка соединения = свободен). */
function portBusy(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

function pidAlive(pid) {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPids() {
  try {
    return JSON.parse(fs.readFileSync(PID_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

async function waitHealthy(name, url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      /* ещё поднимается */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    `${name} did not become healthy in ${Math.round(timeoutMs / 1000)}s (${url}) - see .live-stack/${name}.log`,
  );
}

/** Запуск: прямой node-процесс без shell-цепочек (PID = сам сервис). */
function startService(name, args, env, cwd = ROOT) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const log = fs.openSync(path.join(STATE_DIR, `${name}.log`), 'w');
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  return child.pid;
}

function viteBin() {
  // Резолв из пакета web (pnpm-симлинки) — без pnpm/cmd-цепочек в процессах.
  const require = createRequire(path.join(ROOT, 'apps/web/package.json'));
  return path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
}

function run(command, args = [], env = process.env) {
  const r = spawnSync(command, args, { cwd: ROOT, shell: true, stdio: 'inherit', env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Идемпотентный бутстрап изолированной БД песочницы (#178): создать
 *  БД instance (`nodus_night` у main, `nodus_night_<slug>` у worktree), если
 *  нет -> применить миграции -> сид (роли, флаги, CI-
 *  night-пользователи для проб (scripts/night-users.mjs). Работает и как
 *  авто-шаг `up`, и как отдельная команда `pnpm live-stack bootstrap`. */
function bootstrapNight(env, instance = INSTANCE) {
  const user = env.POSTGRES_USER ?? 'nodus';
  const database = instance.database;
  const probe = spawnSync(
    `docker exec nodus_postgres psql -U ${user} -tAc "SELECT 1 FROM pg_database WHERE datname='${database}'"`,
    { shell: true, encoding: 'utf8' },
  );
  if (probe.status !== 0) {
    console.warn(
      'sandbox: не удалось проверить nodus_night через docker (docker не запущен?).\n' +
        'Продолжаю — если api не станет healthy, см. навык nodus-dev-testing (bootstrap).',
    );
    return;
  }
  if (probe.stdout.trim() !== '1') {
    console.log(`sandbox: создаю изолированную БД ${database} (однократно)...`);
    const created = spawnSync(
      `docker exec nodus_postgres psql -U ${user} -c "CREATE DATABASE ${database}"`,
      {
        shell: true,
        stdio: 'inherit',
      },
    );
    if (created.status !== 0) process.exit(created.status ?? 1);
  }
  console.log(`sandbox: миграции ${database} (idempotent)...`);
  run('pnpm --filter @nodus/api exec prisma migrate deploy', [], {
    ...process.env,
    DATABASE_URL: env.DATABASE_URL,
  });
  // Пользователи с ПУБЛИЧНЫМИ паролями (сид, night-a/b) — ТОЛЬКО в
  // авто-изолированной БД instance: на любой другой БД (SANDBOX_ON_PROD,
  // явный DATABASE_URL у bootstrap) они перезаписали бы пароль боевого
  // admin@nodus.by и завели бы известные учётки в проде.
  if (dbName(env.DATABASE_URL ?? '') !== database) {
    console.warn(`sandbox: БД не ${database} — сид и night-пользователи пропущены.`);
    return;
  }
  // Клиент Prisma (gitignored) — до сида: свежий клон/worktree или смена
  // схемы на ветке, а `build` (generate) идёт позже бутстрапа.
  run('pnpm --filter @nodus/api db:generate');
  console.log(`sandbox: сид ${database} — роли, флаги, пользователи e2e (idempotent)...`);
  run('pnpm --filter @nodus/api db:seed', [], {
    ...process.env,
    DATABASE_URL: env.DATABASE_URL,
    SEED_ADMIN_PASSWORD: E2E_USERS.admin.password,
    SEED_DEMO_PASSWORD: E2E_USERS.second.password,
  });
  console.log('sandbox: night-пользователи для проб (idempotent)...');
  run('node scripts/night-users.mjs', [], {
    ...process.env,
    DATABASE_URL: env.DATABASE_URL,
    NODUS_NIGHT_DB: database,
  });
}

async function up(mode, mock) {
  const existing = Object.entries(readPids()).filter(([, pid]) => pidAlive(pid));
  if (existing.length > 0) {
    console.error(
      `live-stack already running (${existing.map(([n, p]) => `${n}=${p}`).join(', ')}). Run first: pnpm live-stack down`,
    );
    process.exit(1);
  }
  for (const [name, port] of Object.entries(PORTS)) {
    if (await portBusy(port)) {
      console.error(
        `Port :${port} (${name}) is taken by a FOREIGN process (likely an orphan of a past session).\n` +
          `Find and kill it: netstat -ano | findstr :${port}  ->  taskkill /PID <pid> /F`,
      );
      process.exit(1);
    }
  }

  // Конвертер песочницы (план-Б #56, Р10) — shared stateless-сервис на
  // loopback, как PostgreSQL/Redis: данными не владеет, поэтому несколько
  // instance live-stack (#1115) могут использовать его одновременно. Прод-
  // конвертер остаётся во internal-сети без портов.
  run('docker compose --profile sandbox up -d gotenberg-sandbox', [], { ...process.env });

  // Изоляция песочницы (#178/#1115): без явного env процесса
  // песочница САМА уходит на БД/Redis своего instance — из .env
  // (там прод-значения) конструируем песочные. Явный env процесса главнее;
  // осознанный прогон против прода — SANDBOX_ON_PROD=1 (не рекомендуется:
  // два outbox-диспетчера на одной БД воруют события, пробные данные — в прод).
  const dotenv = loadDotEnv(ROOT);
  const base = { ...dotenv, ...process.env };
  if (!process.env.DATABASE_URL && base.DATABASE_URL) {
    const rewritten = replaceDatabaseName(base.DATABASE_URL, INSTANCE.database);
    if (rewritten !== base.DATABASE_URL) {
      base.DATABASE_URL = rewritten;
      console.log(
        `sandbox: DATABASE_URL -> ${INSTANCE.database} (авто-изоляция instance ${INSTANCE.slug}; прод — только SANDBOX_ON_PROD=1)`,
      );
    }
  }
  if (!process.env.REDIS_URL && base.REDIS_URL) {
    // Суффикс БД обязателен: без него redis-клиент сидит в db0 = ПРОД-редис —
    // два издателя одного стрима событий крадут fanout друг у друга.
    const rewritten = base.REDIS_URL.replace(
      /^(rediss?:\/\/[^/?#]*)(\/\d+)?([?#].*)?$/,
      `$1/${INSTANCE.redisDb}$3`,
    );
    if (rewritten !== base.REDIS_URL) {
      base.REDIS_URL = rewritten;
      console.log(
        `sandbox: REDIS_URL -> db${INSTANCE.redisDb} (авто-изоляция стрима/очередей instance ${INSTANCE.slug})`,
      );
    }
  }
  if (dbName(base.DATABASE_URL ?? '') === 'nodus' && !process.env.SANDBOX_ON_PROD) {
    console.error(
      `DATABASE_URL указывает на прод-базу 'nodus' (${base.DATABASE_URL.replace(/\/\/[^@]*@/, '//***@')}).\n` +
        `Песочница live-stack работает на изолированной БД nodus_night (авто при запуске без env).\n` +
        `Осознанный запуск против прода (не рекомендуется): SANDBOX_ON_PROD=1.`,
    );
    process.exit(1);
  }
  bootstrapNight(base);
  // Свои секреты подписи (#247): явный env процесса главнее (осознанный запуск).
  const secrets = sandboxSecrets(dotenv, STATE_DIR);
  if (!process.env.JWT_SECRET) base.JWT_SECRET = secrets.JWT_SECRET;
  if (!process.env.STORAGE_URL_SECRET) base.STORAGE_URL_SECRET = secrets.STORAGE_URL_SECRET;
  // Итоговое значение, а не только сгенерированное: прод-секрет мог прийти
  // и из env процесса (`set -a; . .env`).
  for (const key of ['JWT_SECRET', 'STORAGE_URL_SECRET']) {
    if (base[key] && base[key] === dotenv[key] && !process.env.SANDBOX_ON_PROD) {
      console.error(`${key} песочницы совпадает с .env (прод) — уберите его из env процесса.`);
      process.exit(1);
    }
  }

  console.log(`Building api + gateway${mode === 'preview' ? ' + web (non-mock)' : ''}...`);
  run('pnpm --filter @nodus/api build');
  run('pnpm --filter @nodus/gateway build');
  if (mode === 'preview') {
    // Прямой vite build: non-mock явно (turbo-кэш тоже видит env — turbo.json —
    // но здесь не хотим пересобирать остальной граф).
    // VITE_SANDBOX_DEV_UI (#257): страница дизайн-системы `/dev/ui` нужна
    // владельцу на песочнице (preview `:4173`) — в прод-сборку она не попадает:
    // флаг выставляется только здесь, прод-CI/docker его не получает.
    run('pnpm --filter @nodus/web exec vite build', [], {
      ...process.env,
      VITE_API_MOCK: 'false',
      VITE_SANDBOX_DEV_UI: '1',
    });
  }

  const pids = {
    api: startService('api', ['apps/api/dist/main.js'], {
      ...base,
      API_PORT: String(PORTS.api),
      NODE_ENV: 'development',
      COOKIE_SECURE: 'false',
      // Песочница не блокирует «Режим администратора» по IP (#2018).
      ADMIN_ALLOWED_CIDRS: '',
      // TLS песочницы: на dev-хосте Kaspersky перехватывает HTTPS (его корень
      // стоит в хранилище Windows), а Node по умолчанию доверяет только
      // ВСТРОЕННОМУ списку Mozilla → внешние вызовы api (провайдер моделей,
      // Exa, почта) падают с `self-signed certificate in certificate chain`.
      // `NODE_USE_SYSTEM_CA=1` — штатный механизм Node (v22.19+/v24.6+,
      // https://nodejs.org/learn/http/enterprise-network-configuration):
      // проверка сертификата ОСТАЁТСЯ включённой, добавляются лишь корни ОС
      // (не путать с NODE_TLS_REJECT_UNAUTHORIZED=0 — тот отключает проверку).
      // Только песочница: прод-контейнеры запускаются своим compose и живут
      // в контуре без Kaspersky.
      NODE_USE_SYSTEM_CA: '1',
      // e2e-прогоны подряд с двух браузеров выбивают дефолт 3000/мин с NAT-IP.
      RATE_LIMIT_MAX: '30000',
      // Почтовый контур песочницы — только тестовые ящики (MAIL_TEST_* / SYSTEM_MAIL_TEST_*),
      // изоляция и анти-брутфорс Kerio: live-stack-env.sandboxMailEnv.
      ...sandboxMailEnv(base, PORTS.web),
      // ONLYOFFICE (#138): documentserver-контейнер (compose profile office)
      // ходит за файлами/колбэками на ЭТОТ api — адрес хоста из контейнера.
      OFFICE_API_INTERNAL_URL: `http://host.docker.internal:${PORTS.api}`,
      // Gotenberg (#139, производные): api на хосте — loopback-порт compose.
      GOTENBERG_URL: 'http://127.0.0.1:3100',
    }),
    gateway: startService('gateway', ['apps/gateway/dist/main.js'], {
      ...base,
      GATEWAY_PORT: String(PORTS.gateway),
    }),
    web: startService(
      'web',
      [
        viteBin(),
        // dev: vite dev-сервер (HMR, dist не пишет — инцидент «мок-сборка
        // перетирала dist» не рецидивирует); preview: собранная копия.
        ...(mode === 'dev' ? [] : ['preview']),
        '--host',
        '127.0.0.1',
        '--port',
        String(PORTS.web),
        '--strictPort',
      ],
      {
        ...base,
        // Песочница всегда живая: в dev-режиме VITE_API_MOCK из .env (моки
        // dev-сервера владельца) перекрывается env процесса (приоритет vite).
        // Моки — только явный `--dev --mock` (#431); иначе песочница живая.
        // `all` — это `true` (контракт разбора VITE_API_MOCK), не имя домена.
        VITE_API_MOCK: mock === 'all' ? 'true' : (mock ?? 'false'),
        NODUS_API_DEV_TARGET: `http://127.0.0.1:${PORTS.api}`,
        NODUS_GATEWAY_DEV_TARGET: `http://127.0.0.1:${PORTS.gateway}`,
        // Автономный dev-вход `/__sandbox/login` (#1886): включается ТОЛЬКО в
        // dev-песочнице на изолированной БД `nodus_night*` (fail-closed `'0'`
        // перебивает любое унаследованное значение из `.env` или `process.env`).
        NODUS_SANDBOX_DEV_LOGIN:
          mode === 'dev' &&
          !process.env.SANDBOX_ON_PROD &&
          dbName(base.DATABASE_URL ?? '') === INSTANCE.database
            ? '1'
            : '0',
      },
      path.join(ROOT, 'apps/web'),
    ),
  };
  fs.writeFileSync(PID_FILE, JSON.stringify(pids, null, 2));
  fs.writeFileSync(MODE_FILE, mock ? `${mode}+mock:${mock}` : mode);

  console.log('Waiting for stack health...');
  await waitHealthy('api', HEALTH.api, 60_000);
  await waitHealthy('gateway', HEALTH.gateway, 30_000);
  await waitHealthy('web', HEALTH.web, 30_000);
  console.log(
    `Ready (${mode}${mock ? `, моки: ${mock}` : ''}; instance ${INSTANCE.slug}, db ${INSTANCE.database}): web http://127.0.0.1:${PORTS.web} ` +
      `(api :${PORTS.api}, gateway :${PORTS.gateway}); logs in .live-stack/`,
  );
}

function killTree(pid) {
  if (process.platform === 'win32') {
    // Одной строкой: shell=true + массив аргументов = DeprecationWarning.
    spawnSync(`taskkill /PID ${pid} /T /F`, { shell: true });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      /* уже ушёл */
    }
  }
}

function down() {
  let stopped = 0;
  for (const [name, pid] of Object.entries(readPids())) {
    if (pidAlive(pid)) {
      killTree(pid);
      console.log(`stopped ${name} (pid ${pid})`);
      stopped += 1;
    }
  }
  fs.rmSync(PID_FILE, { force: true });
  fs.rmSync(MODE_FILE, { force: true });
  // Gotenberg-sandbox — stateless shared service нескольких instance (#1115):
  // как PostgreSQL/Redis, после down остаётся жить; иначе остановка одного
  // контура ломала бы конвертацию соседнего.
  console.log(
    stopped === 0 ? 'Stack was not running (no/empty PID file).' : `Stopped processes: ${stopped}`,
  );
}

async function status() {
  const pids = readPids();
  const alive = Object.values(pids).some(pidAlive);
  const mode = fs.existsSync(MODE_FILE) && alive ? fs.readFileSync(MODE_FILE, 'utf8') : null;
  await printStatus({ pids, pidAlive, portBusy, ports: PORTS, mode });
}

const command = process.argv[2];
try {
  if (command === 'up') {
    const mock = mockEnvOf(process.argv);
    const dev = process.argv.includes('--dev');
    if (mock && !dev) {
      console.error('моки работают только в vite dev (#171): используйте `up --dev --mock …`');
      process.exit(1);
    }
    await up(dev ? 'dev' : 'preview', mock);
  } else if (command === 'down') down();
  else if (command === 'status') await status();
  else if (command === 'bootstrap') {
    // Ручной бутстрап изоляции (up делает это сам): env — как у up.
    const dotenv = loadDotEnv(ROOT);
    const env = { ...dotenv, ...process.env };
    if (!process.env.DATABASE_URL && env.DATABASE_URL) {
      env.DATABASE_URL = replaceDatabaseName(env.DATABASE_URL, INSTANCE.database);
    }
    bootstrapNight(env);
  } else {
    console.error(
      'Usage: pnpm live-stack <up [--dev] [--mock <домены|all>] [--instance slug] [--slot 1..8] | up [--preview] | down | status | bootstrap>',
    );
    process.exit(1);
  }
} catch (error) {
  console.error(`live-stack: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
