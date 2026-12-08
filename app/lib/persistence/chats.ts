/**
 * Functions for managing chat data in IndexedDB or Nimi-mediated storage
 */

import type { UIMessage } from 'ai';
import {
  deleteAllNimiChatsAndSnapshots,
  deleteById,
  getAllRaw,
  getMessagesByIdRaw,
  setMessages,
  type IChatMetadata,
} from './db';
import { isNimiMode, isNimiStorageDatabase } from '~/lib/nimi/storage-scope';

export interface Chat {
  id: string;
  description?: string;
  messages: UIMessage[];
  timestamp: string;
  urlId?: string;
  metadata?: IChatMetadata;
}

function usesNimiPersistence(db: IDBDatabase | undefined): boolean {
  return isNimiMode() || isNimiStorageDatabase(db);
}

/**
 * Get all chats from the database
 * @param db The database instance
 * @returns A promise that resolves to an array of chats
 */
export async function getAllChats(db: IDBDatabase): Promise<Chat[]> {
  if (usesNimiPersistence(db)) {
    return getAllRaw(db);
  }

  console.log(`getAllChats: Using database '${db.name}', version ${db.version}`);

  return new Promise((resolve, reject) => {
    try {
      const transaction = db.transaction(['chats'], 'readonly');
      const store = transaction.objectStore('chats');
      const request = store.getAll();

      request.onsuccess = () => {
        const result = request.result || [];
        console.log(`getAllChats: Found ${result.length} chats in database '${db.name}'`);
        resolve(result);
      };

      request.onerror = () => {
        console.error(`getAllChats: Error querying database '${db.name}':`, request.error);
        reject(request.error);
      };
    } catch (err) {
      console.error(`getAllChats: Error creating transaction on database '${db.name}':`, err);
      reject(err);
    }
  });
}

/**
 * Get a chat by ID
 * @param db The database instance
 * @param id The ID of the chat to get
 * @returns A promise that resolves to the chat or null if not found
 */
export async function getChatById(db: IDBDatabase, id: string): Promise<Chat | null> {
  if (usesNimiPersistence(db)) {
    const chat = await getMessagesByIdRaw(db, id);

    return chat ?? null;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['chats'], 'readonly');
    const store = transaction.objectStore('chats');
    const request = store.get(id);

    request.onsuccess = () => {
      resolve(request.result || null);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * Save a chat to the database
 * @param db The database instance
 * @param chat The chat to save
 * @returns A promise that resolves when the chat is saved
 */
export async function saveChat(db: IDBDatabase, chat: Chat): Promise<void> {
  if (usesNimiPersistence(db)) {
    await setMessages(
      db,
      chat.id,
      chat.messages,
      chat.urlId ?? undefined,
      chat.description,
      chat.timestamp,
      chat.metadata ?? undefined,
    );

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['chats'], 'readwrite');
    const store = transaction.objectStore('chats');
    const request = store.put(chat);

    request.onsuccess = () => {
      resolve();
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * Delete a chat by ID
 * @param db The database instance
 * @param id The ID of the chat to delete
 * @returns A promise that resolves when the chat is deleted
 */
export async function deleteChat(db: IDBDatabase, id: string): Promise<void> {
  if (usesNimiPersistence(db)) {
    await deleteById(db, id);

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['chats'], 'readwrite');
    const store = transaction.objectStore('chats');
    const request = store.delete(id);

    request.onsuccess = () => {
      resolve();
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * Delete all chats
 * @param db The database instance
 * @returns A promise that resolves when all chats are deleted
 */
export async function deleteAllChats(db: IDBDatabase): Promise<void> {
  if (usesNimiPersistence(db)) {
    await deleteAllNimiChatsAndSnapshots(db);

    return;
  }

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['chats'], 'readwrite');
    const store = transaction.objectStore('chats');
    const request = store.clear();

    request.onsuccess = () => {
      resolve();
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}
