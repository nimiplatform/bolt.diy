import type { UIMessage } from 'ai';
import { migrateLegacyMessages } from './messageMigration';
import type { Snapshot } from './types';
import type { ChatHistoryItem } from './useChatHistory';
import {
  createNimiStorageDatabaseHandle,
  getActiveNimiIdentityViewKey,
  getActiveNimiStorageScope,
  isNimiMode,
  isNimiStorageDatabase,
  readNimiJsonOrAsset,
  removeNimiJsonOrAsset,
  requireNimiDatabaseScope,
  safeNimiStoragePath,
  serializeNimiScopeOperation,
  writeNimiJsonOrAsset,
  type NimiStorageScope,
} from '~/lib/nimi/storage-scope';
import { createScopedLogger } from '~/utils/logger';

export interface IChatMetadata {
  gitUrl: string;
  gitBranch?: string;
  netlifySiteId?: string;
}

interface NimiChatIndexEntry {
  id: string;
  urlId?: string;
  path: string;
  storageKind: 'json' | 'asset';
}

interface NimiChatsIndex {
  version: 1;
  chats: Record<string, NimiChatIndexEntry>;
}

interface NimiSnapshotIndexEntry {
  chatId: string;
  path: string;
  storageKind: 'json' | 'asset';
}

interface NimiSnapshotsIndex {
  version: 1;
  snapshots: Record<string, NimiSnapshotIndexEntry>;
}

const NIMI_CHATS_INDEX_PATH = 'bolt/chats/index.json';
const NIMI_SNAPSHOTS_INDEX_PATH = 'bolt/snapshots/index.json';
const NIMI_CHATS_QUEUE = 'bolt:chats';
const NIMI_SNAPSHOTS_QUEUE = 'bolt:snapshots';

const logger = createScopedLogger('ChatHistory');

function usesNimiPersistence(db: IDBDatabase | undefined): boolean {
  return isNimiMode() || isNimiStorageDatabase(db);
}

async function readNimiChatsIndex(scope: NimiStorageScope): Promise<NimiChatsIndex> {
  const stored = await readNimiJsonOrAsset<Partial<NimiChatsIndex>>(scope, NIMI_CHATS_INDEX_PATH);

  if (!stored || typeof stored !== 'object' || !stored.chats || typeof stored.chats !== 'object') {
    return { version: 1, chats: {} };
  }

  return {
    version: 1,
    chats: { ...stored.chats },
  };
}

async function writeNimiChatsIndex(scope: NimiStorageScope, index: NimiChatsIndex): Promise<void> {
  await writeNimiJsonOrAsset(scope, NIMI_CHATS_INDEX_PATH, index);
}

async function readNimiSnapshotsIndex(scope: NimiStorageScope): Promise<NimiSnapshotsIndex> {
  const stored = await readNimiJsonOrAsset<Partial<NimiSnapshotsIndex>>(scope, NIMI_SNAPSHOTS_INDEX_PATH);

  if (!stored || typeof stored !== 'object' || !stored.snapshots || typeof stored.snapshots !== 'object') {
    return { version: 1, snapshots: {} };
  }

  return {
    version: 1,
    snapshots: { ...stored.snapshots },
  };
}

async function writeNimiSnapshotsIndex(scope: NimiStorageScope, index: NimiSnapshotsIndex): Promise<void> {
  await writeNimiJsonOrAsset(scope, NIMI_SNAPSHOTS_INDEX_PATH, index);
}

async function deleteSnapshotFromNimiScope(scope: NimiStorageScope, chatId: string): Promise<void> {
  await serializeNimiScopeOperation(scope, NIMI_SNAPSHOTS_QUEUE, async () => {
    const index = await readNimiSnapshotsIndex(scope);
    const existing = index.snapshots[chatId];

    if (!existing) {
      return;
    }

    await removeNimiJsonOrAsset(scope, existing.path, existing.storageKind);
    delete index.snapshots[chatId];
    await writeNimiSnapshotsIndex(scope, index);
  });
}

// this is used at the top level and never rejects
export async function openDatabase(): Promise<IDBDatabase | undefined> {
  if (isNimiMode()) {
    const scope = getActiveNimiStorageScope();

    if (!scope) {
      return undefined;
    }

    return createNimiStorageDatabaseHandle(scope, getActiveNimiIdentityViewKey());
  }

  if (typeof indexedDB === 'undefined') {
    console.error('indexedDB is not available in this environment.');

    return undefined;
  }

  const dbName = 'boltHistory';

  try {
    return await openChatDatabase(dbName, 2).catch((error: DOMException) => {
      if (error?.name === 'VersionError') {
        // A newer compatible database already exists. Open it at its current version.
        return openChatDatabase(dbName);
      }

      throw error;
    });
  } catch (error) {
    logger.error(error);

    return undefined;
  }
}

