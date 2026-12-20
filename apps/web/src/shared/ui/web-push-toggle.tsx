import { useEffect, useState } from 'react';
import { BellRing, Smartphone, X } from 'lucide-react';
import { toast } from 'sonner';
import { ui, type PushSubscriptionSummary, type PushVapidConfig } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import {
  disableWebPush,
  enableWebPush,
  fetchWebPushConfig,
  getCurrentPushSubscription,
  getRememberedSubscriptionId,
  getWebPushSupport,
  listWebPushSubscriptions,
  revokeWebPushSubscription,
  unsubscribeLocalWebPush,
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
  /** Серверный идентификатор подписки текущего браузера для точного отзыва (W16-24). */
  const [currentSubId, setCurrentSubId] = useState<string | null>(null);
  const [devices, setDevices] = useState<PushSubscriptionSummary[]>([]);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default',
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (support === 'unsupported') return;
    let alive = true;
    void Promise.all([fetchWebPushConfig(), getCurrentPushSubscription()]).then(
      async ([cfg, sub]) => {
        if (!alive) return;
        setConfig(cfg);
        setSubscribed(Boolean(sub));
        setCurrentSubId(sub ? getRememberedSubscriptionId(sub.endpoint) : null);
        if ('Notification' in window) setPermission(Notification.permission);
        if (cfg.enabled) {
          const list = await listWebPushSubscriptions();
          if (alive) setDevices(list);
        }
      },
    );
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
          const freshSub = await getCurrentPushSubscription();
          setCurrentSubId(freshSub ? getRememberedSubscriptionId(freshSub.endpoint) : null);
          toast.success(ui.mobile.push.enabledToast);
          setDevices(await listWebPushSubscriptions());
        } else if (result === 'denied') {
          setSubscribed(false);
          setCurrentSubId(null);
          toast.error(ui.mobile.push.permissionDeniedToast);
        } else {
          toast.error(ui.mobile.push.failedToast);
        }
      } else {
        await disableWebPush();
        setSubscribed(false);
        setCurrentSubId(null);
        toast.success(ui.mobile.push.disabledToast);
        setDevices(await listWebPushSubscriptions());
      }
    } catch {
      toast.error(ui.mobile.push.failedToast);
    } finally {
      setBusy(false);
    }
  };

  /** Удалённо отключает выбранное устройство пользователя от Web Push. */
  const handleRevokeDevice = async (deviceId: string) => {
    if (revokingId || busy) return;
    setRevokingId(deviceId);
    try {
      await revokeWebPushSubscription(deviceId);
      const next = devices.filter((d) => d.id !== deviceId);
      setDevices(next);
      // При отзыве текущего устройства (или последней подписки) обязательно снимаем
      // локальную PushSubscription, иначе `syncExistingWebPush` на F5 воскресит её (W16-24).
      const isCurrentDevice = currentSubId !== null && currentSubId === deviceId;
      if ((isCurrentDevice || next.length === 0) && subscribed) {
        await unsubscribeLocalWebPush();
        setSubscribed(false);
        setCurrentSubId(null);
      }
      toast.success(ui.mobile.push.deviceRevokedToast);
    } catch {
      toast.error(ui.mobile.push.failedToast);
    } finally {
      setRevokingId(null);
    }
  };

  /** Компактный список подключённых к Web Push устройств с кнопкой удалённого отзыва. */
  const devicesBlock =
    devices.length > 0 ? (
      <div
        className={cn(
          'space-y-1.5',
          variant === 'menuRow'
            ? 'border-t border-border/60 px-3.5 py-2.5'
            : 'mt-2.5 pt-2 border-t border-border/60',
        )}
      >
        <div className="text-[11px] font-medium text-muted-foreground">
          {ui.mobile.push.devicesTitle}
        </div>
        <ul className="space-y-1">
          {devices.map((device) => (
            <li
              key={device.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <Smartphone
                  className="size-3.5 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <span className="truncate">{device.userAgent || ui.mobile.push.deviceUnnamed}</span>
              </span>
              <button
                type="button"
                disabled={busy || revokingId === device.id}
                onClick={() => void handleRevokeDevice(device.id)}
                aria-label={`${ui.mobile.push.revokeDevice}: ${device.userAgent || ui.mobile.push.deviceUnnamed}`}
                title={ui.mobile.push.revokeDevice}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
              >
                <X className="size-3.5" strokeWidth={2} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  if (variant === 'menuRow') {
    return (
      <div className="border-t border-border">
        <div className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">
          <BellRing className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <label
            htmlFor="mobile-web-push-switch"
            className={cn('min-w-0 flex-1', disabled ? 'cursor-default' : 'cursor-pointer')}
          >
            <span className="block text-sm font-medium text-foreground">
              {ui.mobile.push.title}
            </span>
            <span className="block text-xs font-normal text-muted-foreground">{hint}</span>
          </label>
          <Switch
            id="mobile-web-push-switch"
            checked={subscribed}
            disabled={disabled}
            onCheckedChange={(checked) => void handleToggle(checked)}
          />
        </div>
        {devicesBlock}
      </div>
    );
  }

  return (
    <div className="border-t border-border pt-3">
      <div className="flex items-start justify-between gap-3">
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
      {devicesBlock}
    </div>
  );
}
