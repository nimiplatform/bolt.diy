import { getNimiShell, type NimiShellElement } from '@nimiplatform/app-shell';

const NIMI_DB_SEPARATOR = ':nimi:';
const DESKTOP_ANONYMOUS_KEY = 'desktop-anonymous';

let activeAccountId: string | null = null;
let admittedWorkspaceKey: string | null = null;
let retired = false;

export function isNimiMode(): boolean {
  return Boolean(import.meta.env.BOLT_NIMI);
}

export function readSignedInAccountId(shell: NimiShellElement | null = getNimiShell()): string | null {
  const identity = shell?.snapshot.identity;

  if (identity?.status !== 'signed-in') {
    return null;
  }

  return identity.user?.accountId?.trim() || null;
}

export function isHostedWebCarrier(shell: NimiShellElement | null = getNimiShell()): boolean {
  return shell?.bootstrap.carrier === 'hosted-web';
}

export function enterNimiStorageAccount(accountId: string | null): boolean {
  const normalized = accountId?.trim() || null;
  const nextKey = normalized ? `account:${normalized}` : DESKTOP_ANONYMOUS_KEY;

  if (admittedWorkspaceKey !== null && admittedWorkspaceKey !== nextKey) {
    retired = true;
    activeAccountId = null;

    return false;
  }

  admittedWorkspaceKey = nextKey;
  activeAccountId = normalized;
  retired = false;

  return true;
}

export function clearNimiStorageAccount(retire = false): void {
  activeAccountId = null;

  if (retire && admittedWorkspaceKey !== null) {
    retired = true;
  }
}

export function resetNimiStorageScopeForTests(): void {
  activeAccountId = null;
  admittedWorkspaceKey = null;
  retired = false;
}

export function resolveNimiDatabaseName(
  baseName: string,
  options?: {
    nimiMode?: boolean;
    accountId?: string | null;
    hostedWeb?: boolean;
  },
): string | null {
  const inNimiMode = options?.nimiMode ?? isNimiMode();

  if (!inNimiMode) {
    return baseName;
  }

  if (retired && options?.accountId === undefined) {
    return null;
  }

  const shell = options?.accountId === undefined ? getNimiShell() : null;

  const resolvedAccountId =
    options?.accountId !== undefined
      ? options.accountId?.trim() || null
      : (activeAccountId ?? readSignedInAccountId(shell));

  if (resolvedAccountId) {
    return `${baseName}${NIMI_DB_SEPARATOR}${encodeURIComponent(resolvedAccountId)}`;
  }

  const hostedWeb = options?.hostedWeb ?? isHostedWebCarrier(shell);

  if (hostedWeb) {
    return null;
  }

  if (shell?.snapshot.identity.status === 'signed-in') {
    return baseName;
  }

  return null;
}
