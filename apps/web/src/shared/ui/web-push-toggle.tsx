import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { ui, type PushVapidConfig } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import {
  disableWebPush,
  enableWebPush,
  fetchWebPushConfig,
  getCurrentPushSubscription,
  getWebPushSupport,
  type WebPushSupport,
} from '../lib/web-push.js';

/**
 * Переключатель Push-уведомлений на текущем устройстве (#1283, Фаза 3):
 * - скрыт, если `WEB_PUSH_ENABLED=false` на сервере или открыта десктоп-оболочка Tauri;
 * - на iPhone вне установленного PWA объясняет, что сначала нужно «На экран „Домой“»;
 * - запрос разрешения браузера происходит строго по клику пользователя (канон iOS/Chrome).
 */
export function WebPushToggle({ variant }: { variant: 'menuRow' | 'compact' }) {
  const [support] = useState<WebPushSupport>(() => getWebPushSupport());
  const [config, setConfig] = useState<PushVapidConfig | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default',
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (support === 'unsupported') return;
    let alive = true;
    void Promise.all([fetchWebPushConfig(), getCurrentPushSubscription()]).then(([cfg, sub]) => {
      if (!alive) return;
      setConfig(cfg);
      setSubscribed(Boolean(sub));
      if ('Notification' in window) setPermission(Notification.permission);
    });
    return () => {
      alive = false;
    };
  }, [support]);

  // Если сервер ещё не настроил VAPID или устройство не поддерживает push — не показываем мёртвый контрол.
  if (support === 'unsupported' || !config?.enabled) return null;

  const isIosNeedsInstall = support === 'ios-needs-install';
  const isDenied = !isIosNeedsInstall && permission === 'denied';
  const disabled = busy || isIosNeedsInstall || isDenied;

  const hint = isIosNeedsInstall
    ? ui.mobile.push.hintIosInstall
    : isDenied
      ? ui.mobile.push.hintDenied
      : subscribed
        ? ui.mobile.push.hintEnabled
        : ui.mobile.push.hintDisabled;

  const handleToggle = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (next) {
        const result = await enableWebPush(config);
        if ('Notification' in window) setPermission(Notification.permission);
        if (result === 'enabled') {
          setSubscribed(true);
          toast.success(ui.mobile.push.enabledToast);
        } else if (result === 'denied') {
          setSubscribed(false);
          toast.error(ui.mobile.push.permissionDeniedToast);
        } else {
          toast.error(ui.mobile.push.failedToast);
        }
      } else {
        await disableWebPush();
        setSubscribed(false);
        toast.success(ui.mobile.push.disabledToast);
      }
    } catch {
      toast.error(ui.mobile.push.failedToast);
    } finally {
      setBusy(false);
    }
  };

  if (variant === 'menuRow') {
    return (
      <div className="flex min-h-12 items-center gap-3 border-t border-border px-3.5 py-2.5">
        <BellRing className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <label
          htmlFor="mobile-web-push-switch"
          className={cn('min-w-0 flex-1', disabled ? 'cursor-default' : 'cursor-pointer')}
        >
          <span className="block text-sm font-medium text-foreground">{ui.mobile.push.title}</span>
          <span className="block text-xs font-normal text-muted-foreground">{hint}</span>
        </label>
        <Switch
          id="mobile-web-push-switch"
          checked={subscribed}
          disabled={disabled}
          onCheckedChange={(checked) => void handleToggle(checked)}
        />
      </div>
    );
  }

  return (
    <div className="flex items-start justify-between gap-3 border-t border-border pt-3">
      <div className="min-w-0">
        <div className="text-sm font-medium text-foreground">{ui.mobile.push.title}</div>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch
        checked={subscribed}
        disabled={disabled}
        onCheckedChange={(checked) => void handleToggle(checked)}
        aria-label={ui.mobile.push.title}
      />
    </div>
  );
}
