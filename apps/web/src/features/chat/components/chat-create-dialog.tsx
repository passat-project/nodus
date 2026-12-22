import { Camera, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationListItem, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { toast } from 'sonner';

import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  MobilePeopleAvatarStack,
  MobilePeopleChoice,
} from '../../../shared/ui/mobile-people-choice.js';
import { avatarIssueMessage, validateAvatarFile } from '../../../shared/chat/avatar-upload.js';
import { useSetConversationAvatar } from '../../../shared/chat/manage-api.js';
import { PersonAvatar, PersonAvatarById } from '../../../shared/ui/person-avatar.js';
import { useCreateConversation } from '../api/chat-api.js';
import { ChatCreatePersonPopover } from './chat-create-person-popover.js';
import { ChatCreateOptions, DEFAULT_PERMISSIONS } from './chat-create-options.js';
import { chatParticipantCandidates } from '../lib/participant-candidates.js';

/**
 * Создание группового чата/канала (#91, референс окна «Создание чата»
 * Bitrix24): название + аватарка (#186: выбор файла с превью, загрузка после
 * создания беседы), участники («человек или целый отдел»), сворачиваемые
 * «Настройки чата» (тип закрытый/открытый, описание) и «Права доступа»
 * (владелец, модераторы, матрица минимальных ролей — контракт
 * conversationPermissionsSchema). Модераторы — заглушка до серверных прав
 * (как «Опрос» линии A); создание живое: беседа встаёт в список первой.
 * АВТОУДАЛЕНИЯ СООБЩЕНИЙ ЗДЕСЬ НЕТ (решение владельца 24.09.2026, #96):
 * переключатель не чинили, а фичу убрали целиком — вместе с полем контракта и
 * i18n-строкой; TTL сообщений в продукте не появится без нового решения
 * владельца.
 */
export type CreateConversationKind = 'group' | 'project_channel';

