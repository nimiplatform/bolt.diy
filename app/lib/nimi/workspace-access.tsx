import {
  getNimiShell,
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
  type NimiShellEvents,
  type NimiShellLocale,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { bindNimiStorageScope, canAdmitNimiIdentity, clearNimiStorageScope } from '~/lib/nimi/storage-scope';
import { invalidateChatCache } from '~/lib/persistence/chatCache';
import { bindWorkspaceProfile } from '~/lib/stores/profile';
import { useToolAccessStore } from '~/lib/stores/toolAccess';

type ModelState = 'checking' | 'unconfigured' | 'unavailable' | 'ready';
type Access = { connected: boolean; state: ModelState; openCenter: () => void; zh: boolean };

const MAIN_SLOT_ID = 'main';
const READY_POSTURES = new Set(['local-configured', 'cloud-configured', 'external-configured']);

const BoltAccess = createContext<Access | null>(null);
export const useBoltAccess = () => useContext(BoltAccess);

function detectDefaultLocale(): NimiShellLocale {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function readActiveScope(shell: NimiShellElement | null): NimiAppScope | null {
  const scope = shell?.scope ?? (shell?.snapshot.runtime.status === 'connected' ? shell.snapshot.runtime.scope : null);

  if (!scope || scope.signal.aborted) {
    return null;
  }

  return scope;
}

function resolveModelState(slot: NimiShellSlotState | null, checked: boolean): ModelState {
  if (slot && READY_POSTURES.has(slot.posture)) {
    return 'ready';
  }

  if (!checked) {
    return 'checking';
  }

  if (!slot || slot.posture === 'not-configured') {
    return 'unconfigured';
  }

  return 'unavailable';
}

export async function getActiveNimiScope(): Promise<NimiAppScope> {
  const existing = getNimiShell();
  const shell = existing?.ready ? existing : await waitForNimiShell();
  const scope = shell.scope;

  if (!scope) {
    throw new Error(shell.snapshot.issue?.message ?? 'Connect bolt.diy to your Nimi Runtime before sending a message.');
  }

  scope.signal.throwIfAborted();

  return scope;
}

export function BoltRuntimeBoundary({
  children,
  onAccountSwitchReload,
}: {
  children: ReactNode;
  onAccountSwitchReload?: () => void;
}) {
  const shellRef = useRef<NimiShellElement | null>(null);
  const reloadRef = useRef(onAccountSwitchReload);
  reloadRef.current = onAccountSwitchReload;

  const [shell, setShell] = useState<NimiShellElement | null>(() => {
    const existing = getNimiShell();
    return existing?.ready ? existing : null;
  });

  const [scope, setScope] = useState<NimiAppScope | null>(() => readActiveScope(shell));
  const [locale, setLocale] = useState<NimiShellLocale>(() => shell?.locale ?? detectDefaultLocale());
  const [workspaceReady, setWorkspaceReady] = useState(false);

  const [slotState, setSlotState] = useState<NimiShellSlotState | null>(
    () => shell?.getSlotState(MAIN_SLOT_ID) ?? null,
  );

  const [checkedScope, setCheckedScope] = useState<NimiAppScope | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    let attachedShell: NimiShellElement | null = null;

    const triggerAccountSwitchReload = () => {
      clearNimiStorageScope(true);
      bindWorkspaceProfile(null);
      invalidateChatCache();
      setWorkspaceReady(false);

      if (reloadRef.current) {
        reloadRef.current();
      } else if (typeof window !== 'undefined') {
        window.location.reload();
      }
    };

    const syncFromShell = (current: NimiShellElement) => {
      shellRef.current = current;
      setShell(current);
      setLocale(current.locale);
      document.documentElement.lang = current.locale;

      const activeScope = readActiveScope(current);
      setScope(activeScope);
      setSlotState(current.getSlotState(MAIN_SLOT_ID));

      const identity = current.snapshot.identity;

      if (identity.status === 'signed-in') {
        if (!canAdmitNimiIdentity(identity.viewKey)) {
          triggerAccountSwitchReload();

          return;
        }

        if (!activeScope) {
          clearNimiStorageScope(false);

          return;
        }

        const admitted = bindNimiStorageScope(activeScope, identity.viewKey);

        if (!admitted) {
          triggerAccountSwitchReload();

          return;
        }

        bindWorkspaceProfile(identity.viewKey);
        setWorkspaceReady(true);
      } else {
        const shouldRetire = identity.status === 'signed-out' || identity.status === 'unavailable';
        clearNimiStorageScope(shouldRetire);

        if (shouldRetire) {
          bindWorkspaceProfile(null);
          invalidateChatCache();
        }

        setWorkspaceReady(false);
      }
    };

    const onReady = (event: NimiShellEvents['nimi:ready']) => {
      syncFromShell(event.detail.shell);
    };
    const onScopeChange = () => {
      if (attachedShell) {
        syncFromShell(attachedShell);
      }
    };
    const onStateChange = () => {
      if (attachedShell) {
        syncFromShell(attachedShell);
      }
    };
    const onDisconnected = () => {
      if (attachedShell) {
        syncFromShell(attachedShell);
      }
    };
    const onRevoked = () => {
      clearNimiStorageScope(true);
      bindWorkspaceProfile(null);
      invalidateChatCache();
      setWorkspaceReady(false);
    };
    const onSlotChange = (event: NimiShellEvents['nimi:slot-change']) => {
      if (event.detail.slotId === MAIN_SLOT_ID) {
        setSlotState(event.detail.slot);
        setCheckedScope(readActiveScope(attachedShell));
      }
    };

    const attach = (current: NimiShellElement) => {
      if (controller.signal.aborted || attachedShell === current) {
        return;
      }

      attachedShell = current;
      syncFromShell(current);
      current.addEventListener('nimi:ready', onReady);
      current.addEventListener('nimi:scope-change', onScopeChange);
      current.addEventListener('nimi:state-change', onStateChange);
      current.addEventListener('nimi:disconnected', onDisconnected);
      current.addEventListener('nimi:revoked', onRevoked);
      current.addEventListener('nimi:slot-change', onSlotChange);
    };

    const existing = getNimiShell();

    if (existing?.ready) {
      attach(existing);
    } else {
      void waitForNimiShell({ signal: controller.signal })
        .then((readyShell) => {
          attach(readyShell);
        })
        .catch(() => undefined);
    }

    return () => {
      controller.abort();

      if (attachedShell) {
        attachedShell.removeEventListener('nimi:ready', onReady);
        attachedShell.removeEventListener('nimi:scope-change', onScopeChange);
        attachedShell.removeEventListener('nimi:state-change', onStateChange);
        attachedShell.removeEventListener('nimi:disconnected', onDisconnected);
        attachedShell.removeEventListener('nimi:revoked', onRevoked);
        attachedShell.removeEventListener('nimi:slot-change', onSlotChange);
      }
    };
  }, []);

  useEffect(() => {
    useToolAccessStore.getState().setMode('ask-for-all');
  }, [scope]);

  useEffect(() => {
    if (!shell || !scope) {
      setCheckedScope(null);
      return undefined;
    }

    let active = true;

    const readSelection = () => {
      if (active && !scope.signal.aborted) {
        setSlotState(shell.getSlotState(MAIN_SLOT_ID));
        setCheckedScope(scope);
      }
    };

    void shell.refreshSlots().then(readSelection, readSelection);

    return () => {
      active = false;
    };
  }, [shell, scope]);

  const openCenter = useCallback(() => {
    const current = shellRef.current ?? getNimiShell();
    current?.openCenter(
      readActiveScope(current) ? { section: 'models', slotId: MAIN_SLOT_ID } : { section: 'account' },
    );
  }, []);

  const connected = Boolean(scope && !scope.signal.aborted);
  const state = connected ? resolveModelState(slotState, checkedScope === scope) : 'checking';

  return (
    <BoltAccess.Provider value={{ connected, state, openCenter, zh: locale === 'zh' }}>
      {workspaceReady ? children : null}
    </BoltAccess.Provider>
  );
}
