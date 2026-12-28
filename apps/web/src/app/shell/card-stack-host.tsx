import { Suspense, useEffect, useState } from 'react';
import { ui } from '@nodus/contracts';

import { AbsenceStatusLine } from '../../shared/absences/absence-badge.js';
import { ProjectIdentityIcon } from '../../shared/ui/project-identity-icon.js';
import { UserDeactivatedBadge } from '../../shared/ui/user-deactivated-badge.js';
import { useCounterpartyCard } from '../../shared/counterparties/queries.js';
import { LetterCard } from '../../features/correspondence/components/card/letter-card.js';
import { LetterTitle } from '../../features/correspondence/components/card/letter-title.js';
import { MessengerBody } from '../../features/chat/components/messenger-body.js';
import { MessengerTabs } from '../../features/chat/components/messenger-tabs.js';
import { useConversationTab } from '../../features/chat/components/use-conversation-tab.js';
import { useUsersList } from '../../features/directory/api/directory-api.js';
import {
  subscribeMessengerNavigation,
  subscribeMessengerThread,
  takeMessengerNavigation,
  takeMessengerThread,
} from '../../shared/chat/messenger-nav.js';
import { useProjectDetail } from '../../features/projects/api/projects-api.js';
import { ProjectCard } from '../../features/projects/components/project-card.js';
import '../../features/projects/components/project-link-preview.js';
import '../../features/projects/components/project-node-link-preview.js';
import { ProjectTitle } from '../../features/projects/components/project-title.js';
import '../../features/tasks/components/task-link-preview.js';
import { TaskTitle } from '../../features/tasks/components/task-title.js';
import type { CardRef } from './card-stack.js';
import {
  LazyBookingCard,
  LazyCounterpartyCard,
  LazyEmployeeCard,
  LazyKbProjectTab,
  LazyMeetingCard,
  LazyTaskCard,
} from './card-stack-lazy.js';
import { TypeCardEntry } from './card-type-entry.js';
import { SliderPanel, type SourceRect } from './slider-panel.js';
import { useShellStore } from './shell-store.js';
import { useCardStack, useCloseCardAt } from './use-card-stack.js';

/**
 * Хост стека карточек сущностей (ADR-0009): читает стек из `?cards=` и
 * рендерит слайдеры ПО ПОРЯДКУ стека (DOM-порядок = z-порядок: верхняя
 * карточка последняя). Нижние карточки остаются смонтированными — закрытие
 * верхней возвращает к прежней с целым состоянием (скролл, вкладки, черновики).
 *
 * Все карточки — EAGER-импорты (не lazy-чанки): карточка — центральный экран
 * продукта и открывается из любого раздела, поэтому загрузка их кода платится
 * один раз на старте приложения, а открытие мгновенно у всех сущностей
 * (вердикт владельца: «как карточки задач — без прогрузки и фризов»).
 *
 * Исключение — карточки типов «Процессов»: хост грузится на каждой странице,
 * а их тела тащат редактор маршрута, нужный только разделу «Автоматизация».
 * Поэтому в стартовом пакете стоит один каркас записи (`card-type-entry.tsx`),
 * а тела приходят ленивым куском — предзагруженным при входе в раздел, так что
 * клик по строке и тут открывает карточку без ожидания.
 */

interface EntryProps {
  id: string;
  source: SourceRect | undefined;
  onClose: () => void;
  /** Карточка спит под верхними (content-visibility, issue #63): рендеринг
   *  её поддерева пропускается, состояние сохраняется. */
  dormant: boolean;
}

