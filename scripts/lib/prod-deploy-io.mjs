// I/O-помощники выкатки прода (#565): git, docker, окружение. Отдельный модуль,
// чтобы scripts/prod-deploy.mjs держался в лимите размера файла (I5).

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Якорь доверия: фиксированный URL репозитория, а не имя remote клона.
const REPO_URL = 'https://github.com/passat-project/nodus';

/** Вывод git-команды без хвостовых переводов строки. */
export function gitOut(repoDir, args) {
  return execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    env: sanitizeEnv(),
  }).trim();
}

/** Коммит тега на origin (для annotated-тега — разыменованный). */
export function remoteTagCommit(repoDir, tag) {
  // Фиксированный URL, а не имя remote: у чужого клона `--repo` «origin»
  // указывает на его репозиторий, и сверка прошла бы сама с собой. Правило
  // insteadOf на точный URL перекрывает короткие вражеские префиксы из
  // .git/config (longest match wins).
  const pin = ['-c', `url.${REPO_URL}.insteadOf=${REPO_URL}`];
  const deref = gitOut(repoDir, [...pin, 'ls-remote', REPO_URL, `refs/tags/${tag}^{}`]);
  const plain = deref || gitOut(repoDir, [...pin, 'ls-remote', REPO_URL, `refs/tags/${tag}`]);
  return plain ? plain.split(/\s+/)[0] : '';
}

/**
 * Коммит локального тега с проверкой, что на origin он не перемещён:
 * перемещённый тег разводит kit (compose-файлы) и образы, собранные CI.
 * `offline: true` (перезапуск текущей версии после перезагрузки) — сетевая
 * сверка best-effort: kit уже сверен с `.env` побайтово, образы проверяются
 * по локальным label; без сети прод всё равно должен подняться.
 */
export function resolveTagCommit(repoDir, tag, { offline = false } = {}) {
  let commit;
  try {
    commit = gitOut(repoDir, ['rev-parse', `${tag}^{commit}`]);
  } catch {
    execFileSync('git', ['-C', repoDir, 'fetch', REPO_URL, `refs/tags/${tag}:refs/tags/${tag}`], {
      stdio: 'inherit',
      env: sanitizeEnv(),
    });
    commit = gitOut(repoDir, ['rev-parse', `${tag}^{commit}`]);
  }
  let remote;
  try {
    remote = remoteTagCommit(repoDir, tag);
  } catch (error) {
    if (!offline) throw error;
    console.warn(`prod-deploy: origin недоступен (${error.message}) — сверка тега пропущена`);
    return commit;
  }
  if (!remote) {
    if (offline) return commit;
    throw new Error(
      `тег ${tag} не найден на ${REPO_URL} — сверка целостности невозможна, выкатка остановлена`,
    );
  }
  if (remote !== commit) {
    throw new Error(
      `тег ${tag} на origin указывает на ${remote}, а локально на ${commit}: тег перемещён — kit и образы могут разойтись, выкатка остановлена`,
    );
  }
  return commit;
}

/**
 * Окружение для `docker compose`: только системные ключи. Shell-env
 * приоритетнее `--env-file`, поэтому экспортированные NODUS_… и COMPOSE_…
 * у оператора молча увели бы на прод другую версию или registry.
 *
 * ProgramFiles обязателен: Docker CLI ищет cli-plugins в
 * `%ProgramFiles%\Docker\cli-plugins`, и без него на Windows-хосте
 * `docker compose` отвечает «unknown command: docker compose» (проверено
 * живым прогоном на хосте прода, code-review #565).
 */
export function sanitizeEnv(base = process.env) {
  const keep = [
    'PATH',
    'HOME',
    'USER',
    'XDG_RUNTIME_DIR',
    'USERPROFILE',
    'SystemRoot',
    'SYSTEMROOT',
    'SystemDrive',
    'WINDIR',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'ProgramData',
    'APPDATA',
    'LOCALAPPDATA',
    'PUBLIC',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT',
  ];
  const out = {};
  for (const key of keep) {
    if (base[key] !== undefined) out[key] = base[key];
  }
  return out;
}

/** Формат `docker image inspect` для чтения метки (отдельно — чтобы был тест). */
export function imageLabelFormat(name) {
  return '{{index .Config.Labels "' + name + '"}}';
}

/** Значение label образа (например, revision сборки). */
export function imageLabel(ref, name) {
  return execFileSync('docker', ['image', 'inspect', ref, '--format', imageLabelFormat(name)], {
    encoding: 'utf8',
    env: sanitizeEnv(),
  }).trim();
}

/** RepoDigest образов версии: `{ web, api, gateway, ... }` (для журнала и сверки). */
export function repoDigests(registry, target, services) {
  const out = {};
  for (const service of services) {
    const { image } = service;
    const ref = service.ref ?? `${registry}/nodus-${image}:${target}`;
    try {
      out[image] = execFileSync(
        'docker',
        ['image', 'inspect', ref, '--format', '{{index .RepoDigests 0}}'],
        { encoding: 'utf8', env: sanitizeEnv() },
      ).trim();
    } catch {
      out[image] = '';
    }
  }
  return out;
}

/** Строка журнала: digest трёх образов версии. */
export function digests(registry, target, services) {
  const map = repoDigests(registry, target, services);
  return services.map(({ image }) => `${image}=${map[image] || '?'}`).join(' ');
}

