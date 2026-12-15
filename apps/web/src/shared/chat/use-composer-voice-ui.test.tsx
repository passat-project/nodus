// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockUseComposerVoice } = vi.hoisted(() => ({ mockUseComposerVoice: vi.fn() }));

vi.mock('./use-composer-voice.js', () => ({ useComposerVoice: mockUseComposerVoice }));

import { EMPTY_DRAFT, useChatDrafts } from './chat-drafts.js';
import { useForwardPending } from './forward-pending.js';
import { useComposerVoiceUi } from './use-composer-voice-ui.js';
import type { useComposerVoice } from './use-composer-voice.js';
import type { RichChatFieldHandle } from './use-rich-chat-effects.js';

/** Тесты вставки распознанного текста в поле композера (#1300). */

type VoiceArgs = Parameters<typeof useComposerVoice>[0];
let captured: VoiceArgs | null = null;

function renderVoiceUi(overrides: Partial<Parameters<typeof useComposerVoiceUi>[0]> = {}) {
  const input = document.createElement('textarea');
  const focus = vi.spyOn(input, 'focus').mockImplementation(() => undefined);
  const rich = { current: null as RichChatFieldHandle | null };
  const syncCaret = vi.fn();
  const view = renderHook(() =>
    useComposerVoiceUi({
      focusId: 'assistant',
      onSubmit: vi.fn(),
      requestScrollEnd: vi.fn(),
      attachmentsEnabled: false,
      voiceTranscribe: vi.fn(async () => ''),
      formattingEnabled: false,
      inputRef: { current: input },
      richHandleRef: rich,
      syncCaret,
      ...overrides,
    }),
  );
  return { focus, syncCaret, input, result: view.result };
}

describe('useComposerVoiceUi (#1300)', () => {
  beforeEach(() => {
    captured = null;
    useChatDrafts.setState({ drafts: { assistant: { ...EMPTY_DRAFT, text: 'Привет' } } });
    useForwardPending.setState({ pendings: {} });
    mockUseComposerVoice.mockReset();
    mockUseComposerVoice.mockImplementation((args: VoiceArgs) => {
      captured = args;
      return {} as ReturnType<typeof useComposerVoice>;
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useChatDrafts.setState({ drafts: {} });
  });

  it('дописывает распознанный текст к черновику, фокусирует поле и синкает каретку', () => {
    const { focus, syncCaret, input, result } = renderVoiceUi();

    expect(result.current.voiceAllowed).toBe(true);
    act(() => captured?.onTranscribed?.('  задача  '));

    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Привет задача');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(syncCaret).toHaveBeenCalledWith(input);
  });

  it('не падает, если поле ввода уже размонтировано к моменту вставки', () => {
    const { focus } = renderVoiceUi({ inputRef: { current: null } });

    act(() => captured?.onTranscribed?.('задача'));

    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Привет задача');
    expect(focus).not.toHaveBeenCalled();
  });

  it('в rich-поле вставляет текст в редактор, не трогая черновик', () => {
    const insertText = vi.fn();
    const richFocus = vi.fn();
    const rich = {
      current: {
        editor: null,
        insertText,
        focus: richFocus,
        dismissMention: vi.fn(),
      } as unknown as RichChatFieldHandle,
    };
    const { result } = renderVoiceUi({
      formattingEnabled: true,
      richHandleRef: rich,
    });

    act(() => captured?.onTranscribed?.('текст'));

    expect(insertText).toHaveBeenCalledWith('текст');
    expect(richFocus).toHaveBeenCalledTimes(1);
    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Привет');
    expect(result.current.voiceAllowed).toBe(true);
  });

  it('пустой распознанный текст не меняет черновик и не двигает фокус', () => {
    const { focus } = renderVoiceUi();

    act(() => captured?.onTranscribed?.('   '));

    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Привет');
    expect(focus).not.toHaveBeenCalled();
  });

  it('без вложений и режима распознавания микрофон выключен', () => {
    const { result } = renderVoiceUi({ voiceTranscribe: undefined });
    expect(result.current.voiceAllowed).toBe(false);
  });
});