function TaskEntry({ id, source, onClose, dormant }: EntryProps) {
  return (
    <SliderPanel
      title={<TaskTitle key={id} taskId={id} />}
      onClose={onClose}
      sourceRect={source}
      fadeContent={false}
      dormant={dormant}
    >
      {/* Без `key={id}` на `LazyTaskCard` (#1879): при переходе по подзадачам
          через `replaceTopCard` сохраняются `useTaskBranchNav` и левая панель
          `CardBranchSlot`; сброс состояния тела задачи (W16-06) выполняется
          внутри `TaskCard` по `key={taskId}` на правой зоне. */}
      <Suspense fallback={null}>
        <LazyTaskCard taskId={id} />
      </Suspense>
    </SliderPanel>
  );
}

function ProjectEntry({ id, source, onClose, dormant }: EntryProps) {
  const { data: project } = useProjectDetail(id);
  return (
    <SliderPanel
      title={
        <span className="flex min-w-0 items-center gap-2">
          {project ? <ProjectIdentityIcon color={project.color} /> : null}
          <ProjectTitle key={id} projectId={id} />
        </span>
      }
      onClose={onClose}
      sourceRect={source}
      fadeContent={false}
      dormant={dormant}
    >
      <ProjectCard
        key={id}
        projectId={id}
        renderKbTab={(projectId) => (
          <Suspense fallback={null}>
            <LazyKbProjectTab projectId={projectId} />
          </Suspense>
        )}
      />
    </SliderPanel>
  );
}

function LetterEntry({ id, source, onClose, dormant }: EntryProps) {
  return (
    <SliderPanel
      title={<LetterTitle key={id} letterId={id} />}
      onClose={onClose}
      sourceRect={source}
      fadeContent={false}
      dormant={dormant}
    >
      {/* Без `key={id}` на `LetterCard` (#1887): при переходах по связанным
          письмам в «ёлочке» через `replaceTopCard` сохраняются `useLetterBranch`
          и левая панель `CardBranchSlot`; сброс состояния тела письма (W16-06)
          выполняется внутри `LetterCard` по `key={letter.id}` на правой зоне. */}
      <LetterCard letterId={id} />
    </SliderPanel>
  );
}

function EmployeeEntry({ id, source, onClose, dormant }: EntryProps) {
  const { data } = useUsersList();
  const user = data?.items.find((u) => u.id === id);
  return (
    <SliderPanel
      // Имя и статус отсутствия (#1097): «В отпуске с 1 по 24 декабря» стоит
      // рядом с именем на всех вкладках карточки; сотрудник на месте — только имя.
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{user?.displayName ?? ui.employees.title}</span>
          <UserDeactivatedBadge status={user?.status} />
          <AbsenceStatusLine userId={id} full className="shrink-0 text-sm font-medium" />
        </span>
      }
      onClose={onClose}
      sourceRect={source}
      fadeContent={false}
      dormant={dormant}
    >
      <Suspense fallback={null}>
        <LazyEmployeeCard key={id} userId={id} dormant={dormant} />
      </Suspense>
    </SliderPanel>
  );
}

function CounterpartyEntry({ id, source, onClose, dormant }: EntryProps) {
  const { data: card } = useCounterpartyCard(id);
  return (
    <SliderPanel
      title={card?.shortName ?? ui.counterparties.counterparty}
      onClose={onClose}
      sourceRect={source}
      dormant={dormant}
    >
      <Suspense fallback={null}>
        <LazyCounterpartyCard key={id} counterpartyId={id} />
      </Suspense>
    </SliderPanel>
  );
}

/** Мессенджер — ПОЛНОЭКРАННАЯ карточка стека (ADR-0009 + план
 *  `docs/mvp/archive/messenger-fullscreen-plan.md`, вердикт владельца 15.09.2026,
 *  модель Битрикс24): клик по беседе в служебной полосе открывает
 *  полноценный мессенджер (вкладки Чаты/Чаты задач/Настройка, список бесед,
 *  весь функционал — единое тело `MessengerBody` со страницей /chat) ПОВЕРХ
 *  текущей карточки; полоса под карточкой НАКРЫТА ею (inset-2 периметра —
 *  дубль списка невидим и недоступен; скрывать полосу шеллом НЕЛЬЗЯ: карточки
 *  под верхней поехали бы на 40px во время раскрытия — баг-вердикт владельца
 *  15.09.2026), закрытие (X/Esc) возвращает к предыдущей сущности с её
 *  состоянием. id — беседа, выбранная при открытии; подмена верхней
 *  карточки (клик по другой беседе полосы, переход по пересланному —
 *  `replaceTopMessengerCard`, вердикт 25.09) меняет id БЕЗ ремаунта панели —
 *  синхронизация эффектом; пристоенный тред подмены потребляется тут же
 *  (messenger-nav). Вкладка и тред — локальное состояние (чужие маршруту
 *  search-параметры не пишем). */
