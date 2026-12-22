import { useState, useEffect } from 'react';
import { isNimiMode, subscribeNimiStorageScope } from '~/lib/nimi/storage-scope';
import { openDatabase } from '~/lib/persistence/db';

/**
 * Hook to initialize and provide access to the durable database handle.
 * In Nimi mode, resolves the Runtime-mediated storage handle (never browser IndexedDB)
 * and fails closed to null when no active Nimi scope is bound.
 */
export function useIndexedDB() {
  const [db, setDb] = useState<IDBDatabase | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let active = true;
    let openedDatabase: IDBDatabase | null = null;

    const initDB = async () => {
      try {
        setIsLoading(true);

        if (isNimiMode()) {
          const nimiDb = await openDatabase();

          if (!active) {
            return;
          }

          setDb(nimiDb ?? null);
          setIsLoading(false);

          return;
        }

        const request = indexedDB.open('boltDB', 1);

        request.onupgradeneeded = (event) => {
          const database = (event.target as IDBOpenDBRequest).result;

          // Create object stores if they don't exist
          if (!database.objectStoreNames.contains('chats')) {
            const chatStore = database.createObjectStore('chats', { keyPath: 'id' });
            chatStore.createIndex('updatedAt', 'updatedAt', { unique: false });
          }

          if (!database.objectStoreNames.contains('settings')) {
            database.createObjectStore('settings', { keyPath: 'key' });
          }
        };

        request.onsuccess = (event) => {
          const database = (event.target as IDBOpenDBRequest).result;

          if (!active) {
            database.close();

            return;
          }

          openedDatabase = database;
          setDb(database);
          setIsLoading(false);
        };

        request.onerror = (event) => {
          if (!active) {
            return;
          }

          setError(new Error(`Database error: ${(event.target as IDBOpenDBRequest).error?.message}`));
          setIsLoading(false);
        };
      } catch (err) {
        if (!active) {
          return;
        }

        setError(err instanceof Error ? err : new Error('Unknown error initializing database'));
        setIsLoading(false);
      }
    };

    void initDB();

    const unsubscribe = isNimiMode()
      ? subscribeNimiStorageScope(() => {
          void initDB();
        })
      : undefined;

    return () => {
      active = false;
      unsubscribe?.();

      if (openedDatabase) {
        openedDatabase.close();
      }
    };
  }, []);

  return { db, isLoading, error };
}