function openChatDatabase(dbName: string, version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? indexedDB.open(dbName) : indexedDB.open(dbName, version);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion;

      if (oldVersion < 1) {
        if (!db.objectStoreNames.contains('chats')) {
          const store = db.createObjectStore('chats', { keyPath: 'id' });
          store.createIndex('id', 'id', { unique: true });
          store.createIndex('urlId', 'urlId', { unique: true });
        }
      }

      if (oldVersion < 2) {
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'chatId' });
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function hasChats(db: IDBDatabase): Promise<boolean> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);

    return Object.keys(index.chats).length > 0;
  }

  return new Promise((resolve, reject) => {
    const request = db.transaction('chats', 'readonly').objectStore('chats').openKeyCursor();
    request.onsuccess = () => resolve(request.result !== null);
    request.onerror = () => reject(request.error);
  });
}

export async function getAllRaw(db: IDBDatabase): Promise<ChatHistoryItem[]> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);
    const entries = Object.values(index.chats);

    const loaded = await Promise.all(
      entries.map((entry) => readNimiJsonOrAsset<ChatHistoryItem>(scope, entry.path, entry.storageKind)),
    );

    return loaded.filter((chat): chat is ChatHistoryItem => Boolean(chat));
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result as ChatHistoryItem[]);
    request.onerror = () => reject(request.error);
  });
}

export async function getAll(db: IDBDatabase): Promise<ChatHistoryItem[]> {
  if (usesNimiPersistence(db)) {
    const chats = await getAllRaw(db);

    return chats.map(migrateChatMessages);
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.getAll();

    /*
     * Chats persisted by v4 have no `parts`. convertToModelMessages reads
     * message.parts directly, so anything handed to useChat must be migrated
     * first. migrateLegacyMessages is idempotent, so re-reading a chat that was
     * already migrated on disk is a no-op.
     */
    request.onsuccess = () =>
      resolve((request.result as ChatHistoryItem[]).map(migrateChatMessages) as ChatHistoryItem[]);
    request.onerror = () => reject(request.error);
  });
}

/*
 * Returns a migrated copy of a stored chat. The stored record is only ever
 * rewritten by an explicit write path, and the read-modify-write helpers plus
 * the export path use the *Raw readers so a pre-v7 chat keeps its original
 * shape on disk.
 */
export function migrateChatMessages(chat: ChatHistoryItem): ChatHistoryItem {
  if (!chat || !Array.isArray(chat.messages)) {
    return chat;
  }

  return { ...chat, messages: migrateLegacyMessages(chat.messages) } as ChatHistoryItem;
}

export async function setMessages(
  db: IDBDatabase,
  id: string,
  messages: UIMessage[],
  urlId?: string,
  description?: string,
  timestamp?: string,
  metadata?: IChatMetadata,
): Promise<void> {
  if (timestamp && isNaN(Date.parse(timestamp))) {
    throw new Error('Invalid timestamp');
  }

  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);

    await serializeNimiScopeOperation(scope, NIMI_CHATS_QUEUE, async () => {
      const index = await readNimiChatsIndex(scope);
      const existing = index.chats[id];
      const path = existing?.path ?? (await safeNimiStoragePath('bolt/chats', 'chat-', id, 'json'));

      const record: ChatHistoryItem = {
        id,
        messages,
        urlId,
        description,
        timestamp: timestamp ?? new Date().toISOString(),
        metadata,
      };

      const storageKind = await writeNimiJsonOrAsset(scope, path, record, existing?.storageKind);

      index.chats[id] = {
        id,
        ...(urlId !== undefined ? { urlId } : {}),
        path,
        storageKind,
      };

      await writeNimiChatsIndex(scope, index);
    });

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('chats', 'readwrite');
    const store = transaction.objectStore('chats');

    const request = store.put({
      id,
      messages,
      urlId,
      description,
      timestamp: timestamp ?? new Date().toISOString(),
      metadata,
    });

    transaction.oncomplete = () => resolve();
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error || request.error);
    transaction.onabort = () => reject(transaction.error || new Error('Chat message save was aborted'));
  });
}

export async function getMessages(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return (await getMessagesById(db, id)) || (await getMessagesByUrlId(db, id));
}