function MessengerEntry({ id, source, onClose, dormant }: EntryProps) {
  const [conversationId, setConversationId] = useState(id);
  // Вкладка следует типу беседы при смене (F5-восстановление `?cards=`,
  // пересылка, подмена карточки), ручной выбор не перебивается (#1062).
  const [tab, setTab] = useConversationTab(conversationId);
  // Пристоенный тред (messenger-nav): потребляется на МАУНТЕ карточки,
  // при подмене верхней карточки и ПО ПОДПИСКЕ — клик по уведомлению/поиску
  // при уже открытой карточке той же беседы (включая явный сброс `null`, #300, #1264).
  const [threadRootId, setThreadRootId] = useState<string | null>(
    () => takeMessengerThread(id) ?? null,
  );
  useEffect(() => {
    if (dormant) return;
    return subscribeMessengerThread(() => {
      const staged = takeMessengerThread(conversationId);
      if (staged !== undefined) setThreadRootId(staged);
    });
  }, [conversationId, dormant]);
  // Принудительная внешняя навигация (например, Ctrl+K по сообщению из C1, когда
  // `?cards=messenger:C1`, но локальный state уже переключён пользователем в C2, #1264).
  useEffect(() => {
    if (dormant) return;
    const applyNavigation = () => {
      const target = takeMessengerNavigation();
      if (!target) return;
      takeMessengerThread(target.conversationId);
      setConversationId(target.conversationId);
      setThreadRootId(target.threadRootId);
    };
    applyNavigation();
    return subscribeMessengerNavigation(applyNavigation);
  }, [dormant]);
  // Подмена беседы (replaceTop): сброс треда — он принадлежал прежней беседе
  // (рендер-тайм сброс по смене id, канон React, аудит #45); пристоенный тред
  // подмены (переход по пересланному/поиску) — применяется, не затирая уже
  // принятую живой подпиской навигацию на тот же `id`.
  const [prevId, setPrevId] = useState(id);
  if (prevId !== id) {
    setPrevId(id);
    setConversationId(id);
    const staged = takeMessengerThread(id);
    if (staged !== undefined) setThreadRootId(staged);
    else if (conversationId !== id) setThreadRootId(null);
  }
  return (
    <SliderPanel
      cardTopbar
      fullscreen
      headerContent={<MessengerTabs tab={tab} onChange={setTab} />}
      onClose={onClose}
      sourceRect={source}
      fadeContent={false}
      dormant={dormant}
    >
      <MessengerBody
        tab={tab}
        conversationId={conversationId}
        onSelectConversation={setConversationId}
        // Внутренняя навигация мессенджера (вердикт 25.09): переход к беседе-
        // источнику пересылки ЗАМЕНЯЕТ содержимое слайдера (без вложенных
        // слайдеров и без невидимых действий под ним).
        onOpenConversation={(targetId, targetThread) => {
          setConversationId(targetId);
          setThreadRootId(targetThread);
        }}
        onBackToList={onClose}
        onConversationRemoved={() => {
          setConversationId('');
          setThreadRootId(null);
        }}
        threadRootId={threadRootId}
        onOpenThread={setThreadRootId}
        onCloseThread={() => setThreadRootId(null)}
        onTabChange={dormant ? undefined : setTab}
        dormant={dormant}
      />
    </SliderPanel>
  );
}

