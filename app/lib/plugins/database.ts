import {
  getActiveNimiStorageScope,
  isNimiMode,
  readNimiAssetBytes,
  readNimiJsonOrAsset,
  removeNimiAsset,
  removeNimiJsonOrAsset,
  safeNimiStoragePath,
  serializeNimiScopeOperation,
  writeNimiAssetBytes,
  writeNimiJsonOrAsset,
  type NimiStorageScope,
} from '~/lib/nimi/storage-scope';

const DATABASE_NAME = 'boltPlugins';
const DATABASE_VERSION = 1;
const MAX_PLUGIN_LOGS = 500;
const NIMI_PLUGINS_INDEX_PATH = 'bolt/plugins/index.json';
const NIMI_PLUGINS_LOGS_PATH = 'bolt/plugins/logs.json';
const NIMI_PLUGINS_QUEUE = 'bolt:plugins';
const NIMI_PLUGINS_LOGS_QUEUE = 'bolt:plugin-logs';

export type InstalledPlugin = {
  id: string;
  manifest: unknown;
  source: 'marketplace' | 'local';
  sourceCommit?: string;
  manifestSha256: string;
  packageSha256: string;
  packageBytes: ArrayBuffer;
  enabled: boolean;
  installedAt: string;
  previous?: InstalledPluginVersion;
  configuration: Record<string, string | boolean | number>;
};

export type InstalledPluginVersion = Pick<
  InstalledPlugin,
  'manifest' | 'sourceCommit' | 'manifestSha256' | 'packageSha256' | 'packageBytes'
>;

export type PluginLog = {
  id: string;
  pluginId: string;
  time: string;
  level: 'info' | 'warning' | 'error';
  message: string;
};

interface NimiPluginIndexEntry {
  id: string;
  metaPath: string;
  metaStorageKind: 'json' | 'asset';
  packageAssetPath: string;
  previousPackageAssetPath?: string;
}

interface NimiPluginsIndex {
  version: 1;
  plugins: Record<string, NimiPluginIndexEntry>;
}

type SerializedInstalledPluginVersion = Omit<InstalledPluginVersion, 'packageBytes'>;

type SerializedInstalledPlugin = Omit<InstalledPlugin, 'packageBytes' | 'previous'> & {
  previous?: SerializedInstalledPluginVersion;
};

function requirePluginNimiScope(): NimiStorageScope {
  const scope = getActiveNimiStorageScope();

  if (!scope) {
    throw new Error('Plugin storage is unavailable until signed in.');
  }

  scope.signal.throwIfAborted();

  return scope;
}

async function readNimiPluginsIndex(scope: NimiStorageScope): Promise<NimiPluginsIndex> {
  const stored = await readNimiJsonOrAsset<Partial<NimiPluginsIndex>>(scope, NIMI_PLUGINS_INDEX_PATH);

  if (!stored || typeof stored !== 'object' || !stored.plugins || typeof stored.plugins !== 'object') {
    return { version: 1, plugins: {} };
  }

  return {
    version: 1,
    plugins: { ...stored.plugins },
  };
}

async function writeNimiPluginsIndex(scope: NimiStorageScope, index: NimiPluginsIndex): Promise<void> {
  await writeNimiJsonOrAsset(scope, NIMI_PLUGINS_INDEX_PATH, index);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);

  return copy.buffer;
}

async function loadNimiPluginEntry(
  scope: NimiStorageScope,
  entry: NimiPluginIndexEntry,
): Promise<InstalledPlugin | undefined> {
  const [meta, pkgBytes, prevBytes] = await Promise.all([
    readNimiJsonOrAsset<SerializedInstalledPlugin>(scope, entry.metaPath, entry.metaStorageKind),
    readNimiAssetBytes(scope, entry.packageAssetPath),
    entry.previousPackageAssetPath ? readNimiAssetBytes(scope, entry.previousPackageAssetPath) : Promise.resolve(null),
  ]);

  if (!meta || !pkgBytes) {
    return undefined;
  }

  const { previous, ...rest } = meta;

  return {
    ...rest,
    packageBytes: toArrayBuffer(pkgBytes),
    ...(previous && prevBytes
      ? {
          previous: {
            ...previous,
            packageBytes: toArrayBuffer(prevBytes),
          },
        }
      : {}),
  };
}