export async function getMessagesByUrlId(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return migrateChatMessages(await getMessagesByUrlIdRaw(db, id));
}

/*
 * Un-migrated read. Required by the single-chat export path, which must stay
 * lossless, and by the read-modify-write helpers below, which would otherwise
 * rewrite a pre-v7 chat's messages into the v5 shape and drop `content`,
 * `annotations` and any unknown fields from the original record.
 */
export async function getMessagesByUrlIdRaw(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);
    const entry = Object.values(index.chats).find((item) => item.urlId === id);

    if (!entry) {
      return undefined as unknown as ChatHistoryItem;
    }

    return ((await readNimiJsonOrAsset<ChatHistoryItem>(scope, entry.path, entry.storageKind)) ??
      undefined) as ChatHistoryItem;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const index = store.index('urlId');
    const request = index.get(id);

    request.onsuccess = () => resolve(request.result as ChatHistoryItem);
    request.onerror = () => reject(request.error);
  });
}

export async function getMessagesById(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  return migrateChatMessages(await getMessagesByIdRaw(db, id));
}

export async function getMessagesByIdRaw(db: IDBDatabase, id: string): Promise<ChatHistoryItem> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);
    const entry = index.chats[id];

    if (!entry) {
      return undefined as unknown as ChatHistoryItem;
    }

    return ((await readNimiJsonOrAsset<ChatHistoryItem>(scope, entry.path, entry.storageKind)) ??
      undefined) as ChatHistoryItem;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result as ChatHistoryItem);
    request.onerror = () => reject(request.error);
  });
}

export async function deleteById(db: IDBDatabase, id: string): Promise<void> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);

    await serializeNimiScopeOperation(scope, NIMI_CHATS_QUEUE, async () => {
      const index = await readNimiChatsIndex(scope);
      const existing = index.chats[id];

      if (existing) {
        await removeNimiJsonOrAsset(scope, existing.path, existing.storageKind);
        delete index.chats[id];
        await writeNimiChatsIndex(scope, index);
      }
    });

    await deleteSnapshotFromNimiScope(scope, id);

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['chats', 'snapshots'], 'readwrite');
    const chatStore = transaction.objectStore('chats');
    const snapshotStore = transaction.objectStore('snapshots');

    const deleteChatRequest = chatStore.delete(id);
    const deleteSnapshotRequest = snapshotStore.delete(id);

    let chatDeleted = false;
    let snapshotDeleted = false;

    const checkCompletion = () => {
      if (chatDeleted && snapshotDeleted) {
        resolve(undefined);
      }
    };

    deleteChatRequest.onsuccess = () => {
      chatDeleted = true;
      checkCompletion();
    };
    deleteChatRequest.onerror = () => reject(deleteChatRequest.error);

    deleteSnapshotRequest.onsuccess = () => {
      snapshotDeleted = true;
      checkCompletion();
    };

    deleteSnapshotRequest.onerror = (event) => {
      if ((event.target as IDBRequest).error?.name === 'NotFoundError') {
        snapshotDeleted = true;
        checkCompletion();
      } else {
        reject(deleteSnapshotRequest.error);
      }
    };

    transaction.oncomplete = () => {
      // This might resolve before checkCompletion if one operation finishes much faster
    };
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function deleteAllNimiChatsAndSnapshots(db: IDBDatabase): Promise<void> {
  const scope = requireNimiDatabaseScope(db);

  await serializeNimiScopeOperation(scope, NIMI_CHATS_QUEUE, async () => {
    const index = await readNimiChatsIndex(scope);
    const entries = Object.values(index.chats);

    await Promise.all(entries.map((entry) => removeNimiJsonOrAsset(scope, entry.path, entry.storageKind)));
    await writeNimiChatsIndex(scope, { version: 1, chats: {} });
  });

  await serializeNimiScopeOperation(scope, NIMI_SNAPSHOTS_QUEUE, async () => {
    const index = await readNimiSnapshotsIndex(scope);
    const entries = Object.values(index.snapshots);

    await Promise.all(entries.map((entry) => removeNimiJsonOrAsset(scope, entry.path, entry.storageKind)));
    await writeNimiSnapshotsIndex(scope, { version: 1, snapshots: {} });
  });
}

