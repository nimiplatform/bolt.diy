import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearNimiStorageAccount,
  enterNimiStorageAccount,
  resetNimiStorageScopeForTests,
  resolveNimiDatabaseName,
} from './storage-scope';
import { BoltRuntimeBoundary } from './workspace-access';
import { openDatabase } from '~/lib/persistence/db';

type MockIdentity =
  | { status: 'checking' | 'signed-out' | 'unavailable' }
  | {
      status: 'signed-in';
      user: { displayName: string; accountId?: string } | null;
      viewKey: string;
      signal: AbortSignal;
    };

function createMockNimiShell(options: { carrier?: 'hosted-web' | 'managed-web'; identity: MockIdentity }) {
  const el = document.createElement('nimi-shell') as unknown as HTMLElement & {
    ready: boolean;
    locale: 'en' | 'zh';
    bootstrap: { carrier: 'hosted-web' | 'managed-web' };
    scope: null;
    snapshot: {
      identity: MockIdentity;
      runtime: { status: 'disconnected' };
      busy: 'none';
      issue: null;
      pendingRevocation: false;
      webView: null;
    };
    getSlotState: (slotId: string) => null;
    refreshSlots: () => Promise<void>;
    openModelDrawer: () => void;
  };

  el.ready = true;
  el.locale = 'en';
  el.bootstrap = { carrier: options.carrier ?? 'hosted-web' };
  el.scope = null;
  el.snapshot = {
    identity: options.identity,
    runtime: { status: 'disconnected' },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    webView: null,
  };
  el.getSlotState = () => null;
  el.refreshSlots = vi.fn(async () => undefined);
  el.openModelDrawer = vi.fn();

  document.body.appendChild(el);

  return el;
}

describe('bolt.diy Nimi IndexedDB account partitioning', () => {
  beforeEach(() => {
    resetNimiStorageScopeForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    resetNimiStorageScopeForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('keeps the default boltHistory name outside Nimi mode', async () => {
    const openedNames: string[] = [];
    vi.stubGlobal('indexedDB', {
      open: vi.fn((name: string) => {
        openedNames.push(name);

        const request: Record<string, unknown> = {};
        queueMicrotask(() => {
          request.result = { name };
          (request.onsuccess as (() => void) | undefined)?.();
        });

        return request;
      }),
    });

    const db = await openDatabase();
    expect(db).toEqual({ name: 'boltHistory' });
    expect(openedNames).toEqual(['boltHistory']);
  });

  it('partitions database names by accountId and fails closed when signed out in Nimi mode', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const openedNames: string[] = [];
    vi.stubGlobal('indexedDB', {
      open: vi.fn((name: string) => {
        openedNames.push(name);

        const request: Record<string, unknown> = {};
        queueMicrotask(() => {
          request.result = { name };
          (request.onsuccess as (() => void) | undefined)?.();
        });

        return request;
      }),
    });

    // No signed-in shell yet: must fail closed and never open shared boltHistory.
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();
    expect(await openDatabase()).toBeUndefined();
    expect(openedNames).toEqual([]);

    // Sign in as Alice -> opens Alice-partitioned DB.
    expect(enterNimiStorageAccount('acct/alice')).toBe(true);
    expect(resolveNimiDatabaseName('boltHistory')).toBe('boltHistory:nimi:acct%2Falice');
    expect(resolveNimiDatabaseName('boltDB')).toBe('boltDB:nimi:acct%2Falice');

    const aliceDb = await openDatabase();
    expect(aliceDb).toEqual({ name: 'boltHistory:nimi:acct%2Falice' });
    expect(openedNames).toEqual(['boltHistory:nimi:acct%2Falice']);

    // Sign out retires storage -> fails closed.
    clearNimiStorageAccount(true);
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();
    expect(await openDatabase()).toBeUndefined();

    // Switching to Bob in the same document is rejected.
    expect(enterNimiStorageAccount('acct-bob')).toBe(false);
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();
  });

  it('gates workspace mounting until signed in and reloads on account switch', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const shell = createMockNimiShell({
      carrier: 'hosted-web',
      identity: { status: 'signed-out' },
    });

    const onReload = vi.fn();

    const { queryByTestId } = render(
      <BoltRuntimeBoundary onAccountSwitchReload={onReload}>
        <div data-testid="bolt-workspace">Workspace</div>
      </BoltRuntimeBoundary>,
    );

    expect(queryByTestId('bolt-workspace')).toBeNull();
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();

    // Alice signs in.
    act(() => {
      shell.snapshot = {
        ...shell.snapshot,
        identity: {
          status: 'signed-in',
          user: { displayName: 'Alice', accountId: 'acct-alice' },
          viewKey: 'identity-1',
          signal: new AbortController().signal,
        },
      };
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    await waitFor(() => {
      expect(queryByTestId('bolt-workspace')).not.toBeNull();
    });
    expect(resolveNimiDatabaseName('boltHistory')).toBe('boltHistory:nimi:acct-alice');

    // Alice signs out -> workspace unmounts and storage fails closed.
    act(() => {
      shell.snapshot = {
        ...shell.snapshot,
        identity: { status: 'signed-out' },
      };
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    await waitFor(() => {
      expect(queryByTestId('bolt-workspace')).toBeNull();
    });
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();

    // Bob signs in -> triggers reload rather than reusing Alice's module-level DB.
    act(() => {
      shell.snapshot = {
        ...shell.snapshot,
        identity: {
          status: 'signed-in',
          user: { displayName: 'Bob', accountId: 'acct-bob' },
          viewKey: 'identity-2',
          signal: new AbortController().signal,
        },
      };
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    expect(onReload).toHaveBeenCalledTimes(1);
    expect(queryByTestId('bolt-workspace')).toBeNull();
    expect(resolveNimiDatabaseName('boltHistory')).toBeNull();
  });
});