async function putNimiPlugin(scope: NimiStorageScope, plugin: InstalledPlugin): Promise<string> {
  return serializeNimiScopeOperation(scope, NIMI_PLUGINS_QUEUE, async () => {
    const index = await readNimiPluginsIndex(scope);
    const existing = index.plugins[plugin.id];
    const metaPath = existing?.metaPath ?? (await safeNimiStoragePath('bolt/plugins', 'meta-', plugin.id, 'json'));

    const packageAssetPath =
      existing?.packageAssetPath ?? (await safeNimiStoragePath('bolt/plugins', 'pkg-', plugin.id, 'bin'));
    const previousPackageAssetPath = plugin.previous
      ? (existing?.previousPackageAssetPath ?? (await safeNimiStoragePath('bolt/plugins', 'prev-', plugin.id, 'bin')))
      : undefined;

    await writeNimiAssetBytes(scope, packageAssetPath, new Uint8Array(plugin.packageBytes), 'application/octet-stream');

    if (plugin.previous && previousPackageAssetPath) {
      await writeNimiAssetBytes(
        scope,
        previousPackageAssetPath,
        new Uint8Array(plugin.previous.packageBytes),
        'application/octet-stream',
      );
    } else if (existing?.previousPackageAssetPath) {
      await removeNimiAsset(scope, existing.previousPackageAssetPath);
    }

    const { packageBytes: _pkg, previous, ...rest } = plugin;

    const serialized: SerializedInstalledPlugin = {
      ...rest,
      ...(previous
        ? {
            previous: {
              manifest: previous.manifest,
              ...(previous.sourceCommit !== undefined ? { sourceCommit: previous.sourceCommit } : {}),
              manifestSha256: previous.manifestSha256,
              packageSha256: previous.packageSha256,
            },
          }
        : {}),
    };

    const metaStorageKind = await writeNimiJsonOrAsset(scope, metaPath, serialized, existing?.metaStorageKind);

    index.plugins[plugin.id] = {
      id: plugin.id,
      metaPath,
      metaStorageKind,
      packageAssetPath,
      ...(previousPackageAssetPath ? { previousPackageAssetPath } : {}),
    };

    await writeNimiPluginsIndex(scope, index);

    return plugin.id;
  });
}

async function removeNimiPlugin(scope: NimiStorageScope, id: string): Promise<void> {
  await serializeNimiScopeOperation(scope, NIMI_PLUGINS_QUEUE, async () => {
    const index = await readNimiPluginsIndex(scope);
    const existing = index.plugins[id];

    if (!existing) {
      return;
    }

    await Promise.all([
      removeNimiJsonOrAsset(scope, existing.metaPath, existing.metaStorageKind),
      removeNimiAsset(scope, existing.packageAssetPath),
      existing.previousPackageAssetPath ? removeNimiAsset(scope, existing.previousPackageAssetPath) : Promise.resolve(),
    ]);

    delete index.plugins[id];
    await writeNimiPluginsIndex(scope, index);
  });
}

async function readNimiPluginLogs(scope: NimiStorageScope): Promise<PluginLog[]> {
  const stored = await readNimiJsonOrAsset<PluginLog[]>(scope, NIMI_PLUGINS_LOGS_PATH);

  return Array.isArray(stored) ? stored : [];
}

async function appendNimiPluginLog(scope: NimiStorageScope, log: PluginLog): Promise<void> {
  await serializeNimiScopeOperation(scope, NIMI_PLUGINS_LOGS_QUEUE, async () => {
    const existing = await readNimiPluginLogs(scope);

    const next = [...existing.filter((entry) => entry.id !== log.id), log]
      .sort((left, right) => right.time.localeCompare(left.time))
      .slice(0, MAX_PLUGIN_LOGS);

    await writeNimiJsonOrAsset(scope, NIMI_PLUGINS_LOGS_PATH, next);
  });
}

