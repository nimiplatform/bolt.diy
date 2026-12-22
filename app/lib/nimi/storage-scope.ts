import type { NimiAppScope } from '@nimiplatform/app-shell';
import { isNimiStorageNotFoundError as isSdkNimiStorageNotFoundError } from '@nimiplatform/sdk/app';
import type { JsonValue } from '@nimiplatform/sdk/types';
import { atom } from 'nanostores';

export type NimiSessionPosture = 'checking' | 'connected' | 'retained-disconnect' | 'guest';

export const nimiSessionPostureStore = atom<NimiSessionPosture>('checking');

export function setNimiSessionPosture(posture: NimiSessionPosture): void {
  if (nimiSessionPostureStore.get() !== posture) {
    nimiSessionPostureStore.set(posture);
  }
}

export type NimiStorageScope = Pick<NimiAppScope, 'signal' | 'viewKey'> & {
  readonly client: Pick<NimiAppScope['client'], 'storage'>;
};

const MAX_INLINE_JSON_BYTES = 200 * 1024;
const NIMI_DB_MARKER = Symbol.for('bolt.nimi.storage.database');

interface NimiStorageDatabaseHandle {
  readonly [NIMI_DB_MARKER]: true;
  readonly name: string;
  readonly version: number;
  readonly objectStoreNames: {
    readonly length: number;
    contains: (name: string) => boolean;
    [Symbol.iterator]: () => IterableIterator<string>;
  };
  readonly scope: NimiStorageScope;
  readonly identityViewKey: string | null;
  readonly sessionGeneration: number;
  close: () => void;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');
const scopeQueues = new WeakMap<NimiStorageScope['client']['storage'], Map<string, Promise<unknown>>>();

let activeScope: NimiStorageScope | null = null;
let activeScopeAbortListener: (() => void) | null = null;
let activeIdentityViewKey: string | null = null;
let admittedIdentityViewKey: string | null = null;
let retired = false;
let sessionGeneration = 0;

const scopeListeners = new Set<() => void>();

function notifyNimiStorageScopeChange(): void {
  for (const listener of scopeListeners) {
    listener();
  }
}

export function subscribeNimiStorageScope(listener: () => void): () => void {
  scopeListeners.add(listener);

  return () => {
    scopeListeners.delete(listener);
  };
}

function detachAbortListener(): void {
  if (activeScope && activeScopeAbortListener) {
    activeScope.signal.removeEventListener('abort', activeScopeAbortListener);
  }

  activeScopeAbortListener = null;
}

export function isNimiMode(): boolean {
  return Boolean(import.meta.env.BOLT_NIMI);
}

export function isDifferentAdmittedNimiIdentity(identityViewKey: string): boolean {
  const normalized = identityViewKey.trim();

  if (!normalized || admittedIdentityViewKey === null) {
    return false;
  }

  return admittedIdentityViewKey !== normalized;
}

export function canAdmitNimiIdentity(
  identityViewKey: string,
  options?: { allowSameIdentityAfterRetire?: boolean },
): boolean {
  const normalized = identityViewKey.trim();

  if (!normalized) {
    return false;
  }

  if (admittedIdentityViewKey !== null && admittedIdentityViewKey !== normalized) {
    return false;
  }

  if (retired && !(options?.allowSameIdentityAfterRetire && admittedIdentityViewKey === normalized)) {
    return false;
  }

  return true;
}

export function bindNimiStorageScope(
  scope: NimiStorageScope,
  identityViewKey?: string,
  options?: { allowSameIdentityAfterRetire?: boolean },
): boolean {
  if (!scope || scope.signal.aborted) {
    return false;
  }

  const resolvedIdentityKey = (identityViewKey ?? scope.viewKey).trim();

  if (!resolvedIdentityKey) {
    return false;
  }

  const sameIdentity = admittedIdentityViewKey === resolvedIdentityKey;
  const canRebindRetiredSameIdentity = Boolean(options?.allowSameIdentityAfterRetire && sameIdentity);

  if (admittedIdentityViewKey !== null && (!sameIdentity || (retired && !canRebindRetiredSameIdentity))) {
    detachAbortListener();
    retired = true;
    sessionGeneration += 1;
    activeScope = null;
    activeIdentityViewKey = null;
    notifyNimiStorageScopeChange();

    return false;
  }

  if (retired && canRebindRetiredSameIdentity) {
    sessionGeneration += 1;
  }

  if (activeScope !== scope) {
    detachAbortListener();

    const onAbort = () => {
      if (activeScope === scope) {
        activeScope = null;
        activeScopeAbortListener = null;
        notifyNimiStorageScopeChange();
      }
    };

    scope.signal.addEventListener('abort', onAbort, { once: true });
    activeScope = scope;
    activeScopeAbortListener = onAbort;
  }

  admittedIdentityViewKey = resolvedIdentityKey;
  activeIdentityViewKey = resolvedIdentityKey;
  retired = false;
  notifyNimiStorageScopeChange();

  return true;
}

export function clearNimiStorageScope(retire = false): void {
  detachAbortListener();
  activeScope = null;
  activeIdentityViewKey = null;

  if (retire && admittedIdentityViewKey !== null) {
    retired = true;
    sessionGeneration += 1;
  }

  notifyNimiStorageScopeChange();
}

export function getActiveNimiStorageScope(): NimiStorageScope | null {
  if (retired || !activeScope || activeScope.signal.aborted) {
    return null;
  }

  return activeScope;
}

export function getActiveNimiIdentityViewKey(): string | null {
  if (retired) {
    return null;
  }

  return activeIdentityViewKey;
}

export function resolveNimiStorageScopeForHandle(
  boundScope: NimiStorageScope,
  boundIdentityViewKey: string | null,
  boundSessionGeneration?: number,
): NimiStorageScope | null {
  if (retired) {
    return null;
  }

  if (boundSessionGeneration !== undefined && boundSessionGeneration !== sessionGeneration) {
    return null;
  }

  if (!boundScope.signal.aborted && activeScope === boundScope) {
    return boundScope;
  }

  if (
    boundIdentityViewKey !== null &&
    activeIdentityViewKey === boundIdentityViewKey &&
    activeScope &&
    !activeScope.signal.aborted
  ) {
    return activeScope;
  }

  return null;
}

export function createNimiStorageDatabaseHandle(scope: NimiStorageScope, identityViewKey: string | null): IDBDatabase {
  const storeNames = ['chats', 'snapshots'];

  const handle: NimiStorageDatabaseHandle = {
    [NIMI_DB_MARKER]: true,
    name: 'nimi-storage',
    version: 2,
    objectStoreNames: {
      length: storeNames.length,
      contains: (name: string) => storeNames.includes(name),
      [Symbol.iterator]: () => storeNames[Symbol.iterator](),
    },
    scope,
    identityViewKey,
    sessionGeneration,
    close: () => undefined,
  };

  return handle as unknown as IDBDatabase;
}

export function isNimiStorageDatabase(db: unknown): db is IDBDatabase & NimiStorageDatabaseHandle {
  return Boolean(db && typeof db === 'object' && NIMI_DB_MARKER in db);
}

export function requireNimiDatabaseScope(db: IDBDatabase | undefined): NimiStorageScope {
  if (!isNimiStorageDatabase(db)) {
    throw new Error('Nimi storage is unavailable until signed in.');
  }

  const scope = resolveNimiStorageScopeForHandle(db.scope, db.identityViewKey, db.sessionGeneration);

  if (!scope) {
    throw new Error('Nimi storage session is no longer active.');
  }

  scope.signal.throwIfAborted();

  return scope;
}

export function resetNimiStorageScopeForTests(): void {
  detachAbortListener();
  activeScope = null;
  activeIdentityViewKey = null;
  admittedIdentityViewKey = null;
  retired = false;
  sessionGeneration = 0;
  setNimiSessionPosture('checking');
  notifyNimiStorageScopeChange();
}

export function isNimiStorageNotFoundError(error: unknown): boolean {
  if (isSdkNimiStorageNotFoundError(error)) {
    return true;
  }

  if (!error || typeof error !== 'object') {
    return false;
  }

  const record = error as {
    reasonCode?: unknown;
    details?: { reasonCode?: unknown };
  };

  return (
    record.reasonCode === 'electron-standard-local-asset-not-found' ||
    record.details?.reasonCode === 'electron-standard-local-asset-not-found'
  );
}

export function serializeNimiScopeOperation<T>(
  scope: NimiStorageScope,
  queueKey: string,
  operation: () => Promise<T>,
): Promise<T> {
  let queues = scopeQueues.get(scope.client.storage);

  if (!queues) {
    queues = new Map();
    scopeQueues.set(scope.client.storage, queues);
  }

  const previous = queues.get(queueKey) ?? Promise.resolve();

  const next = previous
    .catch(() => undefined)
    .then(async () => {
      scope.signal.throwIfAborted();

      const result = await operation();
      scope.signal.throwIfAborted();

      return result;
    });

  queues.set(queueKey, next);

  return next;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(text));

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function safeNimiStoragePath(dir: string, prefix: string, rawId: string, ext: string): Promise<string> {
  if (/^[A-Za-z0-9_-]+$/.test(rawId) && prefix.length + rawId.length <= 80) {
    return `${dir}/${prefix}${rawId}.${ext}`;
  }

  const hash = await sha256Hex(rawId);

  return `${dir}/${prefix}h-${hash}.${ext}`;
}

export async function readNimiJsonDocument<T>(scope: NimiStorageScope, relativePath: string): Promise<T | null> {
  scope.signal.throwIfAborted();

  try {
    const doc = await scope.client.storage.readJson(relativePath);
    scope.signal.throwIfAborted();

    return doc.value as T;
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted();
    }

    if (isNimiStorageNotFoundError(error)) {
      return null;
    }

    throw error;
  }
}

