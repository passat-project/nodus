#!/usr/bin/env node
// Смок прода (#562, #1348): обязательный шаг каждой выкатки.
// Самодостаточный файл (без локальных импортов): `prod-deploy.mjs` извлекает
// этот скрипт целиком в `/srv/nodus/kit/<tag>/prod-smoke.mjs`.
//
// Проверяет:
//  1. главную страницу (`GET ${base}`);
//  2. сквозной публичный путь `Caddy/Cloudflare → nginx → nodus_api`
//     (`GET ${base}/api/v1/health`) — ловит 502 Bad Gateway на прокси (#1348);
//  3. прямой health контейнера API (`GET ${api}/api/v1/health`, если не задан
//     `--no-api`) — помогает отличить падение API от сбоя прокси;
//  4. раздачу десктоп-оболочки (`/desktop/latest.json`, NSIS-URL и скачивание).
//
//   node scripts/prod-smoke.mjs [--base https://nodus.by]
//        [--api http://localhost:3001 | --no-api]
//        [--desktop-version X.Y.Z] [--allow-no-desktop]
//
// --allow-no-desktop — для порталов без раздачи оболочки (клиентские коробки
// без десктопа): 404 манифеста тогда не ошибка, а пропуск.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Минимальный размер валидного NSIS-установщика оболочки, байт. */
export const MIN_INSTALLER_BYTES = 1024 * 1024;
/** Стандартный таймаут HTTP-запросов смока (главная, health, манифест), мс. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
/** Расширенный таймаут скачивания NSIS-установщика (~10–30 МБ), мс. */
export const INSTALLER_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Выполняет все проверки смока прода и возвращает структурированный итог.
 * Принимает инъекцию `fetchImpl` и порогов для детерминированных юнит-тестов.
 */
export async function runProdSmoke({
  base = 'https://nodus.by',
  api = 'http://localhost:3001',
  checkApi = true,
  expectedVersion = null,
  allowNoDesktop = false,
  fetchImpl = globalThis.fetch,
  minInstallerBytes = MIN_INSTALLER_BYTES,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  installerTimeoutMs = INSTALLER_REQUEST_TIMEOUT_MS,
} = {}) {
  /** Нормализованный базовый URL портала без хвостового слэша. */
  const normalizedBase = String(base).replace(/\/+$/, '');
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
        json: () => response.json(),
        arrayBuffer: () => response.arrayBuffer(),
      };
    } catch (error) {
      record(label ?? new URL(url).pathname, false, error.message);
      return { ok: false };
    }
  }

  /** Проверяет доступность главной HTML-страницы портала. */
  async function checkMainPage() {
    const response = await request(normalizedBase, { label: 'главная страница' });
    if (!response.ok) return;
    const type = response.headers.get('content-type') ?? '';
    record(
      'главная страница',
      response.status === 200 && type.includes('text/html'),
      `HTTP ${response.status}, ${type}`,
    );
  }

  /** Проверяет endpoint `/api/v1/health` по заданному URL и имени проверки. */
  async function checkHealthEndpoint(url, label) {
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

  /** Проверяет манифест `/desktop/latest.json`, абсолютность NSIS-URL и скачивание установщика. */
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
    const absolute = /^https?:\/\//.test(url);
    record(
      'манифест: NSIS-URL',
      Boolean(nsis) && absolute,
      nsis ? url : 'нет платформы windows-x86_64-nsis',
    );
    if (!absolute) return;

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
  // Сквозная проверка через публичный вход (Caddy/Cloudflare → nginx → api):
  // обязательна всегда, чтобы ловить 502 Bad Gateway при устаревшем IP в nginx (#1348).
  await checkHealthEndpoint(`${normalizedBase}/api/v1/health`, 'публичный api: health');
  // Прямая проверка контейнера API: отделяет падение API от поломки прокси.
  if (checkApi) {
    await checkHealthEndpoint(`${normalizedApi}/api/v1/health`, 'прямой api: health');
  }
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

/** Проверяет, запущен ли файл напрямую через `node scripts/prod-smoke.mjs` (а не импортирован тестом). */
function isDirectRun(metaUrl, entryArg) {
  if (!entryArg) return false;
  return resolve(fileURLToPath(metaUrl)) === resolve(entryArg);
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  const report = await runProdSmoke({
    base: args.base ?? 'https://nodus.by',
    api: args.api ?? 'http://localhost:3001',
    checkApi: args.noApi !== true,
    expectedVersion: args.desktopVersion ? String(args.desktopVersion) : null,
    allowNoDesktop: args.allowNoDesktop === true,
  });
  console.log(formatTable(report.base, report.results));
  process.exit(report.ok ? 0 : 1);
}