/** Статус health контейнера: healthy / starting / unhealthy / missing. */
export function health(name) {
  try {
    return execFileSync(
      'docker',
      [
        'inspect',
        name,
        '--format',
        '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
      ],
      { encoding: 'utf8', env: sanitizeEnv() },
    ).trim();
  } catch {
    return 'missing';
  }
}

/** Ждёт healthy у всех сервисов; возвращает список отставших. */
export function waitHealthy(services, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let unhealthy = services.slice();
  while (Date.now() < deadline) {
    unhealthy = services.filter((name) => health(name) !== 'healthy');
    if (unhealthy.length === 0) return [];
    sleep(5_000);
  }
  return unhealthy;
}

export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Preflight-проверка наличия и непустого размера GGUF-весов `embed` и `rerank` в volume
 * `nodus_ai_models` до `docker compose up -d` (#1269):
 * - при отсутствии тома падает fail-fast (пустой том гарантированно сломает старт `embed`/`rerank`);
 * - на хостовой ветке проверяет оба файла через `statSync` (`isFile() && size > 0`), при
 *   `EACCES`/`EPERM` проваливается в fallback `docker run --rm --user 0:0` вместо ложного отказа;
 * - на non-root Linux проверяет содержимое тома через `docker run --rm --user 0:0 --entrypoint ""`
 *   с передачей путей отдельными аргументами без shell-интерполяции;
 * - если и `docker run` недоступен, логирует явный `console.warn`.
 */
export function verifyAiSearchModelsVolume(
  env,
  prod,
  {
    probeImageRef,
    exec = execFileSync,
    fsExists = existsSync,
    fsStat = statSync,
    warn = console.warn,
  } = {},
) {
  const embedFile = env.EMBEDDING_GGUF_FILE || 'Qwen3-Embedding-4B-Q4_K_M.gguf';
  const rerankFile = env.RERANKER_GGUF_FILE || 'bge-reranker-v2-m3-Q8_0.gguf';
  const projectName = env.COMPOSE_PROJECT_NAME || 'nodus';
  // В `docker-compose.yml` имя тома фиксировано как `nodus_ai_models` — проверяем его первым.
  const candidates = ['nodus_ai_models', `${projectName}_nodus_ai_models`];
  let resolvedVolume = null;
  for (const name of candidates) {
    try {
      exec('docker', ['volume', 'inspect', name], { stdio: 'ignore', env: sanitizeEnv() });
      resolvedVolume = name;
      break;
    } catch {
      // пробуем следующее имя volume
    }
  }
  if (!resolvedVolume) {
    throw new Error(
      `профиль ai-search включён, но Docker-том моделей не найден (проверены: ${candidates.join(', ')}) — загрузите GGUF-веса (${embedFile}, ${rerankFile}) до выкатки`,
    );
  }
  const requiredFiles = [embedFile, rerankFile];
  let missing = null;
  try {
    const mountpoint = exec(
      'docker',
      ['volume', 'inspect', '-f', '{{.Mountpoint}}', resolvedVolume],
      { encoding: 'utf8', cwd: prod, env: sanitizeEnv() },
    ).trim();
    if (mountpoint && fsExists(mountpoint)) {
      const hostMissing = [];
      let canInspectHost = true;
      for (const file of requiredFiles) {
        try {
          const stat = fsStat(join(mountpoint, file));
          if (!stat.isFile() || stat.size <= 0) hostMissing.push(file);
        } catch (error) {
          if (error?.code === 'EACCES' || error?.code === 'EPERM') {
            // Недостаточно прав на чтение хостового mountpoint — переходим к fallback через docker run.
            canInspectHost = false;
            break;
          }
          hostMissing.push(file);
        }
      }
      if (canInspectHost) missing = hostMissing;
    }
  } catch {
    // На non-root Linux / Docker Desktop прямой mountpoint недоступен — пробуем через docker run.
  }
  if (missing === null && probeImageRef) {
    try {
      const output = exec(
        'docker',
        [
          'run',
          '--rm',
          '--user',
          '0:0',
          '--entrypoint',
          '',
          '-v',
          `${resolvedVolume}:/models:ro`,
          probeImageRef,
          'sh',
          '-c',
          'for f in "$@"; do [ -f "/models/$f" ] && [ -s "/models/$f" ] || echo "$f"; done',
          '_',
          embedFile,
          rerankFile,
        ],
        { encoding: 'utf8', cwd: prod, env: sanitizeEnv() },
      );
      missing = String(output)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch (error) {
      warn(
        `prod-deploy: не удалось проверить GGUF-веса в томе ${resolvedVolume} через docker run (${error.message}) — preflight пропущен`,
      );
      return;
    }
  }
  if (missing === null) {
    warn(
      `prod-deploy: нет доступа к mountpoint тома ${resolvedVolume} и не задан образ для проверки — preflight GGUF пропущен`,
    );
    return;
  }
  if (missing.length > 0) {
    throw new Error(
      `профиль ai-search включён, но в томе ${resolvedVolume} отсутствуют или пусты GGUF-файлы: ${missing.join(', ')}`,
    );
  }
}

/** Разбирает CLI-аргументы вида `--key value` и булевы флаги `--dry-run`. */
export function parseCliArgs(argv) {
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
