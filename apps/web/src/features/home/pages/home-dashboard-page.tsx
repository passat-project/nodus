import type { HomeSummary } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { HomeBirthdays } from '../components/home-birthdays.js';
import { HomeLabor } from '../components/home-labor.js';
import { HomeStats } from '../components/home-stats.js';
import { HomeTopOvertime } from '../components/home-top-overtime.js';

/**
 * Экран «Главная» (#1199, задел под эпик #40): презентативная витрина
 * компании без ленты уведомлений (Центр уведомлений переехал в глобальное
 * окно колокольчика). Отображает корпоративные показатели, трудозатраты,
 * переработки и ближайшие дни рождения в чистой модульной сетке, готовой
 * к будущему редактируемому дашборд-конструктору (#40).
 */
export function HomeDashboardPage({ data }: { data: HomeSummary | undefined }) {
  return (
    <div className="flex h-full flex-col overflow-y-auto" data-edge-scroll>
      <h1 className="sr-only">{ui.nav.home}</h1>
      <div className="flex flex-col gap-6 p-6">
        {data ? <HomeStats stats={data.stats} /> : null}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-6">
            <HomeLabor weeks={data?.labor.weeks ?? []} />
            <HomeTopOvertime entries={data?.labor.topOvertime ?? []} />
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <HomeBirthdays birthdays={data?.birthdays ?? []} />
          </div>
        </div>
      </div>
    </div>
  );
}
