// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useUiPrefsStore } from './ui-prefs-store.js';
import { useAuthStore } from '../auth-store.js';
import { useViewStore, viewsStorageKey } from '../views/view-store.js';

/**
 * Сторы персонализации (аудит #45): скоупы applyNav/resetPersonal и
 * КРИТИЧНЫЙ урок — applyOrder НЕ насилует видимость (скрытые по умолчанию
 * поля воскресали на первом drag колонки, 15.09.2026). Плюс zod-валидация
 * rehydrate: битая форма сохранённого — молчаливый дефолт, не белый экран.
 */
const USER_A = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'a@nodus',
  displayName: 'A',
  permissions: [],
};
const USER_B = {
  id: '22222222-2222-2222-2222-222222222222',
  email: 'b@nodus',
  displayName: 'B',
  permissions: [],
};

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  useUiPrefsStore.setState({ personal: {}, company: {} });
  useViewStore.setState({ views: {}, sorts: {} });
});

describe('ui-prefs-store: скоупы навигации', () => {
  it('applyNav пишет ЛИЧНЫЙ скоуп, общий не трогает', () => {
    useUiPrefsStore.getState().applyNav(['tasks', 'home'], ['chat']);
    const s = useUiPrefsStore.getState();
    expect(s.personal.navOrder).toEqual(['tasks', 'home']);
    expect(s.personal.navHidden).toEqual(['chat']);
    expect(s.company.navOrder).toBeUndefined();
  });

  it('applyNav не пишет в company и не перезаписывает ранее сохранённое «общее»', () => {
    // Legacy-значение «для всех» из прежней версии: не применяется и не меняется.
    useUiPrefsStore.setState({ company: { navOrder: ['chat'] } });
    useUiPrefsStore.getState().applyNav(['tasks', 'home'], []);
    const s = useUiPrefsStore.getState();
    expect(s.personal.navOrder).toEqual(['tasks', 'home']);
    expect(s.company.navOrder).toEqual(['chat']);
  });

  it('resetPersonal сбрасывает только личный слой (legacy-общий остаётся как есть)', () => {
    useUiPrefsStore.setState({ company: { navOrder: ['tasks'] } });
    useUiPrefsStore.getState().applyNav(['home'], ['letters']);
    useUiPrefsStore.getState().resetPersonal();
    const s = useUiPrefsStore.getState();
    expect(s.personal).toEqual({});
    expect(s.company.navOrder).toEqual(['tasks']);
  });

  it('resetNav сбрасывает только navOrder/navHidden, сохраняя cardTabs, timerWidget и calendarView (#1917)', () => {
    const store = useUiPrefsStore.getState();
    store.applyNav(['tasks', 'home'], ['chat']);
    store.setCardTabs('project', {
      version: 1,
      groups: [{ tabs: ['about', 'structure'], active: 'about' }],
      widths: { groups: [500, 500] },
    });
    store.setTimerWidget({ expanded: true, showSeconds: true });
    store.setCalendarView('week');
    const revBefore = useUiPrefsStore.getState().localRevision;

    useUiPrefsStore.getState().resetNav();
    const after = useUiPrefsStore.getState();
    expect(after.personal.navOrder).toBeUndefined();
    expect(after.personal.navHidden).toBeUndefined();
    expect(after.personal.cardTabs?.project?.groups[0]?.tabs).toEqual(['about', 'structure']);
    expect(after.personal.timerWidget).toEqual({ expanded: true, showSeconds: true });
    expect(after.personal.calendarView).toBe('week');
    expect(after.localRevision).toBe(revBefore + 1);
  });

  it('rehydrate: валидная форма восстанавливается', async () => {
    localStorage.setItem(
      'nodus-ui-prefs-v1:anonymous',
      JSON.stringify({ state: { personal: { navOrder: ['chat'] }, company: {} }, version: 1 }),
    );
    await useUiPrefsStore.persist.rehydrate();
    expect(useUiPrefsStore.getState().personal.navOrder).toEqual(['chat']);
  });

  it('rehydrate: БИТАЯ ФОРМА (navOrder строкой — краш аудита #45) → дефолт скоупа, соседний цел', async () => {
    localStorage.setItem(
      'nodus-ui-prefs-v1:anonymous',
      JSON.stringify({
        state: { personal: { navOrder: 'строка вместо массива' }, company: { navOrder: ['home'] } },
        version: 1,
      }),
    );
    await useUiPrefsStore.persist.rehydrate();
    const s = useUiPrefsStore.getState();
    // Сломанный личный скоуп отброшен на {}, общий выжил.
    expect(s.personal).toEqual({});
    expect(s.company.navOrder).toEqual(['home']);
  });

  it('rehydrate: не-объект целиком → дефолт', async () => {
    localStorage.setItem(
      'nodus-ui-prefs-v1:anonymous',
      JSON.stringify({ state: 'бито', version: 1 }),
    );
    await useUiPrefsStore.persist.rehydrate();
    expect(useUiPrefsStore.getState().personal).toEqual({});
  });
});

