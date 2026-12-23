import { act, renderHook, waitFor } from '@testing-library/react';
import type { UIMessage } from 'ai';
import { atom } from 'nanostores';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCachedMessages, getCachedSnapshot, invalidateChatCache } from './chatCache';
import { createChatWithNextId, getSnapshot } from './db';
import { getMessageText } from './messageMigration';
import { workbenchStatus } from '~/lib/webcontainer/startup';

const { resetWorkbench, waitForExecutionQueue, setMessages, setSnapshot, mkdir, writeFile, setFiles } = vi.hoisted(
  () => ({
    resetWorkbench: vi.fn(async (): Promise<void> => undefined),
    waitForExecutionQueue: vi.fn(async () => undefined),
    setMessages: vi.fn(async () => undefined),
    setSnapshot: vi.fn(async () => undefined),
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
    setFiles: vi.fn(),
  }),
);

/*
 * `~/lib/stores/workbench` and `~/lib/webcontainer` both read
 * `import.meta.hot.data`, which vitest does not provide. Mocking them keeps the
 * module graph loadable; the workbench is the subject under test here, so its
 * reset is asserted through the spy rather than through its internals.
 */
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    resetWorkbench,
    waitForExecutionQueue,
    files: { get: () => setFiles.mock.calls.at(-1)?.[0] ?? {}, set: setFiles },
    projectGeneration: atom(0),
    firstArtifact: undefined,
  },
}));

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({ workdir: '/home/project', fs: { mkdir, writeFile } }),
  webcontainerContext: { loaded: false },
}));

vi.mock('./db', () => ({
  openDatabase: vi.fn(async () => ({})),
  createChatWithNextId: vi.fn(async () => ({ id: '3' })),
  setMessages,
  setSnapshot,
  getSnapshot: vi.fn(async () => undefined),
  duplicateChat: vi.fn(async () => 'dupe'),
  createChatFromMessages: vi.fn(async () => 'imported'),
  getMessagesByIdRaw: vi.fn(async () => undefined),
  getMessagesByUrlIdRaw: vi.fn(async () => undefined),
}));

/*
 * Persisted chats, keyed by the route that shows them. The record's own id is
 * what identifies a chat, which is deliberately not the same as the route: a
 * chat that was just created gets a numeric id and is then routed to
 * /chat/<urlId>.
 */
const records: Record<string, { id: string; urlId: string }> = {
  'chat-a': { id: '1', urlId: 'chat-a' },
  'chat-b': { id: '2', urlId: 'chat-b' },
  3: { id: '3', urlId: '3' },
};

vi.mock('./chatCache', () => ({
  getCachedMessages: vi.fn(async (_db: unknown, routeId: string) => {
    const record = records[routeId];

    return {
      id: record?.id ?? routeId,
      urlId: record?.urlId ?? routeId,
      description: routeId,
      messages: [
        { id: `${routeId}-user`, role: 'user', parts: [{ type: 'text', text: 'hi' }] },
        { id: `${routeId}-assistant`, role: 'assistant', parts: [{ type: 'text', text: 'hello' }] },
      ] as UIMessage[],
    };
  }),
  getCachedSnapshot: vi.fn(async () => undefined),
  invalidateChatCache: vi.fn(),
}));

/*
 * The route the hook believes it is on. `searchParams` is memoised per search
 * string so the effect's dependency behaves the way it does under the router.
 */
let routeId: string | undefined = 'chat-a';
let routeSearch = '';

const searchParamsCache = new Map<string, URLSearchParams>();

/*
 * `navigate` is an effect dependency, so it has to keep its identity across
 * renders the way the router's does.
 */
const navigate = vi.fn((to: string, options?: { replace?: boolean }) => {
  if (options?.replace) {
    window.history.replaceState(window.history.state, '', to);
  }
});

const setSearchParams = vi.fn();

vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useLoaderData: () => undefined,
  useParams: () => ({ id: routeId }),
  useSearchParams: () => {
    let params = searchParamsCache.get(routeSearch);

    if (!params) {
      params = new URLSearchParams(routeSearch);
      searchParamsCache.set(routeSearch, params);
    }

    return [params, setSearchParams];
  },
}));

