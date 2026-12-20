#!/usr/bin/env node
// Смок прода (#562, #1348, #1706 W17-26): обязательный шаг каждой выкатки.
// Самодостаточный файл (без локальных импортов): `prod-deploy.mjs` извлекает
// этот скрипт целиком в `/srv/nodus/kit/<tag>/prod-smoke.mjs`.
//
// Проверяет:
//  1. главную страницу (`GET ${base}` + маркер SPA `<div id="root"` / `<title>`);
//  2. сквозной публичный readiness `Caddy/Cloudflare → nginx → nodus_api`
//     (`GET ${base}/api/v1/health/ready`) — проверяет БД, Redis и прокси;
//  3. прямой readiness контейнера API (`GET ${api}/api/v1/health/ready`, если не `--no-api`);
//  4. сквозной WebSocket-шлюз (`GET ${base}/socket.io/?EIO=4&transport=polling` → `0{`);
//  5. раздачу десктоп-оболочки (`/desktop/latest.json`, совпадение origin/https NSIS-URL и скачивание).
//
//   node scripts/prod-smoke.mjs --base https://nodus.passatproekt.by
//        [--api http://127.0.0.1:3001 | --no-api]
//        [--desktop-version X.Y.Z] [--allow-no-desktop]

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Минимальный размер валидного NSIS-установщика оболочки, байт. */
export const MIN_INSTALLER_BYTES = 1024 * 1024;
/** Стандартный таймаут HTTP-запросов смока (главная, health, socket.io, манифест), мс. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
/** Расширенный таймаут скачивания NSIS-установщика (~10–30 МБ), мс. */
export const INSTALLER_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Выполняет все проверки смока прода и возвращает структурированный итог.
 * Принимает инъекцию `fetchImpl` и порогов для детерминированных юнит-тестов.
 */
