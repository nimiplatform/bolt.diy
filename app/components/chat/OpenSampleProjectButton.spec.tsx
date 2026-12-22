import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenSampleProjectButton } from './OpenSampleProjectButton';
import { SAMPLE_PROJECT_NAME } from '~/utils/sampleProject';

const { boot, error } = vi.hoisted(() => ({ boot: vi.fn(), error: vi.fn() }));
vi.mock('~/lib/performance/webcontainer-optimizer', () => ({ getWebContainer: boot }));
vi.mock('react-toastify', () => ({ toast: { error } }));

function openSample() {
  const importChat = vi.fn();
  const { getByRole, unmount } = render(<OpenSampleProjectButton importChat={importChat} />);
  const button = getByRole('button', { name: 'Open Sample' });
  fireEvent.click(button);

  return { button, importChat, unmount };
}

describe('Open Sample', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('waits for the workbench before importing the sample', async () => {
    const pending = Promise.withResolvers<void>();
    boot.mockReturnValue(pending.promise);

    const { button, importChat } = openSample();
    expect(button).toBeDisabled();
    expect(importChat).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    expect(importChat).toHaveBeenCalledWith(SAMPLE_PROJECT_NAME, expect.any(Array));
    expect(error).not.toHaveBeenCalled();
  });

  it('keeps the current chat on a failed boot', async () => {
    boot.mockRejectedValue(new Error('boot failed'));

    const { button, importChat } = openSample();
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('StackBlitz')));
    expect(button).toBeEnabled();
    expect(importChat).not.toHaveBeenCalled();
  });

  it('stops waiting for a blocked iframe and ignores a late handshake', async () => {
    vi.useFakeTimers();

    const pending = Promise.withResolvers<void>();
    boot.mockReturnValue(pending.promise);

    const { button, importChat } = openSample();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('StackBlitz'));
    expect(button).toBeEnabled();
    await act(async () => pending.resolve());
    expect(importChat).not.toHaveBeenCalled();
  });

  it('does not switch projects after navigation during startup', async () => {
    const pending = Promise.withResolvers<void>();
    boot.mockReturnValue(pending.promise);

    const { unmount, importChat } = openSample();
    unmount();
    await act(async () => pending.resolve());
    expect(importChat).not.toHaveBeenCalled();
  });
});
