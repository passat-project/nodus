import { Shield, ShieldAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useAuthStore } from '../../shared/auth-store.js';

/** Порог предупреждения о скором завершении режима администратора (5 минут). */
const WARNING_THRESHOLD_MS = 5 * 60 * 1000;
/** Пауза между повторными проверками при опережении часов клиента (clock skew, мс). */
const CLOCK_SKEW_BACKOFF_MS = 5_000;
/** Максимум backoff-попыток (5 с × 12 = 60 с), чтобы не крутить бесконечный цикл. */
const CLOCK_SKEW_MAX_RETRIES = 12;

/** Форматирует остаток времени: `XX мин` при > 5 мин, `M:SS` при ≤ 5 мин. */
export function formatAdminModeRemaining(remainingMs: number): string {
  const clamped = Math.max(0, remainingMs);
  if (clamped <= WARNING_THRESHOLD_MS) {
    const totalSec = Math.ceil(clamped / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }
  const minutes = Math.max(1, Math.ceil(clamped / 60_000));
  return `${minutes} ${ui.auth.adminModePillMinUnit}`;
}

/**
 * Компактная индикаторная пилюля активного «Режима администратора» (#2018):
 * - в десктоп-оболочке рендерится в `ShellPanel` (`h-7`, поверх всех вкладок и карточек);
 * - в браузере рендерится в `GlobalUtilities` (`h-8`, только на `surface === 'topbar'`).
 * Показывает оставшееся время (шаг 10 с, в последние 5 мин — 1 с с усиленным янтарным
 * акцентом) и кнопку немедленного выхода `X`; при обнулении таймера мягко гасит режим.
 */
export function AdminModePill({ surface }: { surface: 'shell' | 'topbar' }) {
  const adminModeUntil = useAuthStore((s) => s.user?.adminModeUntil ?? null);
  const adminSupervision = useAuthStore((s) => s.user?.adminSupervision === true);
  const disableAdminMode = useAuthStore((s) => s.disableAdminMode);
  const handleAdminModeExpired = useAuthStore((s) => s.handleAdminModeExpired);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [exiting, setExiting] = useState(false);

  const untilMs = adminModeUntil ? Date.parse(adminModeUntil) : NaN;
  const isActive = Number.isFinite(untilMs);
  const remainingMs = isActive ? Math.max(0, untilMs - nowMs) : 0;
  const isEndingSoon = isActive && remainingMs <= WARNING_THRESHOLD_MS;

  useEffect(() => {
    if (!isActive) return;
    setNowMs(Date.now());
    let disposed = false;
    let backoffTimer: number | null = null;
    let skewAttempts = 0;

    const triggerExpiryCheck = () => {
      void handleAdminModeExpired().then((downgraded) => {
        if (disposed || downgraded || skewAttempts >= CLOCK_SKEW_MAX_RETRIES) return;
        // Часы клиента опережают сервер: ждём backoff вместо ежесекундного спама (#2018).
        skewAttempts += 1;
        backoffTimer = window.setTimeout(triggerExpiryCheck, CLOCK_SKEW_BACKOFF_MS);
      });
    };

    const intervalMs = isEndingSoon ? 1000 : 10_000;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (untilMs - current <= 0) {
        window.clearInterval(timer);
        triggerExpiryCheck();
      }
    }, intervalMs);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      if (backoffTimer !== null) window.clearTimeout(backoffTimer);
    };
  }, [isActive, isEndingSoon, untilMs, handleAdminModeExpired]);

  if (!isActive) return null;

  const tooltip = adminSupervision
    ? ui.auth.adminModePillSupervisionTooltip
    : ui.auth.adminModePillTooltip;
  const Icon = adminSupervision || isEndingSoon ? ShieldAlert : Shield;
  const iconClass = surface === 'shell' ? 'size-3 shrink-0' : 'size-4 shrink-0';

  const onExit = async () => {
    if (exiting) return;
    setExiting(true);
    try {
      await disableAdminMode();
    } catch {
      toast.error(ui.auth.fallbackError);
    } finally {
      setExiting(false);
    }
  };

  return (
    <span
      data-testid="admin-mode-pill"
      data-admin-supervision={adminSupervision ? 'true' : 'false'}
      data-admin-ending={isEndingSoon ? 'true' : 'false'}
      title={tooltip}
      className={cn(
        'inline-flex shrink-0 items-center rounded-md border transition-colors',
        surface === 'shell' ? 'mr-1.5 h-7 text-xs' : 'h-8 text-label-sm',
        isEndingSoon
          ? 'border-warning/60 bg-warning/20 text-warning'
          : 'border-warning/35 bg-warning-soft text-warning',
      )}
    >
      <span className="inline-flex items-center gap-1.5 pr-1 pl-2">
        <Icon className={iconClass} strokeWidth={1.75} aria-hidden="true" />
        <span
          className={cn(
            'optical-center font-medium whitespace-nowrap',
            surface === 'topbar' && 'hidden xl:inline',
          )}
        >
          {ui.auth.adminModePillLabel}
        </span>
        <span
          aria-hidden="true"
          className={cn('opacity-50', surface === 'topbar' && 'hidden xl:inline')}
        >
          ·
        </span>
        <span className="optical-center font-mono whitespace-nowrap tabular-nums">
          {formatAdminModeRemaining(remainingMs)}
        </span>
      </span>
      <button
        type="button"
        disabled={exiting}
        onClick={() => void onExit()}
        aria-label={ui.auth.adminModePillExit}
        title={ui.auth.adminModePillExit}
        className="flex h-full items-center justify-center rounded-r-md px-1.5 transition-colors hover:bg-warning/20 disabled:pointer-events-none disabled:opacity-50"
      >
        <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </span>
  );
}