export async function runProdSmoke({
  base,
  api = 'http://127.0.0.1:3001',
  checkApi = true,
  expectedVersion = null,
  allowNoDesktop = false,
  fetchImpl = globalThis.fetch,
  minInstallerBytes = MIN_INSTALLER_BYTES,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  installerTimeoutMs = INSTALLER_REQUEST_TIMEOUT_MS,
} = {}) {
  const rawBase = String(base ?? '').trim();
  if (!rawBase) {
    throw new Error('не задан базовый URL портала (--base или NODUS_PUBLIC_URL / APP_PUBLIC_URL)');
  }
  const baseUrl = new URL(rawBase);
  /** Нормализованный базовый URL портала без хвостового слэша. */
  const normalizedBase = rawBase.replace(/\/+$/, '');
  /** Нормализованный прямой URL контейнера API без хвостового слэша. */
  const normalizedApi = String(api).replace(/\/+$/, '');
  /** Накопленный список результатов проверок. */
  const results = [];

  /** Добавляет строку результата проверки в итоговую таблицу. */
  function record(name, ok, detail) {
    results.push({ name, ok, detail });
  }

  /** Выполняет HTTP GET с таймаутом и фиксирует сетевую ошибку в таблице смока. */
  async function request(url, { timeoutMs = requestTimeoutMs, label } = {}) {
    try {
      const response = await fetchImpl(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return {
        ok: true,
        status: response.status,
        headers: response.headers,
        text: () => (typeof response.text === 'function' ? response.text() : Promise.resolve('')),
        json: () => response.json(),
        arrayBuffer: () => response.arrayBuffer(),
      };
    } catch (error) {
      record(label ?? new URL(url).pathname, false, error.message);
      return { ok: false };
    }
  }

  /** Проверяет доступность главной HTML-страницы портала и наличие SPA-маркера. */
  async function checkMainPage() {
    const response = await request(normalizedBase, { label: 'главная страница' });
    if (!response.ok) return;
    const type = response.headers.get('content-type') ?? '';
    const html = await response.text().catch(() => '');
    const hasAppMarker = /<div\s+id=["']root["']|<title>[^<]*Nodus/i.test(html);
    record(
      'главная страница',
      response.status === 200 && type.includes('text/html') && hasAppMarker,
      `HTTP ${response.status}, ${type}${hasAppMarker ? '' : ' (нет маркера SPA Nodus)'}`,
    );
  }

  /** Проверяет readiness-эндпоинт `/api/v1/health/ready` (реальная готовность БД и Redis). */
  async function checkReadinessEndpoint(url, label) {
    const response = await request(url, { label });
    if (!response.ok) return;
    const status = await response
      .json()
      .then((body) => body?.status ?? null)
      .catch(() => null);
    record(
      label,
      response.status === 200 && status === 'ok',
      `HTTP ${response.status}, status ${status ?? '—'}`,
    );
  }

  /** Проверяет сквозной маршрут WebSocket-шлюза (`/socket.io/?EIO=4&transport=polling`). */
  async function checkSocketIo() {
    const label = 'публичный ws: socket.io';
    const response = await request(`${normalizedBase}/socket.io/?EIO=4&transport=polling`, {
      label,
    });
    if (!response.ok) return;
    const body = await response.text().catch(() => '');
    const handshakeOk = response.status === 200 && body.startsWith('0{');
    record(
      label,
      handshakeOk,
      `HTTP ${response.status}${handshakeOk ? ', Engine.IO handshake ok' : ', неожиданный ответ'}`,
    );
  }

  /** Проверяет манифест `/desktop/latest.json`, совпадение origin/схемы NSIS-URL и скачивание. */
  async function checkDesktop() {
    const manifestUrl = `${normalizedBase}/desktop/latest.json`;
    const response = await request(manifestUrl, { label: 'манифест оболочки' });
    if (!response.ok) return;

    if (response.status === 404 && allowNoDesktop) {
      record('раздача оболочки', true, 'манифеста нет — пропущено (--allow-no-desktop)');
      return;
    }

    const manifest = await response.json().catch(() => null);
    const versionOk = Boolean(manifest?.version);
    const versionMatches = !expectedVersion || manifest?.version === expectedVersion;
    record(
      'манифест оболочки',
      response.status === 200 && versionOk && versionMatches,
      `HTTP ${response.status}, version ${manifest?.version ?? '—'}${
        expectedVersion ? ` (ожидалась ${expectedVersion})` : ''
      }`,
    );

    const nsis = manifest?.platforms?.['windows-x86_64-nsis'];
    const url = String(nsis?.url ?? '');
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch {
      parsedUrl = null;
    }
    const protocolOk =
      parsedUrl !== null &&
      (baseUrl.protocol === 'https:'
        ? parsedUrl.protocol === 'https:'
        : parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:');
    const originOk = parsedUrl !== null && parsedUrl.origin === baseUrl.origin;
    const urlOk = Boolean(nsis) && protocolOk && originOk;
    record(
      'манифест: NSIS-URL',
      urlOk,
      !nsis
        ? 'нет платформы windows-x86_64-nsis'
        : urlOk
          ? url
          : `${url} (ожидался origin ${baseUrl.origin})`,
    );
    if (!urlOk) return;

    const installer = await request(url, {
      timeoutMs: installerTimeoutMs,
      label: 'установщик скачивается',
    });
    if (!installer.ok) return;
    let size = 0;
    let readError = null;
    try {
      size = (await installer.arrayBuffer()).byteLength;
    } catch (error) {
      readError = error.message;
    }
    record(
      'установщик скачивается',
      !readError && installer.status === 200 && size > minInstallerBytes,
      readError
        ? `HTTP ${installer.status}, ошибка загрузки: ${readError}`
        : `HTTP ${installer.status}, ${(size / 1024 / 1024).toFixed(1)} МБ`,
    );
  }

  await checkMainPage();
  // Сквозной readiness через Caddy/Cloudflare → nginx → api: проверяет БД, Redis и прокси (W17-26).
  await checkReadinessEndpoint(
    `${normalizedBase}/api/v1/health/ready`,
    'публичный api: health/ready',
  );
  // Прямая проверка readiness контейнера API: отделяет падение API от поломки прокси.
  if (checkApi) {
    await checkReadinessEndpoint(
      `${normalizedApi}/api/v1/health/ready`,
      'прямой api: health/ready',
    );
  }
  await checkSocketIo();
  await checkDesktop();

  return {
    base: normalizedBase,
    ok: results.every((result) => result.ok),
    results,
  };
}

/** Форматирует результаты смока в человекочитаемую таблицу для консоли. */
export function formatTable(base, results) {
  const width = Math.max(0, ...results.map((result) => result.name.length));
  const lines = [`prod-smoke: ${base}`];
  for (const result of results) {
    lines.push(`  ${result.ok ? '✓' : '✗'} ${result.name.padEnd(width)}  ${result.detail}`);
  }
  const failed = results.filter((result) => !result.ok).length;
  lines.push(
    failed === 0 ? '  итог: всё зелёное' : `  итог: ${failed} из ${results.length} — ПРОВАЛ`,
  );
  return lines.join('\n');
}

/** Разбирает CLI-флаги вида `--flag value` и булевые `--flag` в camelCase-объект. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]?.replace(/^--/, '')?.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!key) continue;
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

/** Проверяет, запущен ли файл напрямую через `node scripts/prod-smoke.mjs` (с учётом симлинков). */
function isDirectRun(metaUrl, entryArg) {
  if (!entryArg) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(resolve(entryArg));
  } catch {
    return resolve(fileURLToPath(metaUrl)) === resolve(entryArg);
  }
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const resolvedBase =
    args.base ||
    process.env.NODUS_PUBLIC_URL ||
    process.env.APP_PUBLIC_URL ||
    (process.env.NODUS_DOMAIN ? `https://${process.env.NODUS_DOMAIN}` : '');
  try {
    const report = await runProdSmoke({
      base: resolvedBase,
      api: args.api ?? 'http://127.0.0.1:3001',
      checkApi: args.noApi !== true,
      expectedVersion: args.desktopVersion ? String(args.desktopVersion) : null,
      allowNoDesktop: args.allowNoDesktop === true,
    });
    console.log(formatTable(report.base, report.results));
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    console.error(`prod-smoke: ${error.message}`);
    process.exit(1);
  }
}
