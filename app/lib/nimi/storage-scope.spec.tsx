import crypto from 'node:crypto';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiLocalAppAssetRecord, NimiLocalAppAssetsClient } from '@nimiplatform/sdk/app';
import type { JsonValue } from '@nimiplatform/sdk/types';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import type { UIMessage } from 'ai';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindNimiStorageScope,
  clearNimiStorageScope,
  getActiveNimiStorageScope,
  nimiSessionPostureStore,
  resetNimiStorageScopeForTests,
  type NimiStorageScope,
} from './storage-scope';
import { BoltRuntimeBoundary, registerPrivateSessionResetHandler, useBoltAccess } from './workspace-access';
import { useIndexedDB } from '~/lib/hooks/useIndexedDB';
import { deleteAllChats, getAllChats, getChatById, saveChat } from '~/lib/persistence/chats';
import {
  createChatWithNextId,
  deleteById,
  deleteSnapshot,
  duplicateChat,
  forkChat,
  getAll,
  getMessages,
  getMessagesById,
  getMessagesByUrlId,
  getNextId,
  getSnapshot,
  getUrlId,
  hasChats,
  openDatabase,
  setMessages,
  setSnapshot,
  updateChatDescription,
  updateChatMetadata,
} from '~/lib/persistence/db';
import { pluginDatabase, type InstalledPlugin } from '~/lib/plugins/database';
import { ImportExportService } from '~/lib/services/importExportService';
import { usePluginStore } from '~/lib/stores/plugins';
import { bindWorkspaceProfile, profileStore, updateProfile } from '~/lib/stores/profile';
import { useToolAccessStore } from '~/lib/stores/toolAccess';
import { createSampleProjectMessages, SAMPLE_PROJECT_FILES } from '~/utils/sampleProject';

const MAX_JSON_BYTES = 256 * 1024;

type MockDesktopIdentity =
  | { status: 'checking' | 'signed-out' | 'unavailable' }
  | {
      status: 'signed-in';
      user: { handle: string; displayName: string; avatarUrl: string | null } | null;
      viewKey: string;
      signal: AbortSignal;
    };

function notFoundError(path: string): Error & { code: string; reasonCode: string } {
  const err = new Error(`Not found: ${path}`) as Error & { code: string; reasonCode: string };
  err.code = 'not-found';
  err.reasonCode = 'APP_STORAGE_ENTRY_NOT_FOUND';

  return err;
}

function assertStrictJson(value: unknown, path: string): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      assertStrictJson(item, path);
    }

    return;
  }

  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: undefined property "${key}" in ${path}`);
      }

      assertStrictJson(entry, path);
    }

    return;
  }

  throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID in ${path}`);
}

async function toBytes(body: Parameters<NimiLocalAppAssetsClient['write']>[0]['body']): Promise<Uint8Array> {
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
  }

  if (body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer());
  }

  const chunks: Uint8Array[] = [];

  let total = 0;

  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    chunks.push(new Uint8Array(chunk));
    total += chunk.byteLength;
  }

  const out = new Uint8Array(total);

  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return out;
}

function createFakeNimiStorage() {
  const jsonDocs = new Map<string, string>();
  const assetsMap = new Map<string, { bytes: Uint8Array; record: NimiLocalAppAssetRecord }>();

  const assets: NimiLocalAppAssetsClient = {
    async stat(relativePath) {
      const entry = assetsMap.get(relativePath);

      if (!entry) {
        throw notFoundError(relativePath);
      }

      return entry.record;
    },
    async list({ prefix }) {
      const matched = Array.from(assetsMap.values())
        .map((entry) => entry.record)
        .filter((record) => !prefix || record.relativePath.startsWith(prefix))
        .sort((left, right) => left.relativePath.localeCompare(right.relativePath));

      return { assets: matched, nextCursor: '' };
    },
    async write({ relativePath, body, mediaType, overwrite }) {
      if (!overwrite && assetsMap.has(relativePath)) {
        throw new Error(`Asset already exists: ${relativePath}`);
      }

      const bytes = await toBytes(body);
      const sha256 = `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`;
      const now = new Date().toISOString();

      const record: NimiLocalAppAssetRecord = {
        relativePath,
        mediaType: mediaType || 'application/octet-stream',
        sizeBytes: bytes.byteLength,
        sha256,
        createdAt: now,
        updatedAt: now,
      };

      assetsMap.set(relativePath, { bytes, record });

      return record;
    },
    async read({ relativePath, offset = 0, length }) {
      const entry = assetsMap.get(relativePath);

      if (!entry) {
        throw notFoundError(relativePath);
      }

      const sliceLen = length ?? entry.bytes.byteLength - offset;
      const slice = entry.bytes.subarray(offset, offset + sliceLen);

      return {
        asset: entry.record,
        range: { offset, length: slice.byteLength, totalSize: entry.bytes.byteLength },
        body: {
          async *[Symbol.asyncIterator]() {
            if (slice.byteLength > 0) {
              yield new Uint8Array(slice);
            }
          },
        },
      };
    },
    async remove(relativePath) {
      return { removed: assetsMap.delete(relativePath) };
    },
    async move({ from, to, overwrite }) {
      const entry = assetsMap.get(from);

      if (!entry) {
        throw notFoundError(from);
      }

      if (!overwrite && assetsMap.has(to)) {
        throw new Error(`Asset exists: ${to}`);
      }

      const record = { ...entry.record, relativePath: to, updatedAt: new Date().toISOString() };
      assetsMap.set(to, { bytes: entry.bytes, record });
      assetsMap.delete(from);

      return record;
    },
    async reveal() {
      return { revealed: true };
    },
    async adoptArtifact() {
      throw new Error('adoptArtifact not used');
    },
  };

  const storage: NimiStorageScope['client']['storage'] = {
    async readJson(relativePath) {
      if (!relativePath.endsWith('.json')) {
        throw new Error(`Invalid path: ${relativePath}`);
      }

      const raw = jsonDocs.get(relativePath);

      if (raw === undefined) {
        throw notFoundError(relativePath);
      }

      return { value: JSON.parse(raw) as JsonValue, sizeBytes: Buffer.byteLength(raw, 'utf8') };
    },
    async writeJson(relativePath, value) {
      if (!relativePath.endsWith('.json')) {
        throw new Error(`Invalid path: ${relativePath}`);
      }

      assertStrictJson(value, relativePath);

      const encoded = JSON.stringify(value);
      const sizeBytes = Buffer.byteLength(encoded, 'utf8');

      if (sizeBytes > MAX_JSON_BYTES) {
        throw new Error(`APP_STORAGE_QUOTA_EXCEEDED: ${relativePath} (${sizeBytes} bytes)`);
      }

      jsonDocs.set(relativePath, encoded);

      return { value: JSON.parse(encoded) as JsonValue, sizeBytes };
    },
    async removeJson(relativePath) {
      return { removed: jsonDocs.delete(relativePath) };
    },
    assets,
  };

  return { storage, jsonDocs, assetsMap };
}