let openRequest: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Plugin storage is not available in this browser.'));
  }

  if (!openRequest) {
    openRequest = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

      request.onupgradeneeded = () => {
        const database = request.result;

        if (!database.objectStoreNames.contains('installed')) {
          database.createObjectStore('installed', { keyPath: 'id' });
        }

        if (!database.objectStoreNames.contains('logs')) {
          const logs = database.createObjectStore('logs', { keyPath: 'id' });
          logs.createIndex('pluginId', 'pluginId');
          logs.createIndex('time', 'time');
        }
      };

      request.onsuccess = () => resolve(request.result);

      request.onerror = () => {
        openRequest = undefined;
        reject(request.error ?? new Error('Could not open plugin storage.'));
      };
      request.onblocked = () => reject(new Error('Plugin storage upgrade is blocked by another tab.'));
    });
  }

  return openRequest;
}

async function runRequest<T>(
  storeName: 'installed' | 'logs',
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const database = await openDatabase();

  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Plugin storage request failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Plugin storage transaction was aborted.'));
  });
}

export const pluginDatabase = {
  getAll: async (): Promise<InstalledPlugin[]> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      const index = await readNimiPluginsIndex(scope);

      const loaded = await Promise.all(Object.values(index.plugins).map((entry) => loadNimiPluginEntry(scope, entry)));

      return loaded.filter((plugin): plugin is InstalledPlugin => Boolean(plugin));
    }

    return runRequest<InstalledPlugin[]>('installed', 'readonly', (store) => store.getAll());
  },
  get: async (id: string): Promise<InstalledPlugin | undefined> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      const index = await readNimiPluginsIndex(scope);
      const entry = index.plugins[id];

      if (!entry) {
        return undefined;
      }

      return loadNimiPluginEntry(scope, entry);
    }

    return runRequest<InstalledPlugin | undefined>('installed', 'readonly', (store) => store.get(id));
  },
  put: async (plugin: InstalledPlugin): Promise<IDBValidKey> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();

      return putNimiPlugin(scope, plugin);
    }

    return runRequest<IDBValidKey>('installed', 'readwrite', (store) => store.put(plugin));
  },
  remove: async (id: string): Promise<undefined> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      await removeNimiPlugin(scope, id);

      return undefined;
    }

    return runRequest<undefined>('installed', 'readwrite', (store) => store.delete(id));
  },
  logs: async (pluginId: string): Promise<PluginLog[]> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      const logs = await readNimiPluginLogs(scope);

      return logs.filter((entry) => entry.pluginId === pluginId);
    }

    return runRequest<PluginLog[]>('logs', 'readonly', (store) => store.index('pluginId').getAll(pluginId));
  },
  putWithLog: async (plugin: InstalledPlugin, log: PluginLog): Promise<void> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      await putNimiPlugin(scope, plugin);
      await appendNimiPluginLog(scope, log);

      return;
    }

    await runMutation(({ installed, logs }) => {
      installed.put(plugin);
      addAndPruneLog(logs, log);
    });
  },
  removeWithLog: async (id: string, log: PluginLog): Promise<void> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      await removeNimiPlugin(scope, id);
      await appendNimiPluginLog(scope, log);

      return;
    }

    await runMutation(({ installed, logs }) => {
      installed.delete(id);
      addAndPruneLog(logs, log);
    });
  },
  addLog: async (log: PluginLog): Promise<void> => {
    if (isNimiMode()) {
      const scope = requirePluginNimiScope();
      await appendNimiPluginLog(scope, log);

      return;
    }

    const database = await openDatabase();

    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('logs', 'readwrite');
      addAndPruneLog(transaction.objectStore('logs'), log);

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not save plugin activity.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Plugin activity update was aborted.'));
    });
  },
};

function runMutation(action: (stores: { installed: IDBObjectStore; logs: IDBObjectStore }) => void) {
  return openDatabase().then(
    (database) =>
      new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(['installed', 'logs'], 'readwrite');
        action({ installed: transaction.objectStore('installed'), logs: transaction.objectStore('logs') });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Plugin update failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Plugin update was aborted.'));
      }),
  );
}

function addAndPruneLog(store: IDBObjectStore, log: PluginLog) {
  store.put(log);

  const prune = store.index('time').openCursor(null, 'prev');

  let seen = 0;

  prune.onsuccess = () => {
    const cursor = prune.result;

    if (!cursor) {
      return;
    }

    seen += 1;

    if (seen > MAX_PLUGIN_LOGS) {
      cursor.delete();
    }

    cursor.continue();
  };
}