export async function writeNimiJsonDocument(
  scope: NimiStorageScope,
  relativePath: string,
  value: unknown,
): Promise<void> {
  scope.signal.throwIfAborted();

  const normalized = JSON.parse(JSON.stringify(value)) as JsonValue;
  await scope.client.storage.writeJson(relativePath, normalized);
  scope.signal.throwIfAborted();
}

export async function removeNimiJsonDocument(scope: NimiStorageScope, relativePath: string): Promise<void> {
  scope.signal.throwIfAborted();

  try {
    await scope.client.storage.removeJson(relativePath);
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted();
    }

    if (!isNimiStorageNotFoundError(error)) {
      throw error;
    }
  }

  scope.signal.throwIfAborted();
}

export async function readNimiAssetBytes(scope: NimiStorageScope, relativePath: string): Promise<Uint8Array | null> {
  scope.signal.throwIfAborted();

  try {
    const { range, body } = await scope.client.storage.assets.read({ relativePath });
    scope.signal.throwIfAborted();

    const bytes = new Uint8Array(range.length);

    let offset = 0;

    for await (const chunk of body) {
      scope.signal.throwIfAborted();
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    if (offset !== range.length) {
      throw new Error(`Incomplete Nimi asset read for ${relativePath}`);
    }

    return bytes;
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted();
    }

    if (isNimiStorageNotFoundError(error)) {
      return null;
    }

    throw error;
  }
}

