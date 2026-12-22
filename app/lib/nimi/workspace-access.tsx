import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiRequireRuntimeBlockedResult,
  type NimiScopeChangeReason,
  type NimiShellAccessMode,
  type NimiShellElement,
  type NimiShellEvents,
  type NimiShellLocale,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell';
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  bindNimiStorageScope,
  clearNimiStorageScope,
  isDifferentAdmittedNimiIdentity,
  setNimiSessionPosture,
} from '~/lib/nimi/storage-scope';
import { invalidateChatCache } from '~/lib/persistence/chatCache';
import { usePluginStore } from '~/lib/stores/plugins';
import { bindWorkspaceProfile } from '~/lib/stores/profile';
import { useToolAccessStore } from '~/lib/stores/toolAccess';

type ModelState = 'checking' | 'unconfigured' | 'unavailable' | 'ready';
type Access = {
  connected: boolean;
  state: ModelState;
  openCenter: () => void;
  requireAiAccess?: (feature?: string) => Promise<boolean>;
  zh: boolean;
};

const MAIN_SLOT_ID = 'main';
const COLD_RESTORE_CONNECT_GRACE_MS = 250;

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

const BoltAccess = createContext<Access | null>(null);
export const useBoltAccess = () => useContext(BoltAccess);

const privateSessionResetHandlers = new Set<() => void>();

export function registerPrivateSessionResetHandler(handler: () => void): () => void {
  privateSessionResetHandlers.add(handler);

  return () => {
    privateSessionResetHandlers.delete(handler);
  };
}

function notifyPrivateSessionReset(): void {
  for (const handler of privateSessionResetHandlers) {
    try {
      handler();
    } catch {
      // Ignore cleanup errors during sign-out or revocation reset.
    }
  }
}

export class NimiConnectionRequiredError extends Error {
  readonly result: NimiRequireRuntimeBlockedResult;

  constructor(result: NimiRequireRuntimeBlockedResult, message?: string) {
    super(message ?? 'Connect bolt.diy to your Nimi Runtime before sending a message.');
    this.name = 'NimiConnectionRequiredError';
    this.result = result;
  }
}

export function isNimiConnectionRequiredError(error: unknown): error is NimiConnectionRequiredError {
  return error instanceof NimiConnectionRequiredError;
}

