// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Markdown } from './Markdown';
import { useChatSubmission } from './useChatSubmission';
import { StreamingMessageParser } from '~/lib/runtime/message-parser';
import { workbenchStatus } from '~/lib/webcontainer/startup';

vi.mock('./Artifact', () => ({ Artifact: () => null, openArtifactInWorkbench: vi.fn() }));
vi.mock('./CodeBlock', () => ({ CodeBlock: () => null }));
vi.mock('./ThoughtBox', () => ({ default: () => null }));

const content = new StreamingMessageParser().parse(
  'answer',
  '<bolt-quick-actions>' +
    '<bolt-quick-action type="message" message="Explain this">Explain</bolt-quick-action>' +
    '<bolt-quick-action type="implement" message="Apply this">Implement</bolt-quick-action>' +
    '</bolt-quick-actions>',
);

describe('Markdown quick actions', () => {
  beforeEach(() => {
    workbenchStatus.set('ready');
  });

  afterEach(() => {
    cleanup();
    workbenchStatus.set('starting');
    vi.unstubAllEnvs();
  });

  it('keeps Discuss available without a workbench and never starts Build from a frozen action', () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    workbenchStatus.set('starting');

    const send = vi.fn();

    const view = render(
      <Markdown html append={send}>
        {content}
      </Markdown>,
    );

    const implement = view.getByRole('button', { name: 'Implement' });
    expect(implement.hasAttribute('disabled')).toBe(true);
    act(() => workbenchStatus.set('blocked'));
    fireEvent.click(implement);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Explain' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('checks the latest connection and model before sending or switching to Build', () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const send = vi.fn();
    const build = vi.fn();
    const openCenter = vi.fn();

    function Conversation({ connected, ready }: { connected: boolean; ready: boolean }) {
      const { append } = useChatSubmission(
        { connected, state: ready ? 'ready' : 'unconfigured', zh: false, openCenter },
        send,
        build,
      );

      return (
        <Markdown html append={append} setChatMode={build} model="stored">
          {content}
        </Markdown>
      );
    }

    const view = render(<Conversation connected ready />);
    const explain = view.getByRole('button', { name: 'Explain' });
    const implement = view.getByRole('button', { name: 'Implement' });

    view.rerender(<Conversation connected={false} ready={false} />);
    fireEvent.click(explain);
    view.rerender(<Conversation connected ready={false} />);
    fireEvent.click(implement);
    expect(openCenter).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();

    view.rerender(<Conversation connected ready />);
    fireEvent.click(explain);
    expect(build).not.toHaveBeenCalled();
    fireEvent.click(implement);
    expect(build).toHaveBeenCalledTimes(1);
    expect(build.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[1]);
    expect(send.mock.calls.map(([message]) => message.parts)).toEqual([
      [{ type: 'text', text: 'Explain this' }],
      [{ type: 'text', text: 'Apply this' }],
    ]);
  });

  it('preserves the standalone model prefix and mode switch', () => {
    vi.stubEnv('BOLT_NIMI', undefined);

    const send = vi.fn();
    const changeMode = vi.fn();

    const view = render(
      <Markdown html append={send} setChatMode={changeMode} model="stored">
        {content}
      </Markdown>,
    );
    fireEvent.click(view.getByRole('button', { name: 'Implement' }));
    expect(changeMode).toHaveBeenCalledWith('build');
    expect(send.mock.calls[0][0].parts[0].text).toMatch(/^\[Model: stored\]\n\n\[Provider: .*\]\n\nApply this$/);
  });

  it('stops the composer and quick actions before sending a conflicting conversation', async () => {
    const send = vi.fn();
    const build = vi.fn();
    const check = vi.fn(async () => false);

    const { result } = renderHook(() =>
      useChatSubmission({ connected: true, state: 'ready', zh: false, openCenter: vi.fn() }, send, build, check),
    );
    expect(await result.current.ensureReady()).toBe(false);
    await result.current.append({ id: 'next', role: 'user', parts: [{ type: 'text', text: 'Explain' }] });
    expect(check).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it('gates quick actions on demand via async requireAiAccess without switching mode on cancel', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const send = vi.fn();
    const build = vi.fn();
    const requireAiAccess = vi.fn<() => Promise<boolean>>();

    function Conversation() {
      const { append } = useChatSubmission(
        { connected: false, state: 'checking', zh: false, openCenter: vi.fn(), requireAiAccess },
        send,
        build,
      );

      return (
        <Markdown html append={append} setChatMode={build} model="stored">
          {content}
        </Markdown>
      );
    }

    const view = render(<Conversation />);

    requireAiAccess.mockResolvedValueOnce(false);
    fireEvent.click(view.getByRole('button', { name: 'Implement' }));
    await waitFor(() => expect(requireAiAccess).toHaveBeenCalledTimes(1));
    expect(build).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    requireAiAccess.mockResolvedValueOnce(true);
    fireEvent.click(view.getByRole('button', { name: 'Implement' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(build).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].parts).toEqual([{ type: 'text', text: 'Apply this' }]);
  });
});