export async function getNextId(db: IDBDatabase): Promise<string> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);

    let highestId = 0;

    for (const id of Object.keys(index.chats)) {
      highestId = Math.max(highestId, Number(id) || 0);
    }

    return String(highestId + 1);
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.openKeyCursor();

    let highestId = 0;

    request.onsuccess = () => {
      const cursor = request.result;

      if (cursor) {
        highestId = Math.max(highestId, Number(cursor.key) || 0);
        cursor.continue();
      } else {
        resolve(String(highestId + 1));
      }
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Allocate the next numeric chat ID and persist the chat in one readwrite
 * transaction. IndexedDB serializes overlapping readwrite transactions, so a
 * concurrent creator observes the ID written by the previous transaction.
 */
export async function createChatWithNextId(
  db: IDBDatabase,
  messages: UIMessage[],
  urlId?: string,
  description?: string,
  metadata?: IChatMetadata,
  ensureUrlId = false,
): Promise<{ id: string; urlId?: string }> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);

    return serializeNimiScopeOperation(scope, NIMI_CHATS_QUEUE, async () => {
      const index = await readNimiChatsIndex(scope);

      let highestId = 0;

      const usedUrlIds = new Set<string>();

      for (const entry of Object.values(index.chats)) {
        highestId = Math.max(highestId, Number(entry.id) || 0);

        if (typeof entry.urlId === 'string') {
          usedUrlIds.add(entry.urlId);
        }
      }

      const id = String(highestId + 1);
      const baseUrlId = urlId || id;

      let finalUrlId = urlId;

      if (ensureUrlId) {
        finalUrlId = baseUrlId;

        let suffix = 2;

        while (usedUrlIds.has(finalUrlId)) {
          finalUrlId = `${baseUrlId}-${suffix++}`;
        }
      }

      const path = await safeNimiStoragePath('bolt/chats', 'chat-', id, 'json');

      const record: ChatHistoryItem = {
        id,
        messages,
        urlId: finalUrlId,
        description,
        timestamp: new Date().toISOString(),
        metadata,
      };

      const storageKind = await writeNimiJsonOrAsset(scope, path, record);

      index.chats[id] = {
        id,
        ...(finalUrlId !== undefined ? { urlId: finalUrlId } : {}),
        path,
        storageKind,
      };

      await writeNimiChatsIndex(scope, index);

      return { id, urlId: finalUrlId };
    });
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readwrite');
    const store = transaction.objectStore('chats');

    let created: { id: string; urlId?: string } | undefined;
    let highestId = 0;

    const usedUrlIds = new Set<string>();

    let scansRemaining = ensureUrlId ? 2 : 1;

    const finishScan = () => {
      scansRemaining--;

      if (scansRemaining > 0) {
        return;
      }

      const id = String(highestId + 1);
      const baseUrlId = urlId || id;

      let finalUrlId = urlId;

      if (ensureUrlId) {
        finalUrlId = baseUrlId;

        let suffix = 2;

        while (usedUrlIds.has(finalUrlId)) {
          finalUrlId = `${baseUrlId}-${suffix++}`;
        }
      }

      store.add({
        id,
        messages,
        urlId: finalUrlId,
        description,
        timestamp: new Date().toISOString(),
        metadata,
      });
      created = { id, urlId: finalUrlId };
    };

    const idCursorRequest = store.openKeyCursor();

    idCursorRequest.onsuccess = () => {
      const cursor = idCursorRequest.result;

      if (cursor) {
        highestId = Math.max(highestId, Number(cursor.key) || 0);
        cursor.continue();
      } else {
        finishScan();
      }
    };
    idCursorRequest.onerror = () => reject(idCursorRequest.error);

    if (ensureUrlId) {
      const urlIdIndex = store.index('urlId');
      const urlIdCursorRequest = urlIdIndex.openKeyCursor();

      urlIdCursorRequest.onsuccess = () => {
        const cursor = urlIdCursorRequest.result;

        if (cursor) {
          if (typeof cursor.key === 'string') {
            usedUrlIds.add(cursor.key);
          }

          cursor.continue();
        } else {
          finishScan();
        }
      };
      urlIdCursorRequest.onerror = () => reject(urlIdCursorRequest.error);
    }

    transaction.oncomplete = () => {
      if (created) {
        resolve(created);
      } else {
        reject(new Error('Chat creation transaction completed without creating a chat'));
      }
    };
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Chat creation was aborted'));
  });
}

export async function getUrlId(db: IDBDatabase, id: string): Promise<string> {
  const idList = await getUrlIds(db);

  if (!idList.includes(id)) {
    return id;
  } else {
    let i = 2;

    while (idList.includes(`${id}-${i}`)) {
      i++;
    }

    return `${id}-${i}`;
  }
}