function detectDefaultLocale(): NimiShellLocale {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function readBootstrapAccessMode(shell: NimiShellElement | null): NimiShellAccessMode {
  const fromShell = shell?.bootstrap?.accessMode;

  if (fromShell === 'guest-preview' || fromShell === 'auth-required') {
    return fromShell;
  }

  if (shell) {
    return 'auth-required';
  }

  const globalBootstrap = (globalThis as { __NIMI_APP_SHELL_BOOTSTRAP__?: { accessMode?: unknown } })
    .__NIMI_APP_SHELL_BOOTSTRAP__;

  return globalBootstrap?.accessMode === 'guest-preview' ? 'guest-preview' : 'auth-required';
}

function readActiveScope(shell: NimiShellElement | null): NimiAppScope | null {
  const scope = shell?.scope ?? (shell?.snapshot.runtime.status === 'connected' ? shell.snapshot.runtime.scope : null);

  if (!scope || scope.signal.aborted) {
    return null;
  }

  return scope;
}

function isSnapshotRevoked(shell: NimiShellElement): boolean {
  const { pendingRevocation, issue } = shell.snapshot;

  return Boolean(pendingRevocation || (issue?.reasonCode && REVOCATION_REASON_CODES.has(issue.reasonCode)));
}

function resolveModelState(slot: NimiShellSlotState | null, checked: boolean): ModelState {
  if (isNimiSlotReady(slot)) {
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

export async function getActiveNimiScope(options?: { feature?: string; silent?: boolean }): Promise<NimiAppScope> {
  const result = await requireNimiRuntime({
    feature: options?.feature,
    action: 'ai',
    slotId: MAIN_SLOT_ID,
    silent: options?.silent,
  });

  if (isNimiConnectionRequiredResult(result)) {
    const shell = getNimiShell();
    throw new NimiConnectionRequiredError(
      result,
      shell?.snapshot.issue?.message ?? 'Connect bolt.diy to your Nimi Runtime before sending a message.',
    );
  }

  result.scope.signal.throwIfAborted();

  return result.scope;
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

  const hadAuthenticatedSessionRef = useRef(false);
  const retainedDisconnectRef = useRef(false);
  const revokedLockedRef = useRef(false);

  const [shell, setShell] = useState<NimiShellElement | null>(() => {
    const existing = getNimiShell();
    return existing?.ready ? existing : null;
  });

  const [accessMode, setAccessMode] = useState<NimiShellAccessMode>(() => readBootstrapAccessMode(shell));
  const [scope, setScope] = useState<NimiAppScope | null>(() => readActiveScope(shell));
  const [locale, setLocale] = useState<NimiShellLocale>(() => shell?.locale ?? detectDefaultLocale());
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [sessionEpoch, setSessionEpoch] = useState(0);

  const [slotState, setSlotState] = useState<NimiShellSlotState | null>(
    () => shell?.getSlotState(MAIN_SLOT_ID) ?? null,
  );

  const [checkedScope, setCheckedScope] = useState<NimiAppScope | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    let attachedShell: NimiShellElement | null = null;
    let coldRestoreGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let coldRestoreGraceExpired = false;

    const clearColdRestoreGraceTimer = () => {
      if (coldRestoreGraceTimer !== null) {
        clearTimeout(coldRestoreGraceTimer);
        coldRestoreGraceTimer = null;
      }
    };

    const clearPrivateSessionState = (retire: boolean, nextPosture: 'guest' | 'checking' = 'guest') => {
      clearColdRestoreGraceTimer();
      coldRestoreGraceExpired = false;

      const hadSession = hadAuthenticatedSessionRef.current;
      hadAuthenticatedSessionRef.current = false;
      retainedDisconnectRef.current = false;
      setNimiSessionPosture(nextPosture);
      clearNimiStorageScope(retire);
      bindWorkspaceProfile(null);
      invalidateChatCache();
      usePluginStore.getState().reset();
      useToolAccessStore.getState().setMode('ask-for-all');
      setWorkspaceReady(false);

      if (hadSession) {
        notifyPrivateSessionReset();
        setSessionEpoch((epoch) => epoch + 1);
      }
    };

    const triggerAccountSwitchReload = () => {
      revokedLockedRef.current = false;
      clearPrivateSessionState(true, 'guest');

      if (reloadRef.current) {
        reloadRef.current();
      } else if (typeof window !== 'undefined') {
        window.location.reload();
      }
    };

    const syncFromShell = (
      current: NimiShellElement,
      options?: { reason?: NimiScopeChangeReason; retained?: boolean },
    ) => {
      shellRef.current = current;
      setShell(current);
      setAccessMode(readBootstrapAccessMode(current));
      setLocale(current.locale);
      document.documentElement.lang = current.locale;

      const activeScope = readActiveScope(current);
      const identity = current.snapshot.identity;
      const runtime = current.snapshot.runtime;
      const runtimeStatus = runtime.status;

      const runtimeReason =
        runtime.status === 'disconnected' || runtime.status === 'unavailable' ? runtime.reason : undefined;

      const snapshotRevoked = isSnapshotRevoked(current);

      setScope(activeScope);
      setSlotState(current.getSlotState(MAIN_SLOT_ID));

      if (options?.reason === 'revoked') {
        revokedLockedRef.current = true;
        setScope(null);
        setSlotState(null);
        clearPrivateSessionState(true, 'guest');

        return;
      }

      if (identity.status === 'signed-in') {
        if (isDifferentAdmittedNimiIdentity(identity.viewKey)) {
          triggerAccountSwitchReload();

          return;
        }

        if (snapshotRevoked || (revokedLockedRef.current && !activeScope)) {
          revokedLockedRef.current = true;
          setScope(null);
          setSlotState(null);
          clearPrivateSessionState(true, 'guest');

          return;
        }

        if (!activeScope) {
          if (
            options?.retained === false &&
            (options?.reason === 'signed-out' || options?.reason === 'session-changed')
          ) {
            clearPrivateSessionState(true, 'guest');

            return;
          }

          if (
            options?.retained === false ||
            options?.reason === 'manual-disconnect' ||
            runtimeReason === 'manual-disconnect' ||
            runtimeReason === 'signed-out'
          ) {
            clearColdRestoreGraceTimer();
            coldRestoreGraceExpired = true;
            retainedDisconnectRef.current = false;
            setNimiSessionPosture('guest');
            clearNimiStorageScope(false);

            return;
          }

          const isRetainedDisconnect =
            options?.reason === 'transient-disconnect' ||
            options?.retained === true ||
            (hadAuthenticatedSessionRef.current &&
              (retainedDisconnectRef.current || current.snapshot.webView !== null));

          if (isRetainedDisconnect) {
            clearColdRestoreGraceTimer();
            retainedDisconnectRef.current = true;
            setNimiSessionPosture('retained-disconnect');
            clearNimiStorageScope(false);

            return;
          }

          if (runtimeStatus === 'connecting' || runtimeStatus === 'recovering') {
            clearColdRestoreGraceTimer();
            coldRestoreGraceExpired = true;
            setNimiSessionPosture('checking');
            clearNimiStorageScope(false);

            return;
          }

          const isColdRestorePreConnect =
            !hadAuthenticatedSessionRef.current &&
            !coldRestoreGraceExpired &&
            runtimeStatus === 'disconnected' &&
            !runtimeReason &&
            !snapshotRevoked &&
            !current.snapshot.issue;

          if (isColdRestorePreConnect) {
            setNimiSessionPosture('checking');
            clearNimiStorageScope(false);

            if (coldRestoreGraceTimer === null) {
              coldRestoreGraceTimer = setTimeout(() => {
                coldRestoreGraceTimer = null;
                coldRestoreGraceExpired = true;

                const latestRuntimeStatus = attachedShell?.snapshot.runtime.status;

                if (
                  !controller.signal.aborted &&
                  !hadAuthenticatedSessionRef.current &&
                  !readActiveScope(attachedShell) &&
                  latestRuntimeStatus !== 'connecting' &&
                  latestRuntimeStatus !== 'recovering'
                ) {
                  setNimiSessionPosture('guest');
                }
              }, COLD_RESTORE_CONNECT_GRACE_MS);
            }

            return;
          }

          clearColdRestoreGraceTimer();
          coldRestoreGraceExpired = true;
          setNimiSessionPosture('guest');
          clearNimiStorageScope(false);

          return;
        }

        clearColdRestoreGraceTimer();
        coldRestoreGraceExpired = false;
        revokedLockedRef.current = false;
        retainedDisconnectRef.current = false;
        setNimiSessionPosture('connected');

        const admitted = bindNimiStorageScope(activeScope, identity.viewKey, {
          allowSameIdentityAfterRetire: true,
        });

        if (!admitted) {
          triggerAccountSwitchReload();

          return;
        }

        hadAuthenticatedSessionRef.current = true;
        bindWorkspaceProfile(identity.viewKey);
        setWorkspaceReady(true);
      } else {
        const shouldRetire =
          identity.status === 'signed-out' || identity.status === 'unavailable' || options?.reason === 'signed-out';

        if (shouldRetire) {
          revokedLockedRef.current = false;
          clearPrivateSessionState(true, 'guest');
        } else {
          clearColdRestoreGraceTimer();
          coldRestoreGraceExpired = false;
          retainedDisconnectRef.current = false;
          setNimiSessionPosture('checking');
          clearNimiStorageScope(false);
          setWorkspaceReady(false);
        }
      }
    };

    const onReady = (event: NimiShellEvents['nimi:ready']) => {
      syncFromShell(event.detail.shell);
    };
    const onScopeChange = (event: NimiShellEvents['nimi:scope-change']) => {
      if (attachedShell) {
        syncFromShell(attachedShell, {
          reason: event.detail?.reason,
          retained: event.detail?.retained,
        });
      }
    };
    const onStateChange = () => {
      if (attachedShell) {
        syncFromShell(attachedShell);
      }
    };
    const onDisconnected = (event: NimiShellEvents['nimi:disconnected']) => {
      if (attachedShell) {
        syncFromShell(attachedShell, {
          retained: event.detail?.retained,
          reason: event.detail?.manual
            ? 'manual-disconnect'
            : event.detail?.retained
              ? 'transient-disconnect'
              : undefined,
        });
      }
    };
    const onRevoked = () => {
      revokedLockedRef.current = true;
      setScope(null);
      setSlotState(null);
      clearPrivateSessionState(true, 'guest');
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
      setNimiSessionPosture('checking');
      void waitForNimiShell({ signal: controller.signal })
        .then((readyShell) => {
          attach(readyShell);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setNimiSessionPosture('guest');
          }
        });
    }

    return () => {
      controller.abort();
      clearColdRestoreGraceTimer();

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

  const requireAiAccess = useCallback(
    async (feature?: string): Promise<boolean> => {
      const result = await requireNimiRuntime({
        feature: feature ?? (locale === 'zh' ? '使用 AI 讨论或构建代码' : 'Discuss or build code with AI'),
        action: 'ai',
        slotId: MAIN_SLOT_ID,
      });

      if (isNimiConnectionRequiredResult(result)) {
        return false;
      }

      return !result.scope.signal.aborted;
    },
    [locale],
  );

  const connected = Boolean(scope && !scope.signal.aborted);
  const state = connected ? resolveModelState(slotState, checkedScope === scope) : 'checking';
  const shouldRenderChildren = accessMode === 'guest-preview' || workspaceReady;

  return (
    <BoltAccess.Provider value={{ connected, state, openCenter, requireAiAccess, zh: locale === 'zh' }}>
      {shouldRenderChildren ? <Fragment key={sessionEpoch}>{children}</Fragment> : null}
    </BoltAccess.Provider>
  );
}
