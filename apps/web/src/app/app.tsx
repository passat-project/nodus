import { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';

import { queryClient } from '../shared/lib/query-client.js';
import { router } from './router.js';
import { allowBrowserSession, handoffHrefOf } from './shell/browser-handoff.js';
import { BrowserHandoffScreen } from './shell/browser-handoff-screen.js';

export function App() {
  // Мост «браузер → приложение» (#1126): адрес портала, открытый в обычном
  // браузере, уходит приложению ДО развёртывания интерфейса и запросов к API.
  const [handoffHref, setHandoffHref] = useState<string | null>(handoffHrefOf);

  return (
    <QueryClientProvider client={queryClient}>
      {handoffHref === null ? (
        <RouterProvider router={router} />
      ) : (
        <BrowserHandoffScreen
          href={handoffHref}
          onOpenInBrowser={() => {
            allowBrowserSession();
            setHandoffHref(null);
          }}
        />
      )}
    </QueryClientProvider>
  );
}