async function importHook() {
  return (await import('./useChatHistory')).useChatHistory;
}

describe('useChatHistory chat switching', () => {
  beforeEach(() => {
    resetWorkbench.mockClear();
    waitForExecutionQueue.mockClear();
    setMessages.mockClear();
    setSnapshot.mockClear();
    vi.mocked(getSnapshot).mockReset();
    mkdir.mockClear();
    writeFile.mockClear();
    setFiles.mockClear();
    vi.mocked(getCachedSnapshot).mockClear();
    navigate.mockClear();
    routeId = 'chat-a';
    routeSearch = '';
    searchParamsCache.clear();
    window.history.replaceState(window.history.state, '', '/');

    /*
     * `openDatabase` bails out when there is no indexedDB, which would send the
     * hook down its "persistence unavailable" path instead of loading a chat.
     */
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: Record<string, unknown> = {};

        queueMicrotask(() => {
          request.result = {};
          (request.onsuccess as (event: unknown) => void)?.({ target: request });
        });

        return request;
      },
    });
  });

  it('should reset the workbench and the container when another chat is opened', async () => {
    const useChatHistory = await importHook();
    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(1));

    routeId = 'chat-b';
    rerender();

    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.chatChanged).toBe(true));
  });

  it('loads a snapshot by the persisted chat ID when the route uses a URL ID', async () => {
    const useChatHistory = await importHook();

    renderHook(() => useChatHistory());

    await waitFor(() => expect(getCachedSnapshot).toHaveBeenCalledWith({}, '1'));
  });

  it('keeps the original transcript and saved project intact while Discuss runs without a workbench', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    workbenchStatus.set('blocked');

    try {
      const snapshot = {
        chatIndex: 'chat-a-assistant',
        files: { '/home/project/app.js': { type: 'file' as const, content: 'saved edit', isBinary: false } },
      };
      vi.mocked(getCachedSnapshot).mockResolvedValueOnce(snapshot);
      vi.mocked(getSnapshot).mockResolvedValue(snapshot);

      const useChatHistory = await importHook();
      const { result } = renderHook(() => useChatHistory());
      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(result.current.archivedMessages.map(getMessageText)).toEqual(['hi', 'hello']);
      expect(result.current.initialMessages).toEqual([]);
      expect(await result.current.canContinue([])).toBe(true);
      expect(writeFile).not.toHaveBeenCalled();
      expect(setFiles).not.toHaveBeenCalled();

      const continued: UIMessage[] = [
        ...result.current.initialMessages,
        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Explain this' }] },
      ];
      await act(() => result.current.storeMessageHistory(continued));
      expect(setMessages.mock.calls[0]).toEqual([
        {},
        '1',
        [...result.current.archivedMessages, ...continued],
        'chat-a',
        'chat-a',
        undefined,
        undefined,
      ]);
      expect(setSnapshot).not.toHaveBeenCalled();
    } finally {
      workbenchStatus.set('starting');
      vi.unstubAllEnvs();
    }
  });

  it.each(['rewind', 'stale'])(
    'protects saved files against a blocked %s and restores them on reopening',
    async (path) => {
      vi.stubEnv('BOLT_NIMI', 'true');
      workbenchStatus.set('blocked');
      routeSearch = path === 'rewind' ? 'rewindTo=chat-a-user' : '';

      const files = { '/home/project/saved.txt': { type: 'file' as const, content: 'saved edit', isBinary: false } };
      const snapshot = { chatIndex: 'chat-a-assistant', files };
      const latest = path === 'stale' ? { chatIndex: 'other-window', files } : snapshot;
      vi.mocked(getCachedSnapshot).mockResolvedValueOnce(snapshot).mockResolvedValueOnce(latest);
      vi.mocked(getSnapshot).mockResolvedValue(latest);

      try {
        const useChatHistory = await importHook();
        const view = renderHook(() => useChatHistory());
        await waitFor(() => expect(view.result.current.ready).toBe(true));

        const { initialMessages, canContinue, storeMessageHistory } = view.result.current;

        if (path === 'stale') {
          vi.mocked(getSnapshot).mockResolvedValueOnce(snapshot);
          expect(await canContinue(initialMessages)).toBe(true);
        }

        expect(await canContinue(initialMessages)).toBe(false);

        // The same protection is needed if another window saved while a reply was streaming.
        const turn: UIMessage[] = [
          ...initialMessages,
          { id: 'next', role: 'user', parts: [{ type: 'text', text: 'Explain this' }] },
        ];
        await expect(storeMessageHistory(turn, true)).rejects.toThrow('latest saved project');
        await expect(storeMessageHistory(turn)).rejects.toThrow('latest saved project');
        expect(setMessages).not.toHaveBeenCalled();
        expect(setSnapshot).not.toHaveBeenCalled();
        expect(invalidateChatCache).toHaveBeenCalledWith('chat-a');
        view.unmount();

        routeSearch = '';
        workbenchStatus.set('ready');
        vi.mocked(getCachedMessages).mockResolvedValueOnce({
          id: '1',
          urlId: 'chat-a',
          messages: [{ id: latest.chatIndex, role: 'assistant', parts: [{ type: 'text', text: 'Saved' }] }],
          description: 'Saved project',
          timestamp: '2026-12-24T00:00:00.000Z',
        });

        const reopened = renderHook(() => useChatHistory());
        await waitFor(() => expect(reopened.result.current.ready).toBe(true));
        expect(writeFile).toHaveBeenCalledWith('saved.txt', 'saved edit', { encoding: 'utf8' });
        expect(setFiles).toHaveBeenCalledWith(files);
        await act(() =>
          reopened.result.current.storeMessageHistory([
            ...reopened.result.current.initialMessages,
            { id: 'resumed', role: 'user', parts: [{ type: 'text', text: 'Continue' }] },
          ]),
        );
        expect(setSnapshot).toHaveBeenCalledWith({}, '1', expect.objectContaining({ chatIndex: 'resumed', files }));
      } finally {
        workbenchStatus.set('starting');
        vi.unstubAllEnvs();
      }
    },
  );

  it('allows a rewind when there are no saved files to lose', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    workbenchStatus.set('failed');
    routeSearch = 'rewindTo=chat-a-user';
    vi.mocked(getSnapshot).mockResolvedValue({ chatIndex: 'chat-a-assistant', files: {} });

    try {
      const useChatHistory = await importHook();
      const { result } = renderHook(() => useChatHistory());
      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(await result.current.canContinue(result.current.initialMessages)).toBe(true);
      await act(() =>
        result.current.storeMessageHistory([
          ...result.current.initialMessages,
          { id: 'new', role: 'user', parts: [{ type: 'text', text: 'New direction' }] },
        ]),
      );
      expect(setMessages).toHaveBeenCalledTimes(1);
      expect(setSnapshot).not.toHaveBeenCalled();
    } finally {
      workbenchStatus.set('starting');
      vi.unstubAllEnvs();
    }
  });

  it('displays an older import as history without replaying its file actions after a failed boot', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    workbenchStatus.set('failed');

    try {
      const imported: UIMessage = {
        id: 'imported',
        role: 'assistant',
        metadata: { flags: ['imported-project-files'] },
        parts: [{ type: 'text', text: '<boltArtifact id="imported-files">private file</boltArtifact>' }],
      };

      const question: UIMessage = { id: 'next', role: 'user', parts: [{ type: 'text', text: 'Explain this' }] };
      vi.mocked(getCachedMessages).mockResolvedValueOnce({
        id: '1',
        urlId: 'chat-a',
        description: 'Imported',
        messages: [imported, question],
        timestamp: '2026-12-23T10:10:00.000Z',
      });

      const useChatHistory = await importHook();
      const { result } = renderHook(() => useChatHistory());
      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(result.current.archivedMessages).toEqual([imported]);
      expect(result.current.initialMessages).toEqual([question]);
    } finally {
      workbenchStatus.set('starting');
      vi.unstubAllEnvs();
    }
  });

  it('restores snapshot files and detects install and startup commands once per chat opening', async () => {
    const manifest = JSON.stringify({ scripts: { dev: 'vite' } });

    const files = {
      '/home/project/package.json': { type: 'file' as const, content: manifest, isBinary: false },
      '/home/project/assets/icon.bin': { type: 'file' as const, content: 'AAE=', isBinary: true },
    };

    const snapshot = { chatIndex: 'chat-a-assistant', files };
    vi.mocked(getCachedSnapshot).mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot);

    const useChatHistory = await importHook();
    const { result, rerender } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    expect(mkdir).toHaveBeenCalledWith('assets', { recursive: true });
    expect(writeFile).toHaveBeenCalledWith('package.json', manifest, { encoding: 'utf8' });
    expect(writeFile).toHaveBeenCalledWith('assets/icon.bin', new Uint8Array([0, 1]));
    expect(setFiles).toHaveBeenCalledWith(files);
    expect(result.current.restoredProject).toMatchObject({
      setupCommand: 'npm install --no-audit --no-fund',
      startCommand: 'npm run dev',
    });
    expect(getMessageText(result.current.initialMessages[1])).toBe('Bolt restored this chat from a snapshot.');

    routeSearch = 'prompt=hello';
    rerender();
    await waitFor(() => expect(result.current.restoredProject).toBeUndefined());
    expect(writeFile).toHaveBeenCalledTimes(2);
  });

  it('should not reset the workbench when only the query string changes', async () => {
    const useChatHistory = await importHook();
    const { rerender } = renderHook(() => useChatHistory());

    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(1));

    /*
     * A `?prompt=` navigation re-runs the effect for the same chat. Wiping the
     * workbench there would delete the project the chat is still on.
     */
    routeSearch = 'prompt=make%20a%20todo%20app';
    rerender();

    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(1));
  });

  it('should reset the workbench and the container when leaving a chat for a fresh one', async () => {
    const useChatHistory = await importHook();
    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(1));

    routeId = undefined;
    rerender();

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).toHaveBeenCalledTimes(2);

    /*
     * The outgoing chat's parsed output has to go with it, otherwise the next
     * chat's messages are appended to it by index.
     */
    await waitFor(() => expect(result.current.chatChanged).toBe(true));
  });

  it('should not reset again while already on a fresh chat', async () => {
    const useChatHistory = await importHook();

    routeId = undefined;

    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();

    routeSearch = 'prompt=make%20a%20todo%20app';
    rerender();

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();
    expect(result.current.chatChanged).toBe(false);
  });

  /*
   * Persisting the first exchange of a new chat moves it to /chat/<id>, which the
   * router picks up. The live chat already owns the in-flight response, so its
   * route handoff must not reload or replace its messages.
   */
  it('should not reset when the route catches up with the chat just persisted', async () => {
    const useChatHistory = await importHook();

    routeId = undefined;

    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.storeMessageHistory([
        { id: 'new-1', role: 'assistant', content: 'built', parts: [{ type: 'text', text: 'built' }] } as any,
      ]);
    });

    expect(window.location.pathname).toBe('/chat/3');
    expect(navigate).toHaveBeenCalledWith('/chat/3', { replace: true });

    // The router re-renders now that it can see the new path.
    routeId = '3';
    rerender();

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();
    expect(result.current.chatChanged).toBe(false);
    expect(result.current.initialMessages).toEqual([]);
  });

  it('does not let an extra export consumer reset the live home chat at its persisted route handoff', async () => {
    const useChatHistory = await importHook();
    routeId = undefined;

    const { rerender, result } = renderHook(() => {
      const chat = useChatHistory();
      const sidebar = useChatHistory({ loadHistory: false });

      return { chat, sidebar };
    });
    await waitFor(() => expect(result.current.chat.ready).toBe(true));

    const messages = [
      { id: 'live-home-chat', role: 'assistant', parts: [{ type: 'text', text: 'building' }] } as UIMessage,
    ];
    await act(async () => {
      await result.current.chat.storeMessageHistory(messages, true);
    });

    routeSearch = 'view=preview';
    rerender();
    await waitFor(() => expect(result.current.chat.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.chat.storeMessageHistory(messages, false);
    });

    routeId = '3';
    rerender();
    await waitFor(() => expect(result.current.chat.ready).toBe(true));

    expect(resetWorkbench).not.toHaveBeenCalled();
    expect(result.current.chat.chatChanged).toBe(false);
    expect(result.current.chat.initialMessages).toEqual([]);
    expect(result.current.sidebar.initialMessages).toEqual([]);
  });

  it('loads and resets a selected chat only once when an export consumer is also mounted', async () => {
    const useChatHistory = await importHook();

    const { result } = renderHook(() => {
      const chat = useChatHistory();
      useChatHistory({ loadHistory: false });

      return chat;
    });

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).toHaveBeenCalledTimes(1);
    expect(result.current.initialMessages[0].id).toBe('chat-a-user');
  });

  it('should defer the new chat route handoff until the initial response finishes', async () => {
    const useChatHistory = await importHook();
    routeId = undefined;

    const { result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.storeMessageHistory(
        [
          {
            id: 'streaming',
            role: 'assistant',
            content: 'building',
            parts: [{ type: 'text', text: 'building' }],
          } as any,
        ],
        true,
      );
    });

    expect(setSnapshot).not.toHaveBeenCalled();

    expect(navigate).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');

    await act(async () => {
      await result.current.storeMessageHistory(
        [
          {
            id: 'complete',
            role: 'assistant',
            content: 'finished',
            parts: [{ type: 'text', text: 'finished' }],
          } as any,
        ],
        false,
      );
    });

    expect(waitForExecutionQueue).toHaveBeenCalled();
    expect(setSnapshot).toHaveBeenCalledWith({}, '3', expect.objectContaining({ chatIndex: 'complete' }));
    expect(vi.mocked(invalidateChatCache).mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      setSnapshot.mock.invocationCallOrder.at(-1)!,
    );
    expect(navigate).toHaveBeenCalledWith('/chat/3', { replace: true });
    expect(window.location.pathname).toBe('/chat/3');
  });

  it('preserves the assigned URL when a queued save still uses the initial render callback', async () => {
    const useChatHistory = await importHook();
    routeId = undefined;
    vi.mocked(createChatWithNextId).mockResolvedValueOnce({ id: '3', urlId: 'project-2' });

    const { result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    const save = result.current.storeMessageHistory;

    const messages: UIMessage[] = [
      {
        id: 'opening-prompt',
        role: 'user',
        parts: [{ type: 'text', text: '[Model: example]\n\n[Provider: example]\n\nCreate a project' }],
      },
    ];

    await act(async () => {
      await save(messages, true);
      await save(messages, false);
    });

    expect(setMessages).toHaveBeenCalledWith({}, '3', messages, 'project-2', 'Create a project', undefined, undefined);
    expect(navigate).toHaveBeenCalledWith('/chat/project-2', { replace: true });
  });

  it('preserves an incoming generation when the home query changes before its route handoff', async () => {
    const useChatHistory = await importHook();
    routeId = undefined;

    const { rerender, result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    const messages = [
      { id: 'live-response', role: 'assistant', parts: [{ type: 'text', text: 'building' }] } as UIMessage,
    ];

    await act(async () => {
      await result.current.storeMessageHistory(messages, true);
    });

    routeSearch = 'view=preview';
    window.history.replaceState(window.history.state, '', '/?view=preview');
    rerender();

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).not.toHaveBeenCalled();
    expect(result.current.chatChanged).toBe(false);
    expect(result.current.initialMessages).toEqual([]);

    await act(async () => {
      await result.current.storeMessageHistory(messages, false);
    });
    expect(navigate).toHaveBeenCalledWith('/chat/3?view=preview', { replace: true });
  });

  it('skips a stale chat reset queued behind an earlier filesystem transition', async () => {
    const useChatHistory = await importHook();

    let finishReset!: () => void;

    const resetting = new Promise<void>((resolve) => {
      finishReset = resolve;
    });
    resetWorkbench.mockImplementationOnce(() => resetting);

    const { rerender, result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(resetWorkbench).toHaveBeenCalledTimes(1));

    routeId = 'chat-b';
    rerender();
    await waitFor(() => expect(getCachedSnapshot).toHaveBeenCalledWith({}, '2'));

    routeId = '3';
    rerender();
    await waitFor(() => expect(getCachedSnapshot).toHaveBeenCalledWith({}, '3'));

    await act(async () => {
      finishReset();
    });

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(resetWorkbench).toHaveBeenCalledTimes(2);
    expect(result.current.initialMessages[0].id).toBe('3-user');
  });

  it('should drop queued saves from a chat as soon as the route changes', async () => {
    const useChatHistory = await importHook();
    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(result.current.ready).toBe(true));

    let releaseFirstSave: () => void = () => undefined;

    const firstSaveGate = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    setMessages.mockImplementationOnce(async () => {
      await firstSaveGate;
      return undefined;
    });

    const firstSave = result.current.storeMessageHistory([
      {
        id: 'chat-a-first',
        role: 'assistant',
        content: 'first',
        parts: [{ type: 'text', text: 'first' }],
      } as any,
    ]);

    await waitFor(() => expect(setMessages).toHaveBeenCalledTimes(1));

    const queuedSave = result.current.storeMessageHistory([
      {
        id: 'chat-a-queued',
        role: 'assistant',
        content: 'queued',
        parts: [{ type: 'text', text: 'queued' }],
      } as any,
    ]);

    routeId = 'chat-b';
    rerender();

    await act(async () => {
      releaseFirstSave();
      await Promise.all([firstSave, queuedSave]);
    });

    expect(setMessages).toHaveBeenCalledTimes(1);
    expect(setSnapshot).not.toHaveBeenCalled();
  });

  it('checkpoints streaming history and immediately saves the finished response', async () => {
    const useChatHistory = await importHook();
    const { result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    const messages = (text: string): UIMessage[] => [
      { id: 'streamed-reply', role: 'assistant', parts: [{ type: 'text', text }] },
    ];

    vi.useFakeTimers();

    try {
      await act(async () => {
        const saves: Promise<void>[] = [];

        for (let sample = 0; sample < 100; sample++) {
          saves.push(result.current.storeMessageHistory(messages(`Sample ${sample}`), true));
          await vi.advanceTimersByTimeAsync(50);
        }

        await result.current.storeMessageHistory(messages('Complete'));
        await Promise.all(saves);
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(setMessages).toHaveBeenCalledTimes(8);
      expect(setMessages).toHaveBeenLastCalledWith(
        {},
        '1',
        messages('Complete'),
        'chat-a',
        'chat-a',
        undefined,
        undefined,
      );
      expect(setSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards a delayed checkpoint and samples from the outgoing route', async () => {
    const useChatHistory = await importHook();
    const { rerender, result } = renderHook(() => useChatHistory());
    await waitFor(() => expect(result.current.ready).toBe(true));

    const messages: UIMessage[] = [
      { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Partial reply' }] },
    ];

    const saveOutgoing = result.current.storeMessageHistory;

    vi.useFakeTimers();

    try {
      await act(async () => {
        await saveOutgoing(messages, true);
      });

      const delayedSave = saveOutgoing(messages, true);
      routeId = 'chat-b';
      rerender();

      await act(async () => {
        await delayedSave;
        await saveOutgoing(messages);
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(setMessages).toHaveBeenCalledTimes(1);
      expect(setSnapshot).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should clear the previous chat switch when a fresh chat is persisted', async () => {
    const useChatHistory = await importHook();
    const { rerender, result } = renderHook(() => useChatHistory());

    await waitFor(() => expect(result.current.ready).toBe(true));

    routeId = undefined;
    rerender();
    await waitFor(() => expect(result.current.chatChanged).toBe(true));

    await act(async () => {
      await result.current.storeMessageHistory([
        {
          id: 'new-after-switch',
          role: 'assistant',
          content: 'building',
          parts: [{ type: 'text', text: 'building' }],
        } as any,
      ]);
    });

    routeId = '3';
    rerender();

    await waitFor(() => {
      expect(result.current.ready).toBe(true);
      expect(result.current.chatChanged).toBe(false);
    });
    expect(result.current.chatChanged).toBe(false);
    expect(result.current.initialMessages).toEqual([]);
  });

  it('loads imported sample projects ephemerally in Nimi guest mode and persists them once signed in', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const mod = await import('./useChatHistory');
    const previousDb = mod.persistenceDbStore.get();
    routeId = undefined;
    mod.persistenceDbStore.set(undefined);

    try {
      const { result } = renderHook(() => mod.useChatHistory());
      await waitFor(() => expect(result.current.ready).toBe(true));

      const sampleMessages: UIMessage[] = [
        { id: 'sample-u', role: 'user', parts: [{ type: 'text', text: 'Open sample' }] },
        { id: 'sample-a', role: 'assistant', parts: [{ type: 'text', text: 'Loaded sample' }] },
      ];

      await act(async () => {
        await result.current.importChat('Reading Room (Sample)', sampleMessages);
      });

      expect(result.current.initialMessages).toEqual(sampleMessages);
      expect(mod.description.get()).toBe('Reading Room (Sample)');
      expect(mod.chatId.get()).toBeUndefined();

      // Signing in binds persistenceDbStore without wiping the open ephemeral sample project.
      act(() => {
        mod.persistenceDbStore.set(previousDb);
      });

      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(result.current.initialMessages).toEqual(sampleMessages);
      expect(mod.description.get()).toBe('Reading Room (Sample)');

      vi.mocked(createChatWithNextId).mockClear();

      await act(async () => {
        await result.current.storeMessageHistory([
          ...sampleMessages,
          { id: 'follow-up', role: 'user', parts: [{ type: 'text', text: 'Add dark mode' }] },
        ]);
      });

      expect(createChatWithNextId).toHaveBeenCalledTimes(1);
    } finally {
      mod.persistenceDbStore.set(previousDb);
      vi.unstubAllEnvs();
    }
  });

  it('preserves /chat/:id, mounted chat state, and workbench across retained transient disconnect and reconnect', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const storageScope = await import('~/lib/nimi/storage-scope');
    const mod = await import('./useChatHistory');
    const previousDb = mod.persistenceDbStore.get();
    routeId = 'chat-a';
    storageScope.setNimiSessionPosture('connected');
    mod.persistenceDbStore.set(previousDb);

    try {
      const readyHistory: boolean[] = [];

      const { result } = renderHook(() => {
        const state = mod.useChatHistory();
        readyHistory.push(state.ready);

        return state;
      });

      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(result.current.initialMessages).toHaveLength(2);
      expect(mod.chatId.get()).toBe('1');

      resetWorkbench.mockClear();
      navigate.mockClear();
      readyHistory.length = 0;

      // Transient disconnect (retained: true): scope drops while posture becomes retained-disconnect.
      act(() => {
        storageScope.setNimiSessionPosture('retained-disconnect');
        mod.persistenceDbStore.set(undefined);
      });

      expect(navigate).not.toHaveBeenCalled();
      expect(resetWorkbench).not.toHaveBeenCalled();
      expect(result.current.ready).toBe(true);
      expect(result.current.initialMessages).toHaveLength(2);
      expect(mod.chatId.get()).toBe('1');

      // Reconnect with a fresh DB handle on the same route must NOT unmount ChatImpl or reset workbench.
      const reconnectedDb = { ...previousDb } as IDBDatabase;
      act(() => {
        storageScope.setNimiSessionPosture('connected');
        mod.persistenceDbStore.set(reconnectedDb);
      });

      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(navigate).not.toHaveBeenCalled();
      expect(resetWorkbench).not.toHaveBeenCalled();
      expect(readyHistory).not.toContain(false);
      expect(result.current.chatChanged).toBe(false);
      expect(result.current.initialMessages).toHaveLength(2);
      expect(mod.chatId.get()).toBe('1');
    } finally {
      mod.persistenceDbStore.set(previousDb);
      storageScope.setNimiSessionPosture('checking');
      vi.unstubAllEnvs();
    }
  });

  it('does not redirect cold /chat/:id deep links while Nimi session is still checking, then loads once connected or redirects when signed-out', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const storageScope = await import('~/lib/nimi/storage-scope');
    const mod = await import('./useChatHistory');
    const previousDb = mod.persistenceDbStore.get();
    routeId = 'chat-a';
    storageScope.setNimiSessionPosture('checking');
    mod.persistenceDbStore.set(undefined);

    try {
      const { result, unmount } = renderHook(() => mod.useChatHistory());

      // While checking, stay on /chat/chat-a and do not redirect to /.
      expect(navigate).not.toHaveBeenCalled();
      expect(result.current.ready).toBe(false);

      // Session restores -> chat loads cleanly without redirecting.
      act(() => {
        storageScope.setNimiSessionPosture('connected');
        mod.persistenceDbStore.set(previousDb);
      });

      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(navigate).not.toHaveBeenCalled();
      expect(result.current.initialMessages).toHaveLength(2);
      expect(mod.chatId.get()).toBe('1');

      unmount();

      // Genuine signed-out visitor on /chat/chat-a redirects cleanly once checking completes as guest.
      navigate.mockClear();
      storageScope.setNimiSessionPosture('checking');
      mod.persistenceDbStore.set(undefined);

      const guestView = renderHook(() => mod.useChatHistory());
      expect(navigate).not.toHaveBeenCalled();

      act(() => {
        storageScope.setNimiSessionPosture('guest');
      });

      await waitFor(() => expect(navigate).toHaveBeenCalledWith('/', { replace: true }));
      expect(guestView.result.current.ready).toBe(true);
    } finally {
      mod.persistenceDbStore.set(previousDb);
      storageScope.setNimiSessionPosture('checking');
      vi.unstubAllEnvs();
    }
  });

  it('does not treat a route switch during retained-disconnect as sameRoute and keeps chatChanged stable on / reconnect', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const storageScope = await import('~/lib/nimi/storage-scope');
    const mod = await import('./useChatHistory');
    const previousDb = mod.persistenceDbStore.get();
    routeId = 'chat-a';
    storageScope.setNimiSessionPosture('connected');
    mod.persistenceDbStore.set(previousDb);

    try {
      const { result, rerender } = renderHook(() => mod.useChatHistory());
      await waitFor(() => expect(result.current.ready).toBe(true));
      expect(mod.chatId.get()).toBe('1');

      // Enter retained-disconnect on chat-a, then navigate to chat-b while still disconnected.
      act(() => {
        storageScope.setNimiSessionPosture('retained-disconnect');
        mod.persistenceDbStore.set(undefined);
      });

      routeId = 'chat-b';
      rerender();

      resetWorkbench.mockClear();

      // Reconnecting on chat-b must NOT treat chat-b as sameRoute; it must load chat-b.
      const reconnectedDb1 = { ...previousDb } as IDBDatabase;
      act(() => {
        storageScope.setNimiSessionPosture('connected');
        mod.persistenceDbStore.set(reconnectedDb1);
      });

      await waitFor(() => expect(mod.chatId.get()).toBe('2'));
      expect(resetWorkbench).toHaveBeenCalledTimes(1);

      // Navigating /chat/chat-b -> / while in retained-disconnect must also not falsely match sameRoute on reconnect.
      act(() => {
        storageScope.setNimiSessionPosture('retained-disconnect');
        mod.persistenceDbStore.set(undefined);
      });

      routeId = undefined;
      rerender();

      resetWorkbench.mockClear();

      const reconnectedDbToHome = { ...previousDb } as IDBDatabase;
      act(() => {
        storageScope.setNimiSessionPosture('connected');
        mod.persistenceDbStore.set(reconnectedDbToHome);
      });

      await waitFor(() => {
        expect(result.current.ready).toBe(true);
        expect(result.current.chatChanged).toBe(true);
      });
      expect(mod.chatId.get()).toBeUndefined();
      expect(resetWorkbench).toHaveBeenCalledTimes(1);

      // Retained-disconnect + reconnect while already on / after leaving a chat must leave chatChanged untouched.
      resetWorkbench.mockClear();

      act(() => {
        storageScope.setNimiSessionPosture('retained-disconnect');
        mod.persistenceDbStore.set(undefined);
      });

      const reconnectedDb2 = { ...previousDb } as IDBDatabase;
      act(() => {
        storageScope.setNimiSessionPosture('connected');
        mod.persistenceDbStore.set(reconnectedDb2);
      });

      // On /, chatChanged must remain untouched so ChatImpl does not re-run setInput('').
      expect(result.current.ready).toBe(true);
      expect(result.current.chatChanged).toBe(true);
      expect(resetWorkbench).not.toHaveBeenCalled();
    } finally {
      mod.persistenceDbStore.set(previousDb);
      storageScope.setNimiSessionPosture('checking');
      vi.unstubAllEnvs();
    }
  });
});