async function getUrlIds(db: IDBDatabase): Promise<string[]> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiChatsIndex(scope);

    return Object.values(index.chats)
      .map((entry) => entry.urlId)
      .filter((value): value is string => typeof value === 'string');
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const store = transaction.objectStore('chats');
    const idList: string[] = [];

    const request = store.openCursor();

    request.onsuccess = (event: Event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;

      if (cursor) {
        idList.push(cursor.value.urlId);
        cursor.continue();
      } else {
        resolve(idList);
      }
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

export async function forkChat(db: IDBDatabase, chatId: string, messageId: string): Promise<string> {
  const chat = await getMessagesByIdRaw(db, chatId);

  if (!chat) {
    throw new Error('Chat not found');
  }

  // Find the index of the message to fork at
  const messageIndex = chat.messages.findIndex((msg) => msg.id === messageId);

  if (messageIndex === -1) {
    throw new Error('Message not found');
  }

  // Get messages up to and including the selected message
  const messages = chat.messages.slice(0, messageIndex + 1);

  return createChatFromMessages(db, chat.description ? `${chat.description} (fork)` : 'Forked chat', messages);
}

export async function duplicateChat(db: IDBDatabase, id: string): Promise<string> {
  const chat = await getMessagesByIdRaw(db, id);

  if (!chat) {
    throw new Error('Chat not found');
  }

  return createChatFromMessages(db, `${chat.description || 'Chat'} (copy)`, chat.messages);
}

export async function createChatFromMessages(
  db: IDBDatabase,
  description: string,
  messages: UIMessage[],
  metadata?: IChatMetadata,
): Promise<string> {
  const created = await createChatWithNextId(db, messages, undefined, description, metadata, true);

  return created.urlId!;
}

export async function updateChatDescription(db: IDBDatabase, id: string, description: string): Promise<void> {
  const chat = await getMessagesByIdRaw(db, id);

  if (!chat) {
    throw new Error('Chat not found');
  }

  if (!description.trim()) {
    throw new Error('Description cannot be empty');
  }

  await setMessages(db, id, chat.messages, chat.urlId, description, chat.timestamp, chat.metadata);
}

export async function updateChatMetadata(
  db: IDBDatabase,
  id: string,
  metadata: IChatMetadata | undefined,
): Promise<void> {
  const chat = await getMessagesByIdRaw(db, id);

  if (!chat) {
    throw new Error('Chat not found');
  }

  await setMessages(db, id, chat.messages, chat.urlId, chat.description, chat.timestamp, metadata);
}

export async function getSnapshot(db: IDBDatabase, chatId: string): Promise<Snapshot | undefined> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    const index = await readNimiSnapshotsIndex(scope);
    const entry = index.snapshots[chatId];

    if (!entry) {
      return undefined;
    }

    return (await readNimiJsonOrAsset<Snapshot>(scope, entry.path, entry.storageKind)) ?? undefined;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readonly');
    const store = transaction.objectStore('snapshots');
    const request = store.get(chatId);

    request.onsuccess = () => resolve(request.result?.snapshot as Snapshot | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function setSnapshot(db: IDBDatabase, chatId: string, snapshot: Snapshot): Promise<void> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);

    await serializeNimiScopeOperation(scope, NIMI_SNAPSHOTS_QUEUE, async () => {
      const index = await readNimiSnapshotsIndex(scope);
      const existing = index.snapshots[chatId];
      const path = existing?.path ?? (await safeNimiStoragePath('bolt/snapshots', 'snap-', chatId, 'json'));
      const storageKind = await writeNimiJsonOrAsset(scope, path, snapshot, existing?.storageKind);

      index.snapshots[chatId] = {
        chatId,
        path,
        storageKind,
      };

      await writeNimiSnapshotsIndex(scope, index);
    });

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const request = store.put({ chatId, snapshot });

    transaction.oncomplete = () => resolve();
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error || request.error);
    transaction.onabort = () => reject(transaction.error || new Error('Chat snapshot save was aborted'));
  });
}

export async function deleteSnapshot(db: IDBDatabase, chatId: string): Promise<void> {
  if (usesNimiPersistence(db)) {
    const scope = requireNimiDatabaseScope(db);
    await deleteSnapshotFromNimiScope(scope, chatId);

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    const store = transaction.objectStore('snapshots');
    const request = store.delete(chatId);

    request.onsuccess = () => resolve();

    request.onerror = (event) => {
      if ((event.target as IDBRequest).error?.name === 'NotFoundError') {
        resolve();
      } else {
        reject(request.error);
      }
    };
  });
}