function createMockScope(storage: NimiStorageScope['client']['storage'], viewKey: string) {
  const controller = new AbortController();

  const scope: NimiStorageScope = {
    client: { storage },
    signal: controller.signal,
    viewKey,
  };

  return { scope, controller };
}

function createMockNimiShell(options: {
  carrier?: 'hosted-web' | 'managed-web';
  accessMode?: 'auth-required' | 'guest-preview';
  identity: MockDesktopIdentity;
  scope?: NimiStorageScope | null;
  slotReady?: boolean;
}) {
  const scope = options.scope ?? null;

  const el = document.createElement('nimi-shell') as unknown as HTMLElement & {
    ready: boolean;
    locale: 'en' | 'zh';
    bootstrap: { carrier: 'hosted-web' | 'managed-web'; accessMode?: 'auth-required' | 'guest-preview' };
    scope: NimiAppScope | null;
    snapshot: {
      identity: MockDesktopIdentity;
      runtime:
        | { status: 'disconnected' | 'connecting' | 'recovering' | 'unavailable' }
        | { status: 'connected'; scope: NimiAppScope };
      busy: 'none';
      issue: { area: 'identity' | 'runtime'; message: string; reasonCode: string } | null;
      revoked: boolean;
      view: { viewKey: string; scope: NimiAppScope | null } | null;
    };
    getSlotState: (slotId: string) => { slotId: string; ready: boolean; posture: string } | null;
    refreshSlot: (slotId: string) => Promise<void>;
    refreshSlots: () => Promise<void>;
    openCenter: (target: { section: string; slotId?: string }) => void;
    requireRuntime: ReturnType<typeof vi.fn>;
  };

  let slotReady = options.slotReady ?? false;

  el.ready = true;
  el.locale = 'en';
  el.bootstrap = {
    carrier: options.carrier ?? 'managed-web',
    ...(options.accessMode ? { accessMode: options.accessMode } : {}),
  };
  el.scope = scope as unknown as NimiAppScope | null;
  el.snapshot = {
    identity: options.identity,
    runtime: scope ? { status: 'connected', scope: scope as unknown as NimiAppScope } : { status: 'disconnected' },
    busy: 'none',
    issue: null,
    revoked: false,
    view: el.scope ? { viewKey: el.scope.viewKey, scope: el.scope } : null,
  };
  el.getSlotState = (slotId: string) => (slotReady ? { slotId, ready: true, posture: 'cloud-configured' } : null);
  el.refreshSlot = vi.fn(async () => undefined);
  el.refreshSlots = vi.fn(async () => undefined);
  el.openCenter = vi.fn();
  el.requireRuntime = vi.fn((req?: { slotId?: string; silent?: boolean }) => {
    if (
      el.snapshot.identity.status === 'signed-in' &&
      el.scope &&
      !el.scope.signal.aborted &&
      (!req?.slotId || slotReady)
    ) {
      return { ok: true as const, scope: el.scope };
    }

    return {
      ok: false as const,
      reason: el.scope ? ('slot-unconfigured' as const) : ('signed-out' as const),
      reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
      prompted: !req?.silent,
      ...(req?.slotId ? { slotId: req.slotId } : {}),
    };
  });

  Object.defineProperty(el, '__setSlotReady', {
    value: (next: boolean) => {
      slotReady = next;
    },
  });

  document.body.appendChild(el);

  return el as typeof el & { __setSlotReady: (next: boolean) => void };
}

function textMessage(id: string, role: 'user' | 'assistant', text: string): UIMessage {
  return {
    id,
    role,
    parts: [{ type: 'text', text }],
  } as UIMessage;
}

