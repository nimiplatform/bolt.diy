import { describe, expect, it, vi } from 'vitest';
import { createNimiChatTransport } from './chat-transport.client';

const { execute, scope } = vi.hoisted(() => {
  const execute = vi.fn();
  const scope = { client: { ai: { scenario: { execute } } }, signal: new AbortController().signal };

  return { execute, scope };
});

vi.mock('~/lib/nimi/workspace-access', () => ({ getActiveNimiScope: async () => scope }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: { files: { get: () => ({ 'a.txt': { type: 'file', content: 'draft text' } }) } },
}));

describe('Nimi workbench transport', () => {
  const send = async (chat: ReturnType<typeof createNimiChatTransport>) => {
    const stream = await chat.transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'workspace',
      messageId: undefined,
      messages: [{ role: 'user', id: 'question', parts: [{ type: 'text', text: 'Create a small page.' }] }],
      abortSignal: undefined,
    });

    return Array.fromAsync(stream);
  };

  it('uses the active mode and only admits a live project tool request once', async () => {
    const settings: { chatMode: 'build' | 'discuss' } = { chatMode: 'discuss' };
    const chat = createNimiChatTransport(() => settings);
    execute.mockResolvedValueOnce({
      output: { type: 'text-generate', items: [{ type: 'text', text: 'A suggestion.' }], finishReason: 'stop' },
    });
    expect(await send(chat)).toContainEqual(expect.objectContaining({ type: 'text-delta', delta: 'A suggestion.' }));

    const [discussion, options] = execute.mock.calls[0];
    expect(options.selection.slotId).toBe('main');
    expect(discussion.tools?.length ?? 0).toBe(0);
    expect(JSON.stringify(discussion)).toContain('draft text');

    settings.chatMode = 'build';

    const toolCall = {
      id: 'new-file',
      name: 'project_write_file',
      arguments: { path: 'index.html', content: '<p>Hi</p>' },
    };
    execute.mockResolvedValueOnce({
      output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall }], finishReason: 'tool-calls' },
    });

    const chunks = await send(chat);
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: 'tool-input-available',
        toolCallId: 'new-file',
        toolName: 'project_write_file',
        input: toolCall.arguments,
      }),
    );

    const [request] = execute.mock.calls[1];
    expect(JSON.stringify(request)).not.toContain('draft text');
    expect(JSON.stringify(request.tools)).not.toContain('web_fetch');
    expect(chat.takeProjectCall('new-file', 'project_delete_path')).toBeUndefined();
    expect(chat.takeProjectCall('new-file', 'project_write_file')).toBe(scope.signal);
    expect(chat.takeProjectCall('new-file', 'project_write_file')).toBeUndefined();
  });

  it('invalidates unapproved actions when the account disconnects', async () => {
    const chat = createNimiChatTransport(() => ({ chatMode: 'build' }));
    const toolCall = { id: 'read', name: 'project_read_file', arguments: { path: 'a.txt' } };
    execute.mockResolvedValueOnce({
      output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall }], finishReason: 'tool-calls' },
    });

    const controller = new AbortController();
    scope.signal = controller.signal;
    await send(chat);
    controller.abort();
    expect(chat.takeProjectCall('read', 'project_read_file')).toBeUndefined();
  });
});
