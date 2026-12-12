import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-toastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportChatButton } from './ExportChatButton';
import { workbenchStore } from '~/lib/stores/workbench';

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: { syncFiles: vi.fn(async () => ['app.ts']), downloadZip: vi.fn() },
}));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

async function openMenu() {
  render(<ExportChatButton exportChat={vi.fn()} streaming={false} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Export' }), { key: 'Enter' });
  await screen.findByRole('menuitem', { name: 'Download Code' });
}

describe('workbench exports', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('offers ZIP and chat export when a browser has no folder picker', async () => {
    vi.stubGlobal('showDirectoryPicker', undefined);
    await openMenu();
    expect(screen.queryByText('Save to folder…')).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Export Chat' })).toBeDefined();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Code' }));
    expect(workbenchStore.downloadZip).toHaveBeenCalledOnce();
  });

  it.each([true, false])('writes to the selected folder only after confirmation (%s)', async (confirmed) => {
    const folder = { name: 'Website' };
    const confirm = vi.fn(() => confirmed);
    vi.stubGlobal('confirm', confirm);
    vi.stubGlobal('showDirectoryPicker', async () => folder);
    await openMenu();
    fireEvent.click(screen.getByText('Save to folder…'));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Website')));
    expect(workbenchStore.syncFiles).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('treats dismissal of the folder picker as cancellation', async () => {
    const picker = vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError'));
    vi.stubGlobal('showDirectoryPicker', picker);
    await openMenu();
    fireEvent.click(screen.getByText('Save to folder…'));
    await waitFor(() => expect(picker).toHaveBeenCalledOnce());
    expect(workbenchStore.syncFiles).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
