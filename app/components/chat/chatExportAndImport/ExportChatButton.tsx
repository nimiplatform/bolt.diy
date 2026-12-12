import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useState } from 'react';
import { toast } from 'react-toastify';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

const itemClass =
  'cursor-pointer flex items-center w-full px-4 py-2 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive gap-2 rounded-md group relative data-[disabled]:opacity-50';

export const ExportChatButton = ({ exportChat, streaming }: { exportChat?: () => void; streaming: boolean }) => {
  const [saving, setSaving] = useState(false);

  async function saveToFolder() {
    setSaving(true);

    try {
      const folder = await window.showDirectoryPicker();

      if (!window.confirm('Save text files to “' + folder.name + '”? This replaces files with the same names.')) {
        return;
      }

      const files = await workbenchStore.syncFiles(folder);
      toast.success('Saved ' + files.length + (files.length === 1 ? ' text file.' : ' text files.'));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      toast.error('Could not save to this folder. Choose a writable folder or use Download Code.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex border border-bolt-elements-borderColor rounded-md overflow-hidden">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="rounded-md items-center justify-center [&:is(:disabled,.disabled)]:cursor-not-allowed [&:is(:disabled,.disabled)]:opacity-60 px-3 py-1.5 text-xs bg-accent-500 text-white hover:text-bolt-elements-item-contentAccent [&:not(:disabled,.disabled)]:hover:bg-bolt-elements-button-primary-backgroundHover outline-accent-500 flex gap-1.7">
          Export
          <span className={classNames('i-ph:caret-down transition-transform')} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          className={classNames(
            'z-[250]',
            'bg-bolt-elements-background-depth-2',
            'rounded-lg shadow-lg',
            'border border-bolt-elements-borderColor',
            'animate-in fade-in-0 zoom-in-95',
            'py-1',
          )}
          sideOffset={5}
          align="end"
        >
          <DropdownMenu.Item className={itemClass} onSelect={() => void workbenchStore.downloadZip()}>
            <div className="i-ph:code size-4.5" />
            <span>Download Code</span>
          </DropdownMenu.Item>
          {typeof window.showDirectoryPicker === 'function' && (
            <DropdownMenu.Item className={itemClass} onSelect={saveToFolder} disabled={saving || streaming}>
              <div className="i-ph:folder size-4.5" />
              <span>{saving ? 'Saving…' : 'Save to folder…'}</span>
            </DropdownMenu.Item>
          )}
          {exportChat && (
            <DropdownMenu.Item className={itemClass} onSelect={exportChat}>
              <div className="i-ph:chat size-4.5" />
              <span>Export Chat</span>
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  );
};
