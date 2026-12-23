import { act, fireEvent, render } from '@testing-library/react';
import type { WebContainer } from '@webcontainer/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_PROJECT_NAME } from '~/utils/sampleProject';

const { boot } = vi.hoisted(() => ({ boot: vi.fn() }));

vi.mock('@webcontainer/api', () => ({ WebContainer: { boot } }));
vi.mock('~/components/sidebar/Menu.client', () => ({ Menu: () => null }));
vi.mock('~/lib/stores/workbench', async () => {
  const { atom } = await import('nanostores');

  return { workbenchStore: { showWorkbench: atom(false) } };
});
vi.mock('~/lib/nimi/workspace-access', () => ({ useBoltAccess: () => null }));
vi.mock('~/lib/hooks', () => import('~/lib/hooks/StickToBottom'));

function violation(blockedURI: string, effectiveDirective = 'frame-src', disposition = 'enforce') {
  const event = Object.assign(new Event('securitypolicyviolation'), { disposition, effectiveDirective, blockedURI });
  document.dispatchEvent(event);
}

describe('Opening a project in Nimi', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('BOLT_NIMI', 'true');
    vi.stubEnv('BOLT_NIMI_WEB', 'true');
    vi.stubEnv('SSR', false);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('keeps the draft and Discuss available after a denied StackBlitz frame, without sending it to the browser', async () => {
    const pending = Promise.withResolvers<WebContainer>();
    boot.mockReturnValueOnce(pending.promise);

    const { webcontainer } = await import('~/lib/webcontainer');
    const { workbenchStatus } = await import('~/lib/webcontainer/startup');
    const { BaseChat } = await import('./BaseChat');
    const importChat = vi.fn();
    const open = vi.spyOn(window, 'open');

    const view = render(<BaseChat />);
    expect(view.getByRole('textbox')).toBeDisabled();
    expect(view.getByRole('status')).toHaveTextContent('Opening your conversation');
    view.rerender(
      <BaseChat input="private draft" handleInputChange={vi.fn()} chatMode="discuss" importChat={importChat} />,
    );

    expect(view.getByRole('textbox')).toBeEnabled();
    expect(view.getByRole('status')).toHaveTextContent('You can discuss code now');
    expect(boot).toHaveBeenCalledTimes(1);
    expect(view.queryByRole('button', { name: 'Open Sample' })).toBeNull();
    expect(view.getByRole('combobox', { name: 'Chat mode' })).toBeDisabled();

    await act(async () => {
      violation('https://stackblitz.com');
      await expect(webcontainer).rejects.toThrow('blocked');
    });

    expect(view.getByRole('textbox')).toHaveValue('private draft');
    expect(view.getByRole('textbox')).toBeEnabled();
    expect(view.getByRole('combobox', { name: 'Chat mode' })).toHaveValue('discuss');
    expect(view.queryByRole('button', { name: /Import Folder|Import ZIP|Open Sample/ })).toBeNull();
    expect(view.getByRole('status')).toHaveTextContent('The link sends no chats or local project files');

    const link = view.getByRole('link', { name: 'Open bolt.diy in your browser' });
    expect(link).toHaveAttribute('href', 'https://bolt-diy.nimi.xyz/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(open).not.toHaveBeenCalled();
    await act(async () => pending.resolve({} as WebContainer));
    expect(importChat).not.toHaveBeenCalled();
    expect(workbenchStatus.get()).toBe('blocked');
  });

  it('ends a silent startup once for all consumers and ignores a late handshake after navigation', async () => {
    vi.useFakeTimers();

    const pending = Promise.withResolvers<WebContainer>();
    boot.mockReturnValueOnce(pending.promise);

    const { webcontainer } = await import('~/lib/webcontainer');
    const { workbenchStatus } = await import('~/lib/webcontainer/startup');
    const { BaseChat } = await import('./BaseChat');
    const importChat = vi.fn();
    const view = render(<BaseChat chatMode="discuss" importChat={importChat} />);
    view.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(webcontainer).rejects.toThrow('timed out');
    pending.resolve({} as WebContainer);

    const next = render(<BaseChat chatMode="discuss" handleInputChange={vi.fn()} importChat={importChat} />);
    expect(next.getByRole('status')).toHaveTextContent('The workbench could not start');
    expect(next.queryByRole('button', { name: 'Open Sample' })).toBeNull();
    expect(workbenchStatus.get()).toBe('failed');
    expect(boot).toHaveBeenCalledTimes(1);
    expect(importChat).not.toHaveBeenCalled();
  });

  it('distinguishes an SDK error from a denied frame and preserves the original error', async () => {
    const error = new Error('SDK unavailable');
    boot.mockRejectedValueOnce(error);

    const { webcontainer } = await import('~/lib/webcontainer');
    const { workbenchStatus } = await import('~/lib/webcontainer/startup');
    await expect(webcontainer).rejects.toBe(error);
    expect(workbenchStatus.get()).toBe('failed');
  });

  it('offers sample, imports and Build once the workbench is ready', async () => {
    const pending = Promise.withResolvers<WebContainer>();
    boot.mockReturnValueOnce(pending.promise);

    const { webcontainer } = await import('~/lib/webcontainer');
    const { BaseChat } = await import('./BaseChat');
    const importChat = vi.fn();
    const setChatMode = vi.fn();
    const view = render(<BaseChat chatMode="discuss" setChatMode={setChatMode} importChat={importChat} />);
    await act(async () => {
      violation('https://stackblitz.com/headless', 'frame-src', 'report');
      violation('https://stackblitz.com/headless', 'connect-src');
      violation('https://stackblitz.com.example.org/headless');
      violation('https://stackblitz.com/another');
      pending.resolve({ setPreviewScript: vi.fn(), on: vi.fn() } as unknown as WebContainer);
      await webcontainer;
      violation('https://stackblitz.com/headless');
    });
    expect(view.getByRole('button', { name: 'Import Folder' })).toBeEnabled();
    expect(view.getByRole('button', { name: 'Import ZIP' })).toBeEnabled();
    expect(view.queryByRole('link', { name: 'Open bolt.diy in your browser' })).toBeNull();
    fireEvent.change(view.getByRole('combobox', { name: 'Chat mode' }), { target: { value: 'build' } });
    expect(setChatMode).toHaveBeenCalledWith('build');
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Open Sample' }));
    });
    expect(importChat).toHaveBeenCalledWith(SAMPLE_PROJECT_NAME, expect.any(Array));
  });
});
