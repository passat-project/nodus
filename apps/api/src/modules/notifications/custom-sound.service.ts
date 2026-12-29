import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { NotificationCustomSound, NotificationCustomSoundScope } from '@nodus/contracts';

/** Максимальный размер серверного аудиофайла уведомления (256 КБ — с запасом для короткого сигнала). */
const MAX_AUDIO_BYTES = 262_144;

/** Проверка формата UUID v4/стандартного UUID для белого списка пользователей. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Результат выдачи бинарного аудио для пользователя из белого списка. */
export interface CustomSoundAudioPayload {
  buffer: Buffer;
  mime: 'audio/mpeg' | 'audio/wav' | 'audio/ogg';
  version: string;
}

interface ParsedCustomSoundConfig {
  signature: string;
  userIds: ReadonlySet<string>;
  scope: NotificationCustomSoundScope;
  volume: number;
  untilMs: number | null;
  audio: CustomSoundAudioPayload | null;
}

/**
 * Определяет MIME-тип аудио строго по сигнатуре (magic bytes), без доверия расширениям.
 * Поддерживаются только MP3 (`ID3` или MPEG frame sync), WAV (`RIFF…WAVE`) и OGG (`OggS`).
 */
function detectAudioMime(buf: Buffer): CustomSoundAudioPayload['mime'] | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x41 &&
    buf[10] === 0x56 &&
    buf[11] === 0x45
  ) {
    return 'audio/wav';
  }
  if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) {
    return 'audio/ogg';
  }
  const isId3 = buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33;
  const isMpegFrame = buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0 && (buf[1]! & 0x06) !== 0;
  if (isId3 || isMpegFrame) {
    return 'audio/mpeg';
  }
  return null;
}

/** Разбирает и валидирует конфигурацию серверного переопределения звука из `process.env` (fail-closed). */
function parseEnvConfig(env: NodeJS.ProcessEnv): ParsedCustomSoundConfig {
  const rawUsers = (env.NOTIFY_CUSTOM_SOUND_USER_IDS ?? '').trim();
  const rawScope = (env.NOTIFY_CUSTOM_SOUND_SCOPE ?? 'urgent').trim().toLowerCase();
  const rawVolume = (env.NOTIFY_CUSTOM_SOUND_VOLUME ?? '1').trim();
  const rawUntil = (env.NOTIFY_CUSTOM_SOUND_UNTIL ?? '').trim();
  const rawBase64 = (env.NOTIFY_CUSTOM_SOUND_BASE64 ?? '').trim();
  const signature = `${rawUsers}|${rawScope}|${rawVolume}|${rawUntil}|${rawBase64.length}:${rawBase64.slice(0, 16)}:${rawBase64.slice(-16)}`;

  const empty: ParsedCustomSoundConfig = {
    signature,
    userIds: new Set(),
    scope: 'urgent',
    volume: 1,
    untilMs: null,
    audio: null,
  };

  if (!rawUsers || !rawBase64) return empty;

  const userIds = new Set<string>();
  for (const part of rawUsers.split(',')) {
    const id = part.trim().toLowerCase();
    if (UUID_RE.test(id)) userIds.add(id);
  }
  if (userIds.size === 0) return empty;

  const scope: NotificationCustomSoundScope = rawScope === 'all' ? 'all' : 'urgent';
  const parsedVolume = Number(rawVolume);
  const volume =
    Number.isFinite(parsedVolume) && parsedVolume >= 0.1 && parsedVolume <= 1 ? parsedVolume : 1;

  let untilMs: number | null = null;
  if (rawUntil) {
    const ts = Date.parse(rawUntil);
    // Битая дата окончания — fail-closed (лучше выключить, чем держать бессрочно).
    if (Number.isNaN(ts)) return empty;
    untilMs = ts;
  }

  // Декодируем base64, проверяем лимит размера и magic bytes аудиоформата.
  const normalizedBase64 = rawBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedBase64)) return empty;
  const buffer = Buffer.from(normalizedBase64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_AUDIO_BYTES) return empty;
  const mime = detectAudioMime(buffer);
  if (!mime) return empty;

  const version = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  return {
    signature,
    userIds,
    scope,
    volume,
    untilMs,
    audio: { buffer, mime, version },
  };
}

/**
 * Серверная конфигурация пользовательского звука уведомлений (#2017).
 *
 * Гарантии изоляции:
 * - работает строго по белому списку точных `userId` из `NOTIFY_CUSTOM_SOUND_USER_IDS`;
 * - поддерживает автоматическое отключение по дате `NOTIFY_CUSTOM_SOUND_UNTIL`;
 * - при любой невалидной конфигурации ведёт себя fail-closed (возвращает `null`).
 */
@Injectable()
export class CustomSoundService {
  private cached: ParsedCustomSoundConfig | null = null;

  /** Возвращает метаданные переопределения звука для пользователя или `null` вне allowlist/окна. */
  getConfigForUser(userId: string, now: Date = new Date()): NotificationCustomSound | null {
    const cfg = this.resolveActiveConfig(userId, now);
    if (!cfg || !cfg.audio) return null;
    return {
      scope: cfg.scope,
      volume: cfg.volume,
      version: cfg.audio.version,
    };
  }

  /** Возвращает бинарный аудиофайл строго для пользователя из allowlist в активном окне, иначе `null`. */
  getAudioForUser(userId: string, now: Date = new Date()): CustomSoundAudioPayload | null {
    const cfg = this.resolveActiveConfig(userId, now);
    return cfg?.audio ?? null;
  }

  private resolveActiveConfig(userId: string, now: Date): ParsedCustomSoundConfig | null {
    const cfg = this.readConfig();
    if (!cfg.audio) return null;
    if (cfg.untilMs !== null && now.getTime() >= cfg.untilMs) return null;
    if (!cfg.userIds.has(userId.trim().toLowerCase())) return null;
    return cfg;
  }

  private readConfig(): ParsedCustomSoundConfig {
    const env = process.env;
    const rawUsers = (env.NOTIFY_CUSTOM_SOUND_USER_IDS ?? '').trim();
    const rawScope = (env.NOTIFY_CUSTOM_SOUND_SCOPE ?? 'urgent').trim().toLowerCase();
    const rawVolume = (env.NOTIFY_CUSTOM_SOUND_VOLUME ?? '1').trim();
    const rawUntil = (env.NOTIFY_CUSTOM_SOUND_UNTIL ?? '').trim();
    const rawBase64 = (env.NOTIFY_CUSTOM_SOUND_BASE64 ?? '').trim();
    const signature = `${rawUsers}|${rawScope}|${rawVolume}|${rawUntil}|${rawBase64.length}:${rawBase64.slice(0, 16)}:${rawBase64.slice(-16)}`;
    if (this.cached && this.cached.signature === signature) {
      return this.cached;
    }
    this.cached = parseEnvConfig(env);
    return this.cached;
  }
}