describe('view-store: порядок колонок и видимость', () => {
  it('applyOrder сохраняет ТЕКУЩУЮ видимость из entries (урок воскресающих скрытых полей)', () => {
    // Поле hidden-by-default: в пресете visible:false; drag-коммит несёт его
    // с visible:false — после applyOrder оно ОБЯЗАНО остаться скрытым.
    useViewStore.getState().setFieldVisible('tasks.list', 'creator', false);
    useViewStore.getState().applyOrder('tasks.list', [
      { id: 'title', visible: true },
      { id: 'creator', visible: false },
    ]);
    expect(useViewStore.getState().views['tasks.list']?.['creator']?.visible).toBe(false);
    expect(useViewStore.getState().views['tasks.list']?.['title']?.visible).toBe(true);
  });

  it('applyOrder пишет order по позиции, ширину не затирает', () => {
    useViewStore.getState().setFieldWidth('tasks.list', 'title', 460);
    useViewStore.getState().applyOrder('tasks.list', [
      { id: 'number', visible: true },
      { id: 'title', visible: true },
    ]);
    const prefs = useViewStore.getState().views['tasks.list'];
    expect(prefs?.['number']?.order).toBe(0);
    expect(prefs?.['title']?.order).toBe(1);
    expect(prefs?.['title']?.width).toBe(460);
  });

  it('resetView чистит и views, и sorts вида', () => {
    useViewStore.getState().setFieldVisible('tasks.list', 'creator', false);
    useViewStore.getState().setSort('tasks.list', { field: 'title', dir: 'asc' });
    useViewStore.getState().resetView('tasks.list');
    const s = useViewStore.getState();
    expect(s.views['tasks.list']).toBeUndefined();
    expect(s.sorts['tasks.list']).toBeUndefined();
  });

  it('rehydrate: битый вид отбрасывается, соседний выживает', async () => {
    localStorage.setItem(
      viewsStorageKey(null),
      JSON.stringify({
        state: {
          views: {
            'tasks.list': 'бито',
            'letters.journal': { title: { visible: true, order: 0 } },
          },
          sorts: {},
        },
        version: 1,
      }),
    );
    await useViewStore.persist.rehydrate();
    const s = useViewStore.getState();
    expect(s.views['tasks.list']).toEqual({});
    expect(s.views['letters.journal']?.['title']?.order).toBe(0);
  });
});

describe('ui-prefs-store: личные области вкладок и ключ пользователя', () => {
  it('setCardTabs пишет cardTabs в личный слой', () => {
    useUiPrefsStore.getState().setCardTabs('project', {
      version: 1,
      groups: [{ tabs: ['structure', 'about'], active: 'about' }],
    });
    expect(useUiPrefsStore.getState().personal.cardTabs?.project?.groups[0]?.tabs).toEqual([
      'structure',
      'about',
    ]);
  });

  it('localStorage-ключ на пользователя: A и B не смешиваются', async () => {
    useAuthStore.setState({ status: 'authenticated', accessToken: 't', user: USER_A as never });
    useUiPrefsStore.getState().setCardTabs('task', {
      version: 1,
      groups: [{ tabs: ['chat', 'files'] }],
    });
    expect(localStorage.getItem(`nodus-ui-prefs-v1:${USER_A.id}`)).not.toBeNull();

    useAuthStore.setState({ user: USER_B as never });
    await useUiPrefsStore.persist.rehydrate();
    expect(useUiPrefsStore.getState().personal.cardTabs).toBeUndefined();

    useAuthStore.setState({ user: USER_A as never });
    await useUiPrefsStore.persist.rehydrate();
    expect(useUiPrefsStore.getState().personal.cardTabs?.task?.groups[0]?.tabs).toEqual([
      'chat',
      'files',
    ]);
  });
});

describe('ui-prefs-store: настройки плашки таймера (#1049)', () => {
  it('setTimerWidget пишет частичный патч, не затирая переданное ранее', () => {
    useUiPrefsStore.getState().setTimerWidget({ expanded: true });
    expect(useUiPrefsStore.getState().personal.timerWidget).toEqual({ expanded: true });
    // Второй патч приходит без expanded — прежнее значение выживает.
    useUiPrefsStore.getState().setTimerWidget({ showSeconds: true });
    expect(useUiPrefsStore.getState().personal.timerWidget).toEqual({
      expanded: true,
      showSeconds: true,
    });
  });

  it('гидратация с сервера заменяет личный слой целиком', () => {
    useUiPrefsStore.getState().replacePersonal({ timerWidget: { expanded: false } });
    expect(useUiPrefsStore.getState().personal.timerWidget).toEqual({ expanded: false });
  });
});