describe('bolt.diy Nimi-mediated storage', () => {
  beforeEach(() => {
    resetNimiStorageScopeForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    bindWorkspaceProfile(null);
    resetNimiStorageScopeForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('keeps local workspace profiles and exported preferences separate across identities', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    localStorage.setItem('bolt_profile', JSON.stringify({ username: 'Standalone' }));
    bindWorkspaceProfile('first');
    expect(profileStore.get().username).toBe('');
    updateProfile({ username: 'Alice' });
    expect((await ImportExportService.exportSettings()).core.bolt_profile.username).toBe('Alice');
    bindWorkspaceProfile(null);
    updateProfile({ username: 'Late update' });
    bindWorkspaceProfile('second');
    expect(profileStore.get().username).toBe('');
    expect((await ImportExportService.exportSettings()).core.bolt_profile).toBeNull();
    bindWorkspaceProfile('first');
    expect(profileStore.get().username).toBe('Alice');
    expect(JSON.parse(localStorage.getItem('bolt_profile')!).username).toBe('Standalone');
    localStorage.removeItem('bolt_profile:first');
    localStorage.removeItem('bolt_profile');
  });

  it('keeps the default boltHistory IndexedDB outside Nimi mode', async () => {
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

  it('resets workspace preferences without deleting conversations or other storage on the origin', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const owner = createMockScope(createFakeNimiStorage().storage, 'owner');
    bindNimiStorageScope(owner.scope, 'user');

    const db = await openDatabase();
    const chat = await createChatWithNextId(db!, [textMessage('m', 'user', 'Hello')], 'project', 'Project');

    localStorage.setItem('bolt_theme', 'dark-dracula');
    localStorage.setItem('provider_settings', 'untouched');
    await ImportExportService.resetAllSettings(db!);

    expect(localStorage.getItem('bolt_theme')).toBeNull();
    expect(localStorage.getItem('provider_settings')).toBe('untouched');
    expect((await getMessagesById(db!, chat.id)).description).toBe('Project');

    await ImportExportService.deleteAllChats(db!);
    expect(await getAll(db!)).toEqual([]);
    localStorage.removeItem('provider_settings');
  });

  it('routes chats, snapshots, hooks, and plugins through scope.client.storage with zero IndexedDB access and strict account isolation', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const indexedDbOpen = vi.fn(() => {
      throw new Error('IndexedDB must never be touched in Nimi mode');
    });
    vi.stubGlobal('indexedDB', { open: indexedDbOpen });

    // Before signing in / binding a scope: fail closed.
    expect(getActiveNimiStorageScope()).toBeNull();
    expect(await openDatabase()).toBeUndefined();
    await expect(pluginDatabase.getAll()).rejects.toThrow('Plugin storage is unavailable until signed in.');

    const { result: closedHook } = renderHook(() => useIndexedDB());
    await waitFor(() => {
      expect(closedHook.current.isLoading).toBe(false);
    });
    expect(closedHook.current.db).toBeNull();
    expect(indexedDbOpen).not.toHaveBeenCalled();

    // Account A (Desktop identity without accountId) backed by its own Runtime storage.
    const aliceBacking = createFakeNimiStorage();
    const alice = createMockScope(aliceBacking.storage, 'connection-alice-1');
    expect(bindNimiStorageScope(alice.scope, 'identity-alice')).toBe(true);

    const dbA = await openDatabase();
    expect(dbA).toBeDefined();

    const { result: openHook } = renderHook(() => useIndexedDB());
    await waitFor(() => {
      expect(openHook.current.isLoading).toBe(false);
    });
    expect(openHook.current.db).not.toBeNull();
    expect(indexedDbOpen).not.toHaveBeenCalled();

    // Empty initially.
    expect(await hasChats(dbA!)).toBe(false);
    expect(await getAll(dbA!)).toEqual([]);
    expect(await getNextId(dbA!)).toBe('1');

    // Concurrent createChatWithNextId allocates unique sequential IDs and urlIds.
    const [created1, created2] = await Promise.all([
      createChatWithNextId(dbA!, [textMessage('m1', 'user', 'Build app')], 'landing', 'Landing page', undefined, true),
      createChatWithNextId(dbA!, [textMessage('m2', 'user', 'Build blog')], 'landing', 'Blog app', undefined, true),
    ]);
    expect(created1).toEqual({ id: '1', urlId: 'landing' });
    expect(created2).toEqual({ id: '2', urlId: 'landing-2' });
    expect(await hasChats(dbA!)).toBe(true);
    expect(await getNextId(dbA!)).toBe('3');
    expect(await getUrlId(dbA!, 'landing')).toBe('landing-3');

    // Read by ID, urlId, and mixed getMessages.
    const byId = await getMessagesById(dbA!, '1');
    const byUrl = await getMessagesByUrlId(dbA!, 'landing-2');
    expect(byId.description).toBe('Landing page');
    expect(byUrl.id).toBe('2');
    expect((await getMessages(dbA!, 'landing')).id).toBe('1');

    // Update description, metadata, messages, fork, and duplicate.
    await updateChatDescription(dbA!, '1', 'Landing v2');
    await updateChatMetadata(dbA!, '1', { gitUrl: 'https://example.com/repo.git', gitBranch: 'main' });
    await setMessages(
      dbA!,
      '1',
      [textMessage('m1', 'user', 'Build app'), textMessage('m1a', 'assistant', 'Done!')],
      'landing',
      'Landing v2',
      '2026-12-08T12:00:00.000Z',
      { gitUrl: 'https://example.com/repo.git', gitBranch: 'main' },
    );

    const forkedUrlId = await forkChat(dbA!, '1', 'm1');
    const forked = await getMessagesByUrlId(dbA!, forkedUrlId);
    expect(forked.description).toBe('Landing v2 (fork)');
    expect(forked.messages).toHaveLength(1);

    const dupUrlId = await duplicateChat(dbA!, '1');
    const dup = await getMessagesByUrlId(dbA!, dupUrlId);
    expect(dup.description).toBe('Landing v2 (copy)');
    expect(dup.messages).toHaveLength(2);

    // Snapshots: small inline JSON AND oversized (>200 KB) asset overflow!
    await setSnapshot(dbA!, '1', {
      chatIndex: 'm1a',
      files: {
        '/home/project/index.ts': { type: 'file', content: 'export const x = 1;', isBinary: false },
      },
    });
    expect((await getSnapshot(dbA!, '1'))?.chatIndex).toBe('m1a');

    const largeContent = 'A'.repeat(230 * 1024);
    await setSnapshot(dbA!, '2', {
      chatIndex: 'm2',
      files: {
        '/home/project/bundle.txt': { type: 'file', content: largeContent, isBinary: false },
      },
    });
    expect(aliceBacking.assetsMap.size).toBeGreaterThan(0);

    const restoredLarge = await getSnapshot(dbA!, '2');
    expect(restoredLarge?.files['/home/project/bundle.txt']?.type).toBe('file');

    if (restoredLarge?.files['/home/project/bundle.txt']?.type === 'file') {
      expect(restoredLarge.files['/home/project/bundle.txt'].content).toBe(largeContent);
    }

    // Delete snapshot and deleteById (removes both chat and snapshot).
    await deleteSnapshot(dbA!, '2');
    expect(await getSnapshot(dbA!, '2')).toBeUndefined();

    await deleteById(dbA!, '1');
    expect(await getMessagesById(dbA!, '1')).toBeUndefined();
    expect(await getSnapshot(dbA!, '1')).toBeUndefined();

    // chats.ts helpers work seamlessly on the Nimi handle.
    await saveChat(dbA!, {
      id: '10',
      urlId: 'imported-chat',
      description: 'Imported',
      messages: [textMessage('imp-1', 'user', 'Hello')],
      timestamp: '2026-12-08T13:00:00.000Z',
    });
    expect((await getChatById(dbA!, '10'))?.description).toBe('Imported');
    expect((await getAllChats(dbA!)).some((chat) => chat.id === '10')).toBe(true);

    // Plugins database stores metadata in JSON and binary packageBytes in storage.assets.
    const pkgBytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    const prevBytes = new Uint8Array([9, 8, 7]).buffer;

    const pluginRecord: InstalledPlugin = {
      id: 'acme/sample-plugin',
      manifest: { id: 'acme/sample-plugin', version: '1.0.0' },
      source: 'local',
      manifestSha256: 'sha-m',
      packageSha256: 'sha-p',
      packageBytes: pkgBytes,
      enabled: true,
      installedAt: '2026-12-08T12:00:00.000Z',
      previous: {
        manifest: { id: 'acme/sample-plugin', version: '0.9.0' },
        manifestSha256: 'sha-m0',
        packageSha256: 'sha-p0',
        packageBytes: prevBytes,
      },
      configuration: { debug: true },
    };

    await pluginDatabase.putWithLog(pluginRecord, {
      id: 'log-1',
      pluginId: pluginRecord.id,
      time: '2026-12-08T12:00:00.000Z',
      level: 'info',
      message: 'Installed',
    });

    const loadedPlugin = await pluginDatabase.get(pluginRecord.id);
    expect(loadedPlugin?.enabled).toBe(true);
    expect(Array.from(new Uint8Array(loadedPlugin!.packageBytes))).toEqual([1, 2, 3, 4, 5]);
    expect(Array.from(new Uint8Array(loadedPlugin!.previous!.packageBytes))).toEqual([9, 8, 7]);
    expect(await pluginDatabase.logs(pluginRecord.id)).toHaveLength(1);

    // Account A signs out -> dbA fails closed immediately and cannot be used anymore.
    alice.controller.abort();
    clearNimiStorageScope(true);
    await expect(getAll(dbA!)).rejects.toThrow('Nimi storage session is no longer active.');
    await expect(pluginDatabase.getAll()).rejects.toThrow('Plugin storage is unavailable until signed in.');

    // Simulate reload for Account B (separate Runtime storage, NO accountId).
    resetNimiStorageScopeForTests();

    const bobBacking = createFakeNimiStorage();
    const bob = createMockScope(bobBacking.storage, 'connection-bob-1');
    expect(bindNimiStorageScope(bob.scope, 'identity-bob')).toBe(true);

    const dbB = await openDatabase();
    expect(dbB).toBeDefined();

    // Account B sees zero chats and zero plugins from Account A.
    expect(await hasChats(dbB!)).toBe(false);
    expect(await getAll(dbB!)).toEqual([]);
    expect(await pluginDatabase.getAll()).toEqual([]);

    // Old dbA handle STILL cannot read or write Account B's storage!
    await expect(getAll(dbA!)).rejects.toThrow('Nimi storage session is no longer active.');

    // Account B writes and clears its own chats without touching Account A.
    await createChatWithNextId(dbB!, [textMessage('b1', 'user', 'Bob chat')], 'bob-1', 'Bob', undefined, true);
    expect(await getAll(dbB!)).toHaveLength(1);
    await deleteAllChats(dbB!);
    expect(await getAll(dbB!)).toEqual([]);

    // Account A's persisted storage still has Alice's chats & plugins intact!
    expect(aliceBacking.jsonDocs.size).toBeGreaterThan(0);
    expect(indexedDbOpen).not.toHaveBeenCalled();
  });

  it('gates Desktop (managed-web) workspace without accountId on connected scope, supports same-identity reconnect, and reloads on account switch', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const indexedDbOpen = vi.fn(() => {
      throw new Error('IndexedDB must never be touched in Nimi mode');
    });
    vi.stubGlobal('indexedDB', { open: indexedDbOpen });

    const aliceBacking = createFakeNimiStorage();
    const bobBacking = createFakeNimiStorage();

    const shell = createMockNimiShell({
      carrier: 'managed-web',
      identity: { status: 'signed-out' },
      scope: null,
    });

    const onReload = vi.fn();

    function Composer() {
      const access = useBoltAccess()!;
      return (
        <button data-testid="bolt-workspace" onClick={access.openCenter}>
          {access.state}
        </button>
      );
    }

    const { queryByTestId } = render(
      <BoltRuntimeBoundary onAccountSwitchReload={onReload}>
        <Composer />
      </BoltRuntimeBoundary>,
    );

    expect(queryByTestId('bolt-workspace')).toBeNull();
    expect(getActiveNimiStorageScope()).toBeNull();
    expect(await openDatabase()).toBeUndefined();

    // Alice signs in on Desktop (NO accountId!) before Runtime connects: workspace stays gated until scope connects.
    const aliceIdentityController = new AbortController();
    act(() => {
      shell.snapshot = {
        ...shell.snapshot,
        identity: {
          status: 'signed-in',
          user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
          viewKey: 'identity-1',
          signal: aliceIdentityController.signal,
        },
        runtime: { status: 'disconnected' },
      };
      shell.scope = null;
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    expect(queryByTestId('bolt-workspace')).toBeNull();
    expect(await openDatabase()).toBeUndefined();

    // Alice's Runtime scope connects -> workspace mounts and storage binds to Alice's scope.
    const aliceScope1 = createMockScope(aliceBacking.storage, 'connection-1');
    act(() => {
      shell.scope = aliceScope1.scope as unknown as NimiAppScope;
      shell.snapshot = {
        ...shell.snapshot,
        runtime: { status: 'connected', scope: aliceScope1.scope as unknown as NimiAppScope },
        view: { viewKey: shell.scope.viewKey, scope: shell.scope },
      };
      shell.dispatchEvent(
        new CustomEvent('nimi:scope-change', { detail: { scope: shell.scope, viewKey: 'connection-1' } }),
      );
    });

    await waitFor(() => {
      expect(queryByTestId('bolt-workspace')).not.toBeNull();
    });
    expect(getActiveNimiStorageScope()).toBe(aliceScope1.scope);

    const composer = queryByTestId('bolt-workspace')!;
    fireEvent.click(composer);
    expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'models', slotId: 'main' });
    act(() => {
      shell.locale = 'zh';
      shell.scope = null;
      shell.snapshot = {
        ...shell.snapshot,
        runtime: { status: 'disconnected' },
        view: { viewKey: 'connection-1', scope: null },
      };
      shell.dispatchEvent(new CustomEvent('nimi:disconnected'));
    });
    expect(queryByTestId('bolt-workspace')).toBe(composer);
    expect(document.documentElement.lang).toBe('zh');
    fireEvent.click(composer);
    expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'account' });
    act(() => {
      shell.scope = aliceScope1.scope as unknown as NimiAppScope;
      shell.snapshot = {
        ...shell.snapshot,
        runtime: { status: 'connected', scope: shell.scope },
        view: { viewKey: shell.scope.viewKey, scope: shell.scope },
      };
      shell.dispatchEvent(new CustomEvent('nimi:scope-change'));
    });

    const dbAlice = await openDatabase();
    expect(dbAlice).toBeDefined();
    await createChatWithNextId(dbAlice!, [textMessage('a1', 'user', 'Alice chat')], 'a1', 'Alice', undefined, true);

    // Same-identity Runtime reconnect (identity-1, new connection-2) rebinds seamlessly without reloading.
    useToolAccessStore.getState().setMode('full-access');
    expect(localStorage.getItem('tool_access_mode')).toBeNull();
    aliceScope1.controller.abort();

    const aliceScope2 = createMockScope(aliceBacking.storage, 'connection-2');
    act(() => {
      shell.scope = aliceScope2.scope as unknown as NimiAppScope;
      shell.snapshot = {
        ...shell.snapshot,
        runtime: { status: 'connected', scope: aliceScope2.scope as unknown as NimiAppScope },
        view: { viewKey: shell.scope.viewKey, scope: shell.scope },
      };
      shell.dispatchEvent(
        new CustomEvent('nimi:scope-change', { detail: { scope: shell.scope, viewKey: 'connection-2' } }),
      );
    });

    expect(onReload).not.toHaveBeenCalled();
    expect(getActiveNimiStorageScope()).toBe(aliceScope2.scope);
    expect(useToolAccessStore.getState().mode).toBe('ask-for-all');
    expect(await getAll(dbAlice!)).toHaveLength(1);

    // Alice signs out -> workspace unmounts and storage fails closed.
    aliceIdentityController.abort();
    aliceScope2.controller.abort();
    act(() => {
      shell.scope = null;
      shell.snapshot = {
        ...shell.snapshot,
        identity: { status: 'signed-out' },
        view: null,
        runtime: { status: 'disconnected' },
      };
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    await waitFor(() => {
      expect(queryByTestId('bolt-workspace')).toBeNull();
    });
    expect(getActiveNimiStorageScope()).toBeNull();
    expect(await openDatabase()).toBeUndefined();

    // Bob signs in on Desktop (NO accountId!, viewKey: 'identity-2') -> triggers reload rather than reusing Alice's session!
    const bobScope = createMockScope(bobBacking.storage, 'connection-3');
    act(() => {
      shell.scope = bobScope.scope as unknown as NimiAppScope;
      shell.snapshot = {
        ...shell.snapshot,
        identity: {
          status: 'signed-in',
          user: { handle: 'bob', displayName: 'Bob', avatarUrl: null },
          viewKey: 'identity-2',
          signal: new AbortController().signal,
        },
        runtime: { status: 'connected', scope: bobScope.scope as unknown as NimiAppScope },
        view: { viewKey: shell.scope.viewKey, scope: shell.scope },
      };
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
    });

    expect(onReload).toHaveBeenCalledTimes(1);
    expect(queryByTestId('bolt-workspace')).toBeNull();
    expect(getActiveNimiStorageScope()).toBeNull();
    expect(await openDatabase()).toBeUndefined();
    expect(indexedDbOpen).not.toHaveBeenCalled();
  });

  it('supports guest-preview without upfront login, gates AI on demand, retains drafts across transient disconnects, and clears private state on sign-out/revocation', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const indexedDbOpen = vi.fn(() => {
      throw new Error('IndexedDB must never be touched in Nimi mode');
    });
    vi.stubGlobal('indexedDB', { open: indexedDbOpen });

    const aliceBacking = createFakeNimiStorage();

    const shell = createMockNimiShell({
      carrier: 'hosted-web',
      accessMode: 'guest-preview',
      identity: { status: 'signed-out' },
      scope: null,
      slotReady: false,
    });

    const onReload = vi.fn();
    const onPrivateReset = vi.fn();
    const unregisterReset = registerPrivateSessionResetHandler(onPrivateReset);

    const aiResults: boolean[] = [];

    function GuestWorkbench() {
      const access = useBoltAccess()!;
      const [draft, setDraft] = useState('');

      return (
        <div data-testid="guest-workbench">
          <input aria-label="Prompt draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <button
            type="button"
            onClick={() => {
              void access.requireAiAccess?.('Discuss code with AI').then((ok) => {
                aiResults.push(ok);
              });
            }}
          >
            Send AI
          </button>
        </div>
      );
    }

    try {
      const view = render(
        <BoltRuntimeBoundary onAccountSwitchReload={onReload}>
          <GuestWorkbench />
        </BoltRuntimeBoundary>,
      );

      // Cold guest visit renders immediately without passively opening Nimi Center or touching IndexedDB.
      expect(view.getByTestId('guest-workbench')).toBeTruthy();
      expect(shell.openCenter).not.toHaveBeenCalled();
      expect(shell.requireRuntime).not.toHaveBeenCalled();
      expect(indexedDbOpen).not.toHaveBeenCalled();

      // Guest types a draft and triggers an AI action -> requireNimiRuntime blocks & prompts, preserving draft.
      const input = view.getByLabelText('Prompt draft') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Improve typography spacing' } });
      fireEvent.click(view.getByRole('button', { name: 'Send AI' }));

      await waitFor(() => expect(aiResults).toEqual([false]));
      expect(shell.requireRuntime).toHaveBeenCalledWith(
        expect.objectContaining({ feature: 'Discuss code with AI', action: 'ai', slotId: 'main' }),
      );
      expect((view.getByLabelText('Prompt draft') as HTMLInputElement).value).toBe('Improve typography spacing');

      // Guest signs in & connects with ready main slot -> draft stays intact, storage binds, AI succeeds.
      const aliceScope = createMockScope(aliceBacking.storage, 'connection-guest-1');
      (aliceScope.scope as unknown as { features: { modelSettings: boolean } }).features = { modelSettings: true };
      shell.__setSlotReady(true);
      act(() => {
        shell.scope = aliceScope.scope as unknown as NimiAppScope;
        shell.snapshot = {
          ...shell.snapshot,
          identity: {
            status: 'signed-in',
            user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
            viewKey: 'identity-guest-alice',
            signal: new AbortController().signal,
          },
          runtime: { status: 'connected', scope: shell.scope },
          view: { viewKey: shell.scope.viewKey, scope: shell.scope },
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: shell.scope, viewKey: 'connection-guest-1', retained: false, reason: 'connected' },
          }),
        );
      });

      expect((view.getByLabelText('Prompt draft') as HTMLInputElement).value).toBe('Improve typography spacing');
      expect(getActiveNimiStorageScope()).toBe(aliceScope.scope);
      updateProfile({ username: 'Alice Workspace' });
      usePluginStore.setState({ plugins: [{ id: 'p1' } as InstalledPlugin], initialized: true });
      useToolAccessStore.getState().setMode('full-access');

      fireEvent.click(view.getByRole('button', { name: 'Send AI' }));
      await waitFor(() => expect(aiResults).toEqual([false, true]));

      // Transient disconnect (retained: true) preserves mounted workspace & unsent draft, even across same-tick state-change.
      act(() => {
        shell.scope = null;
        shell.snapshot = {
          ...shell.snapshot,
          runtime: { status: 'recovering' },
          view: { viewKey: 'connection-guest-1', scope: null },
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: {
              scope: null,
              viewKey: 'connection-guest-1',
              retained: true,
              reason: 'transient-disconnect',
            },
          }),
        );
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
      });

      expect(onPrivateReset).not.toHaveBeenCalled();
      expect(nimiSessionPostureStore.get()).toBe('retained-disconnect');
      expect((view.getByLabelText('Prompt draft') as HTMLInputElement).value).toBe('Improve typography spacing');
      expect(getActiveNimiStorageScope()).toBeNull();

      // Sign-out (retained: false) clears private profile, plugins, tool access, workbench state, and remounts clean guest view.
      act(() => {
        shell.scope = null;
        shell.snapshot = {
          ...shell.snapshot,
          identity: { status: 'signed-out' },
          view: null,
          runtime: { status: 'disconnected' },
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
          }),
        );
      });

      expect(onPrivateReset).toHaveBeenCalledTimes(1);
      expect(profileStore.get().username).toBe('');
      expect(usePluginStore.getState().plugins).toEqual([]);
      expect(useToolAccessStore.getState().mode).toBe('ask-for-all');
      expect(getActiveNimiStorageScope()).toBeNull();
      expect((view.getByLabelText('Prompt draft') as HTMLInputElement).value).toBe('');
      expect(indexedDbOpen).not.toHaveBeenCalled();
    } finally {
      unregisterReset();
      usePluginStore.getState().reset();
    }
  });

  it('builds a self-contained runnable sample project for guest inspection without external scripts or shell actions', () => {
    const messages = createSampleProjectMessages();
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('user');
    expect(messages[1].role).toBe('assistant');

    const metadata = (messages[1] as { metadata?: { flags?: string[] } }).metadata;
    expect(metadata?.flags).toContain('imported-project-files');

    const assistantText = messages[1].parts
      .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
      .map((part) => part.text)
      .join('');

    expect(assistantText).toContain('<boltArtifact id="imported-files"');
    expect(assistantText).not.toContain('type="shell"');
    expect(assistantText).not.toContain('type="start"');
    expect(SAMPLE_PROJECT_FILES.map((file) => file.path)).toEqual([
      'package.json',
      'server.mjs',
      'index.html',
      'styles.css',
      'app.js',
      'README.md',
    ]);
  });

  it('retires cached private state on a late revoked mount with no diagnostic', () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const shell = createMockNimiShell({
      identity: {
        status: 'signed-in',
        user: { displayName: 'Alice', handle: 'alice', avatarUrl: null },
        viewKey: 'identity-alice',
        signal: new AbortController().signal,
      },
    });
    shell.snapshot = { ...shell.snapshot, revoked: true };
    usePluginStore.setState({ plugins: [{ id: 'private' } as InstalledPlugin], initialized: true });

    const view = render(
      <BoltRuntimeBoundary>
        <input />
      </BoltRuntimeBoundary>,
    );
    expect(usePluginStore.getState().plugins).toEqual([]);
    expect(view.queryByRole('textbox')).toBeNull();
    expect(getActiveNimiStorageScope()).toBeNull();
  });

  it('clears private state on nimi:revoked -> scope-change(revoked) -> state-change while signed-in without forcing reload, then returns cleanly to guest mode on sign-out', async () => {
    vi.stubEnv('BOLT_NIMI', 'true');

    const aliceBacking = createFakeNimiStorage();
    const aliceScope = createMockScope(aliceBacking.storage, 'connection-revoked-1');

    const shell = createMockNimiShell({
      carrier: 'hosted-web',
      accessMode: 'guest-preview',
      identity: {
        status: 'signed-in',
        user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
        viewKey: 'identity-revoked-alice',
        signal: new AbortController().signal,
      },
      scope: aliceScope.scope,
      slotReady: true,
    });

    const onReload = vi.fn();
    const onPrivateReset = vi.fn();
    const unregisterReset = registerPrivateSessionResetHandler(onPrivateReset);

    function DraftView() {
      const [draft, setDraft] = useState('');

      return <input aria-label="Private draft" value={draft} onChange={(event) => setDraft(event.target.value)} />;
    }

    try {
      const view = render(
        <BoltRuntimeBoundary onAccountSwitchReload={onReload}>
          <DraftView />
        </BoltRuntimeBoundary>,
      );

      expect(getActiveNimiStorageScope()).toBe(aliceScope.scope);
      expect(nimiSessionPostureStore.get()).toBe('connected');

      const dbBeforeRevoke = await openDatabase();
      expect(dbBeforeRevoke).toBeDefined();

      updateProfile({ username: 'Alice Private' });
      usePluginStore.setState({ plugins: [{ id: 'p-revoked' } as InstalledPlugin], initialized: true });
      useToolAccessStore.getState().setMode('full-access');
      fireEvent.change(view.getByLabelText('Private draft'), { target: { value: 'Secret work' } });

      // Same-tick revocation burst while identity remains signed-in.
      act(() => {
        shell.scope = null;
        shell.snapshot = {
          ...shell.snapshot,
          runtime: { status: 'disconnected' },
          revoked: true,
          issue: {
            area: 'runtime',
            reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED',
            message: 'Paused in Home',
          },
          view: null,
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:revoked', { detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' } }),
        );
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: null, viewKey: null, retained: false, reason: 'revoked' },
          }),
        );
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
      });

      // Must NOT blow away <nimi-shell>'s revocation UI with window.location.reload().
      expect(onReload).not.toHaveBeenCalled();
      expect(onPrivateReset).toHaveBeenCalledTimes(1);
      expect(getActiveNimiStorageScope()).toBeNull();
      expect(nimiSessionPostureStore.get()).toBe('guest');
      expect(profileStore.get().username).toBe('');
      expect(usePluginStore.getState().plugins).toEqual([]);
      expect(useToolAccessStore.getState().mode).toBe('ask-for-all');
      expect((view.getByLabelText('Private draft') as HTMLInputElement).value).toBe('');
      await expect(getAll(dbBeforeRevoke!)).rejects.toThrow('Nimi storage session is no longer active.');

      // Explicit sign-out transitions cleanly to guest mode with zero reload.
      act(() => {
        shell.snapshot = {
          ...shell.snapshot,
          identity: { status: 'signed-out' },
          view: null,
          runtime: { status: 'disconnected' },
          revoked: false,
          issue: null,
        };
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
      });

      expect(onReload).not.toHaveBeenCalled();
      expect(nimiSessionPostureStore.get()).toBe('guest');
      expect(view.getByLabelText('Private draft')).toBeTruthy();

      // Same-account fresh admission after explicit sign-out works without reload, while old handle stays rejected.
      const aliceScope2 = createMockScope(aliceBacking.storage, 'connection-revoked-2');
      act(() => {
        shell.scope = aliceScope2.scope as unknown as NimiAppScope;
        shell.snapshot = {
          ...shell.snapshot,
          identity: {
            status: 'signed-in',
            user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
            viewKey: 'identity-revoked-alice',
            signal: new AbortController().signal,
          },
          runtime: { status: 'connected', scope: shell.scope },
          view: { viewKey: shell.scope.viewKey, scope: shell.scope },
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: shell.scope, viewKey: 'connection-revoked-2', retained: false, reason: 'connected' },
          }),
        );
      });

      expect(onReload).not.toHaveBeenCalled();
      expect(getActiveNimiStorageScope()).toBe(aliceScope2.scope);
      await expect(getAll(dbBeforeRevoke!)).rejects.toThrow('Nimi storage session is no longer active.');

      // session-changed (retained: false) clears private stores cleanly without reloading.
      updateProfile({ username: 'Alice Session 2' });
      usePluginStore.setState({ plugins: [{ id: 'p-s2' } as InstalledPlugin], initialized: true });
      useToolAccessStore.getState().setMode('full-access');
      act(() => {
        shell.scope = null;
        shell.snapshot = { ...shell.snapshot, runtime: { status: 'disconnected' }, view: null };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: null, viewKey: null, retained: false, reason: 'session-changed' },
          }),
        );
      });

      expect(onReload).not.toHaveBeenCalled();
      expect(profileStore.get().username).toBe('');
      expect(usePluginStore.getState().plugins).toEqual([]);
      expect(useToolAccessStore.getState().mode).toBe('ask-for-all');
      expect(nimiSessionPostureStore.get()).toBe('guest');

      // Cross-account switch to Bob MUST trigger reload.
      const bobScope = createMockScope(createFakeNimiStorage().storage, 'connection-bob');
      act(() => {
        shell.scope = bobScope.scope as unknown as NimiAppScope;
        shell.snapshot = {
          ...shell.snapshot,
          identity: {
            status: 'signed-in',
            user: { handle: 'bob', displayName: 'Bob', avatarUrl: null },
            viewKey: 'identity-revoked-bob',
            signal: new AbortController().signal,
          },
          runtime: { status: 'connected', scope: shell.scope },
          view: { viewKey: shell.scope.viewKey, scope: shell.scope },
        };
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
      });

      expect(onReload).toHaveBeenCalledTimes(1);
    } finally {
      unregisterReset();
      usePluginStore.getState().reset();
    }
  });

  it('holds checking posture across cold-restore signed-in + disconnected pre-connect window and settles to guest if connectRuntime never starts', () => {
    vi.stubEnv('BOLT_NIMI', 'true');
    vi.useFakeTimers();

    try {
      // (a) Cold restore: checking -> signed-in + disconnected -> connecting -> connected (never flashes guest).
      const shell = createMockNimiShell({
        carrier: 'hosted-web',
        accessMode: 'guest-preview',
        identity: { status: 'checking' },
        scope: null,
      });

      const observedPostures: string[] = [nimiSessionPostureStore.get()];

      const unsub = nimiSessionPostureStore.listen((posture) => {
        observedPostures.push(posture);
      });

      const firstView = render(
        <BoltRuntimeBoundary>
          <div data-testid="cold-restore">ok</div>
        </BoltRuntimeBoundary>,
      );

      expect(nimiSessionPostureStore.get()).toBe('checking');

      // Intermediate snapshot published inside navigator.locks.request before connectRuntime() runs.
      act(() => {
        shell.snapshot = {
          ...shell.snapshot,
          identity: {
            status: 'signed-in',
            user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
            viewKey: 'identity-cold-alice',
            signal: new AbortController().signal,
          },
          runtime: { status: 'disconnected' },
          issue: null,
          view: null,
        };
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
      });

      expect(nimiSessionPostureStore.get()).toBe('checking');
      expect(observedPostures).not.toContain('guest');

      // connectRuntime() starts shortly after and cancels the grace timer.
      act(() => {
        vi.advanceTimersByTime(50);
        shell.snapshot = { ...shell.snapshot, runtime: { status: 'connecting' } };
        shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }));
        vi.advanceTimersByTime(500);
      });

      expect(nimiSessionPostureStore.get()).toBe('checking');
      expect(observedPostures).not.toContain('guest');

      // Runtime finishes connecting.
      const aliceScope = createMockScope(createFakeNimiStorage().storage, 'connection-cold-1');
      act(() => {
        shell.scope = aliceScope.scope as unknown as NimiAppScope;
        shell.snapshot = {
          ...shell.snapshot,
          runtime: { status: 'connected', scope: shell.scope },
          view: { viewKey: shell.scope.viewKey, scope: shell.scope },
        };
        shell.dispatchEvent(
          new CustomEvent('nimi:scope-change', {
            detail: { scope: shell.scope, viewKey: 'connection-cold-1', retained: false, reason: 'connected' },
          }),
        );
      });

      expect(nimiSessionPostureStore.get()).toBe('connected');
      expect(observedPostures).not.toContain('guest');

      unsub();
      firstView.unmount();
      document.body.innerHTML = '';
      resetNimiStorageScopeForTests();

      // (b) Reload after prior manual disconnect: signed-in + disconnected with no connecting settles to guest after grace window.
      const manualShell = createMockNimiShell({
        carrier: 'hosted-web',
        accessMode: 'guest-preview',
        identity: {
          status: 'signed-in',
          user: { handle: 'alice', displayName: 'Alice', avatarUrl: null },
          viewKey: 'identity-manual-alice',
          signal: new AbortController().signal,
        },
        scope: null,
      });
      manualShell.snapshot = {
        ...manualShell.snapshot,
        runtime: { status: 'disconnected' },
        issue: null,
        view: null,
      };

      render(
        <BoltRuntimeBoundary>
          <div data-testid="manual-reload">ok</div>
        </BoltRuntimeBoundary>,
      );

      expect(nimiSessionPostureStore.get()).toBe('checking');

      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(nimiSessionPostureStore.get()).toBe('guest');

      // Subsequent recheck state-change while still signed-in + disconnected must not bounce back to checking.
      act(() => {
        manualShell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: manualShell.snapshot } }));
      });

      expect(nimiSessionPostureStore.get()).toBe('guest');
    } finally {
      vi.useRealTimers();
    }
  });
});
