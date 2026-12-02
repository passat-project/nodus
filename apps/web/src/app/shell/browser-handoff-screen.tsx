import { useEffect, useMemo, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import {
  fetchDesktopManifest,
  windowsInstallerUrl,
} from '../../shared/desktop/desktop-manifest.js';
import { useRemoveBootSplash } from '../boot-splash.js';
import { handoffDeepLink, launchExternal, launchExternalOnce } from './browser-handoff.js';
import { LogoIcon } from './logo-icon.js';

/**
 * Экран «Эта ссылка открывается в приложении» (#1126): адрес портала открыт в
 * обычном браузере, решение — `browser-handoff.ts`. Анатомия страницы входа
 * (лого, панель-нода). Адрес уходит приложению сам при загрузке; кнопка —
 * надёжный повтор по клику (жест пользователя снимает антифлуд браузера);
 * «Открыть в браузере» — запасной вход в веб-версию в этой вкладке.
 * Стоит вместо роутера — стартовую заставку снимает сам.
 */
export function BrowserHandoffScreen({
  href,
  onOpenInBrowser,
}: {
  href: string;
  onOpenInBrowser: () => void;
}) {
  useRemoveBootSplash();
  const deepLink = useMemo(() => handoffDeepLink(href), [href]);
  const [installerUrl, setInstallerUrl] = useState<string | null>(null);

  useEffect(() => {
    launchExternalOnce(deepLink);
  }, [deepLink]);

  useEffect(() => {
    // Нет раздачи (`/desktop/latest.json`) — действия «Скачать» не будет.
    let alive = true;
    void fetchDesktopManifest().then((manifest) => {
      if (alive && manifest) setInstallerUrl(windowsInstallerUrl(manifest));
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <main className="flex flex-1 items-center justify-center p-4">
        <div className="node-panel flex w-full max-w-sm flex-col p-8">
          <div className="flex flex-col items-center gap-2">
            <LogoIcon className="size-12 text-foreground" />
            <h1 className="text-2xl font-semibold tracking-wide">{ui.handoff.title}</h1>
            <p className="font-mono text-label-sm tracking-[0.16em] text-muted-foreground uppercase">
              {ui.handoff.subtitle}
            </p>
          </div>

          <p className="mt-6 text-center text-sm">{ui.handoff.lead}</p>
          <p className="mt-1 text-center text-xs text-muted-foreground">{ui.handoff.hint}</p>

          <Button className="mt-5 w-full" onClick={() => launchExternal(deepLink)}>
            {ui.handoff.openInApp}
          </Button>
          <Button variant="ghost" className="mt-2 w-full" onClick={onOpenInBrowser}>
            {ui.handoff.openInBrowser}
          </Button>
          {installerUrl !== null && (
            <>
              <p className="mt-4 text-center text-xs text-muted-foreground">
                {ui.handoff.notInstalled}
              </p>
              <Button asChild variant="ghost" className="mt-2 w-full">
                <a href={installerUrl} download>
                  {ui.topbar.downloadApp}
                </a>
              </Button>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