export function ChatCreateDialog({
  kind,
  onCreated,
  onClose,
}: {
  kind: CreateConversationKind;
  onCreated: (conversationId: string) => void;
  onClose: () => void;
}) {
  const me = useAuthStore((s) => s.user);
  const { data: users, isPending: usersPending } = useActiveUsersList();
  const create = useCreateConversation();
  const setAvatar = useSetConversationAvatar();

  const [title, setTitle] = useState('');
  // Аватар при создании (#186): файл выбирается сразу (превью в кнопке),
  // загружается ПОСЛЕ создания беседы (multipart на :id/avatar, право
  // changeInfo у создателя-owner есть всегда).
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  // Превью — blob-URL с жизненным циклом эффекта: смена/сброс файла и
  // закрытие окна ревочат прежний URL (useMemo создавал URL без revoke —
  // утечка blob на каждый выбор; StrictMode-повтор эффекта создаёт свежий).
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!avatarFile) {
      setAvatarPreview(null);
      return;
    }
    const url = URL.createObjectURL(avatarFile);
    setAvatarPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [avatarFile]);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const isMobile = useIsMobile();
  const [picking, setPicking] = useState<string[] | null>(null);
  // Канал всегда открытый (тип не выбирается — радиогруппа только у группы):
  // состояние инициализируется по kind, чтобы UI не показывал одно, а отправлял
  // другое (находка валидатора #91).
  const [visibility, setVisibility] = useState<'closed' | 'open'>(
    kind === 'group' ? 'closed' : 'open',
  );
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState(DEFAULT_PERMISSIONS);
  const [pickQuery, setPickQuery] = useState('');

  const candidates = useMemo(
    () =>
      chatParticipantCandidates(users?.items ?? [], {
        meId: me?.id,
        selectedIds: isMobile ? [] : memberIds,
        query: pickQuery,
      }),
    [users, isMobile, memberIds, pickQuery, me?.id],
  );

  function onAvatarPicked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const issue = validateAvatarFile(file);
    if (issue) {
      toast.error(avatarIssueMessage(issue));
      return;
    }
    setAvatarFile(file);
  }

  async function submit() {
    const name = title.trim();
    if (!name || submitting) return;
    setSubmitting(true);
    try {
      let conversation: ConversationListItem;
      try {
        conversation = await create.mutateAsync({
          type: kind,
          title: name,
          description: description.trim() || undefined,
          visibility,
          memberIds,
          permissions: {
            ...permissions,
            manageSettings: 'owner',
          },
        });
      } catch {
        toast.error(ui.common.saveError);
        return;
      }
      // Аватар — после создания (эндпоинт беседы): сбой загрузки НЕ роняет
      // готовую беседу (тост об ошибке), аватар ставится кликом в топбаре.
      if (avatarFile) {
        try {
          await setAvatar.mutateAsync({ conversationId: conversation.id, file: avatarFile });
        } catch {
          toast.error(ui.common.saveError);
        }
      }
      onCreated(conversation.id);
    } finally {
      setSubmitting(false);
    }
  }

  const mobileAvatarPeople = useMemo(() => {
    const all = users?.items ?? [];
    const byId = new Map(all.map((u) => [u.id, u]));
    const picked = memberIds
      .map((id) => byId.get(id))
      .filter((u): u is UserListItem => u !== undefined);
    if (!me) return picked;
    const meUser = byId.get(me.id) ?? {
      id: me.id,
      displayName: me.displayName,
      avatarUrl: null,
    };
    return [meUser, ...picked];
  }, [users, memberIds, me]);

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        {/* #694: карточка не выходит за экран — шапка и футер закреплены,
          прокручивается только тело (оба раскрытых раздела дают ~900px). */}
        <DialogContent
          showCloseButton={!isMobile}
          onInteractOutside={isMobile ? (e) => e.preventDefault() : undefined}
          className="grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          <DialogHeader className="px-5 pt-4 pr-12 pb-2">
            <DialogTitle>
              {kind === 'group' ? ui.chat.createGroupChat : ui.chat.createChannel}
            </DialogTitle>
          </DialogHeader>
          {/* min-w-0 (#277, ловушка field-sizing+grid): без него прямые grid-дети
            DialogContent получают авто-минимум = min-content Textarea, и
            длинная однострочная подпись/описание распирает окно. */}
          <div
            data-mobile-form-body=""
            className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto px-5 pb-2"
          >
            <div className="flex items-center gap-3">
              {/* Аватарка группы/канала (#186): выбор файла сразу (превью в
                кнопке, «×» сбрасывает), загрузка после создания беседы;
                без файла — цветная заглушка из инициалов. */}
              <div className="relative size-14 shrink-0">
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  aria-label={avatarPreview ? ui.common.avatarChange : ui.common.avatarUpload}
                  title={avatarPreview ? ui.common.avatarChange : ui.common.avatarUpload}
                  className="group flex size-14 items-center justify-center overflow-hidden rounded-full bg-muted text-muted-foreground transition-colors hover:text-foreground"
                >
                  {avatarPreview ? (
                    <img src={avatarPreview} alt="" className="size-full object-cover" />
                  ) : (
                    <Camera className="size-5" strokeWidth={1.75} />
                  )}
                  <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    <Camera className="size-5" strokeWidth={1.75} aria-hidden />
                  </span>
                </button>
                {avatarPreview ? (
                  <button
                    type="button"
                    data-compact-btn=""
                    onClick={() => setAvatarFile(null)}
                    aria-label={ui.common.avatarRemove}
                    title={ui.common.avatarRemove}
                    className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-background text-muted-foreground ring-1 ring-border hover:text-foreground"
                  >
                    <X className="size-3" strokeWidth={2} />
                  </button>
                ) : null}
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={onAvatarPicked}
                  aria-hidden
                  tabIndex={-1}
                />
              </div>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={ui.chat.chatTitlePlaceholder}
                aria-label={ui.chat.chatTitlePlaceholder}
                className="h-10 text-sm"
                autoFocus={!isMobile}
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <NodeLabel label={ui.chat.participants} />
                {!isMobile && (
                  <span className="text-xs text-muted-foreground">{ui.chat.participantsHint}</span>
                )}
              </div>
              {isMobile ? (
                <MobilePeopleAvatarStack
                  people={mobileAvatarPeople}
                  placeholder={ui.chat.membersAddMore}
                  ariaLabel={ui.chat.participants}
                  onClick={() => {
                    setPickQuery('');
                    setPicking([...memberIds]);
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border px-2 py-1.5">
                  {me ? (
                    <span className="flex items-center gap-1.5 rounded-md bg-accent px-1.5 py-1 text-xs font-medium">
                      <PersonAvatarById
                        userId={me.id}
                        name={me.displayName}
                        decorative
                        className="size-4"
                      />
                      {withoutPatronymic(me.displayName)}
                    </span>
                  ) : null}
                  {memberIds.map((id) => {
                    const person = users?.items.find((u: UserListItem) => u.id === id);
                    if (!person) return null;
                    return (
                      <span
                        key={id}
                        className="flex items-center gap-1.5 rounded-md bg-accent px-1.5 py-1 text-xs font-medium"
                      >
                        <PersonAvatar
                          name={person.displayName}
                          avatarUrl={person.avatarUrl}
                          decorative
                          className="size-4"
                        />
                        {withoutPatronymic(person.displayName)}
                        <button
                          type="button"
                          data-compact-btn=""
                          onClick={() => setMemberIds(memberIds.filter((m) => m !== id))}
                          aria-label={ui.chat.removeParticipant}
                          className="flex size-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                        >
                          <X className="size-3" strokeWidth={2} />
                        </button>
                      </span>
                    );
                  })}
                  <ChatCreatePersonPopover
                    pickQuery={pickQuery}
                    setPickQuery={setPickQuery}
                    candidates={candidates}
                    onPick={(id) => setMemberIds([...memberIds, id])}
                  />
                </div>
              )}
            </div>

            <ChatCreateOptions
              kind={kind}
              visibility={visibility}
              setVisibility={setVisibility}
              description={description}
              setDescription={setDescription}
              permissions={permissions}
              setPermissions={setPermissions}
            />
          </div>
          <DialogFooter className="px-5 pt-3 pb-4">
            <Button variant="ghost" onClick={onClose}>
              {ui.common.cancel}
            </Button>
            <Button
              variant={isMobile ? 'default' : 'secondary'}
              disabled={!title.trim() || submitting || create.isPending}
              onClick={() => void submit()}
            >
              {ui.chat.createSubmit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Вложенный слайдер выбора участников поверх открытого окна чата: при свайпе вниз
          уезжает только верхний лист, а форма создания чата спокойно остаётся сзади (#1283). */}
      {isMobile ? (
        <Dialog
          open={picking !== null}
          onOpenChange={(next) => {
            if (!next) {
              setPicking(null);
              setPickQuery('');
            }
          }}
        >
          <DialogContent
            overlay={false}
            showCloseButton={false}
            aria-describedby={undefined}
            className="h-[80dvh]"
          >
            <DialogHeader>
              <DialogTitle>{ui.chat.participants}</DialogTitle>
            </DialogHeader>
            {picking ? (
              <MobilePeopleChoice
                people={candidates}
                allPeople={users?.items ?? []}
                selectedIds={picking}
                query={pickQuery}
                multiple
                loading={usersPending && candidates.length === 0}
                onQuery={setPickQuery}
                onPick={(person) =>
                  setPicking(
                    picking.includes(person.id)
                      ? picking.filter((id) => id !== person.id)
                      : [...picking, person.id],
                  )
                }
              />
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                onClick={() => {
                  if (picking) setMemberIds(picking);
                  setPicking(null);
                  setPickQuery('');
                }}
              >
                {ui.mobile.sheet.confirmSelection}
                {picking && picking.length > 0 ? ` (${picking.length})` : ''}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