export async function writeNimiAssetBytes(
  scope: NimiStorageScope,
  relativePath: string,
  bytes: Uint8Array,
  mediaType: string,
): Promise<void> {
  scope.signal.throwIfAborted();
  await scope.client.storage.assets.write({
    relativePath,
    body: bytes,
    mediaType,
    overwrite: true,
  });
  scope.signal.throwIfAborted();
}

export async function removeNimiAsset(scope: NimiStorageScope, relativePath: string): Promise<void> {
  scope.signal.throwIfAborted();

  try {
    await scope.client.storage.assets.remove(relativePath);
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted();
    }

    if (!isNimiStorageNotFoundError(error)) {
      throw error;
    }
  }

  scope.signal.throwIfAborted();
}

export async function readNimiJsonOrAsset<T>(
  scope: NimiStorageScope,
  relativePath: string,
  storageKind?: 'json' | 'asset',
): Promise<T | null> {
  if (storageKind === 'asset') {
    const bytes = await readNimiAssetBytes(scope, relativePath);

    return bytes ? (JSON.parse(textDecoder.decode(bytes)) as T) : null;
  }

  const doc = await readNimiJsonDocument<T>(scope, relativePath);

  if (doc !== null || storageKind === 'json') {
    return doc;
  }

  const bytes = await readNimiAssetBytes(scope, relativePath);

  return bytes ? (JSON.parse(textDecoder.decode(bytes)) as T) : null;
}

export async function writeNimiJsonOrAsset(
  scope: NimiStorageScope,
  relativePath: string,
  value: unknown,
  previousKind?: 'json' | 'asset',
): Promise<'json' | 'asset'> {
  scope.signal.throwIfAborted();

  const encoded = JSON.stringify(value);
  const rawBytes = textEncoder.encode(encoded);
  const bytes = new Uint8Array(rawBytes.byteLength);
  bytes.set(rawBytes);

  if (bytes.byteLength <= MAX_INLINE_JSON_BYTES) {
    await scope.client.storage.writeJson(relativePath, JSON.parse(encoded) as JsonValue);
    scope.signal.throwIfAborted();

    if (previousKind === 'asset') {
      await removeNimiAsset(scope, relativePath);
    }

    return 'json';
  }

  await writeNimiAssetBytes(scope, relativePath, bytes, 'application/json');

  if (previousKind === 'json') {
    await removeNimiJsonDocument(scope, relativePath);
  }

  return 'asset';
}

export async function removeNimiJsonOrAsset(
  scope: NimiStorageScope,
  relativePath: string,
  storageKind?: 'json' | 'asset',
): Promise<void> {
  if (storageKind === 'json') {
    await removeNimiJsonDocument(scope, relativePath);

    return;
  }

  if (storageKind === 'asset') {
    await removeNimiAsset(scope, relativePath);

    return;
  }

  await Promise.all([removeNimiJsonDocument(scope, relativePath), removeNimiAsset(scope, relativePath)]);
}
