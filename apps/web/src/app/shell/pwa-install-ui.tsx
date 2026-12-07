import { CheckCircle2, Download, PlusSquare, Share, X } from 'lucide-react';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { isIosDevice, usePwaInstallStore } from '../../shared/lib/pwa-install.js';
import { AdaptiveSheet } from '../../shared/ui/adaptive-sheet.js';
import { LogoIcon } from './logo-icon.js';

/**
 * Ненавязчивый мобильный баннер установки PWA (#1283): показывается только
 * в мобильном браузере (не в standalone и не в Tauri), когда доступен
 * `beforeinstallprompt` на Android или ручная установка на iPhone Safari.
 */
export function PwaInstallBanner() {
  const deferredPrompt = usePwaInstallStore((s) => s.deferredPrompt);
  const installed = usePwaInstallStore((s) => s.installed);
  const bannerDismissed = usePwaInstallStore((s) => s.bannerDismissed);
  const dismissBanner = usePwaInstallStore((s) => s.dismissBanner);
  const triggerInstall = usePwaInstallStore((s) => s.triggerInstall);

  const ios = isIosDevice();
  const visible =
    !isDesktopShell() && !installed && !bannerDismissed && (Boolean(deferredPrompt) || ios);

  if (!visible) return null;

  /** Запускает нативный диалог установки или открывает шторку-инструкцию iOS. */
  const handleInstall = async () => {
    const result = await triggerInstall();
    if (result === 'accepted') {
      toast.success(ui.mobile.pwa.installedToast);
    }
  };

  return (
    <div
      data-testid="pwa-install-banner"
      className="flex shrink-0 items-center gap-2.5 border-b border-border bg-muted/60 px-3 py-2"
    >
      <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-port">
        <LogoIcon className="size-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">{ui.mobile.pwa.bannerTitle}</p>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {ui.mobile.pwa.bannerSubtitle}
        </p>
      </div>
      <Button
        type="button"
        variant="default"
        size="sm"
        className="h-9 shrink-0 gap-1.5 px-3"
        onClick={() => void handleInstall()}
      >
        <Download className="size-3.5" />
        {ui.mobile.pwa.installAction}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-9 shrink-0 text-muted-foreground"
        onClick={dismissBanner}
        aria-label={ui.mobile.pwa.dismiss}
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}

/**
 * Пошаговая карточка-шторка установки Nodus на iPhone Safari («Поделиться →
 * На экран „Домой“»). Safari не поддерживает программный `beforeinstallprompt`.
 */
export function PwaIosInstallSheet() {
  const open = usePwaInstallStore((s) => s.iosGuideOpen);
  const setOpen = usePwaInstallStore((s) => s.setIosGuideOpen);

  const steps = [
    { icon: Share, text: ui.mobile.pwa.iosStep1 },
    { icon: PlusSquare, text: ui.mobile.pwa.iosStep2 },
    { icon: CheckCircle2, text: ui.mobile.pwa.iosStep3 },
  ];

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={setOpen}
      title={ui.mobile.pwa.iosDialogTitle}
      description={ui.mobile.pwa.iosDialogSubtitle}
    >
      <div className="flex flex-col gap-3 px-4 py-4">
        {steps.map(({ icon: Icon, text }, index) => (
          <div
            key={index}
            className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3"
          >
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon className="size-4" />
            </div>
            <p className="pt-1 text-sm leading-snug text-foreground">{text}</p>
          </div>
        ))}
        <Button type="button" className="mt-1 h-11 w-full" onClick={() => setOpen(false)}>
          {ui.mobile.pwa.iosUnderstood}
        </Button>
      </div>
    </AdaptiveSheet>
  );
}