/** Один слайдер стека: rect источника потребляется на маунте (FLIP-раскрытие
 *  из строки/карточки, по которой кликнули); восстановленные из URL (F5,
 *  прямая ссылка) раскрываются сдержанным scale-fade. */
function CardStackEntry({
  cardRef,
  dormant,
  top,
  onClose,
}: {
  cardRef: CardRef;
  dormant: boolean;
  top: boolean;
  onClose: () => void;
}) {
  const [source] = useState(() => useShellStore.getState().lastSource ?? undefined);
  useEffect(() => {
    useShellStore.getState().setLastSource(null);
  }, []);

  switch (cardRef.kind) {
    case 'task':
      return <TaskEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />;
    case 'project':
      return <ProjectEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />;
    case 'letter':
      return <LetterEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />;
    case 'employee':
      return <EmployeeEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />;
    case 'counterparty':
      return (
        <CounterpartyEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />
      );
    case 'meeting':
      return (
        <Suspense fallback={null}>
          <LazyMeetingCard
            key={`${cardRef.id}:${cardRef.occurrenceStart ?? ''}`}
            id={cardRef.id}
            occurrenceStart={cardRef.occurrenceStart}
            open={!dormant}
            onClose={onClose}
          />
        </Suspense>
      );
    case 'booking':
      // Компактная сущность без чата и вкладок открывается в центральном Dialog (`max-w-lg`),
      // а не в полноэкранном SliderPanel (вердикт 13.12.2026, эталон — `AbsenceDialog`).
      return (
        <Suspense fallback={null}>
          <LazyBookingCard
            key={cardRef.id}
            bookingId={cardRef.id}
            open={!dormant}
            onClose={onClose}
          />
        </Suspense>
      );
    case 'messenger':
      return <MessengerEntry id={cardRef.id} source={source} onClose={onClose} dormant={dormant} />;
    case 'process-type':
    case 'project-type':
      // Каркас — в стартовом пакете, тела (редактор маршрута) — ленивым куском.
      return (
        <TypeCardEntry
          key={cardRef.id}
          kind={cardRef.kind}
          id={cardRef.id}
          source={source}
          onClose={onClose}
          dormant={dormant}
          top={top}
        />
      );
  }
}

export function CardStackHost() {
  const stack = useCardStack();
  const closeCardAt = useCloseCardAt();
  // DORMANCY нижних карточек (issue #63): у стека уровней/смещений нет — всё
  // кроме верхней полностью накрыто, но его тяжёлое поддерево (чаты, таблицы)
  // продолжало перекладываться на каждый кадр width-перехода полосы.
  // content-visibility:hidden на хосте отключает рендеринг накрытых
  // карточек; пробуждение — на один шаг глубже (`cardClosing`): верхняя
  // начала закрываться → нижняя отрисовывается в окне гашения контента
  // (CONTENT_FADE_MS) ДО схлопывания верхней — «провала» на фон нет.
  const cardClosing = useShellStore((s) => s.cardClosing);
  const revealFrom = stack.length - 1 - (cardClosing ? 1 : 0);
  return stack.map((cardRef, index) => (
    // index+kind в ключе (без id): одна сущность может встречаться в стеке
    // дважды (цепочка задача → подзадача); замена верхней (режим «Навигация»
    // ветки, useReplaceTopCard) подменяет id БЕЗ ремаунта панели — карточка
    // стоит на месте, меняется только содержимое (`TaskCard` сбрасывает тело
    // по `key={taskId}`, сохраняя панель ветки, #1879).
    <CardStackEntry
      key={`${index}:${cardRef.kind}`}
      cardRef={cardRef}
      dormant={index < revealFrom}
      top={index === stack.length - 1}
      onClose={() => closeCardAt(index, cardRef)}
    />
  ));
}
