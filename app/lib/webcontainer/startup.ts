import type { WebContainer } from '@webcontainer/api';
import { atom } from 'nanostores';

export const workbenchStatus = atom<'starting' | 'ready' | 'blocked' | 'failed'>('starting');

export class BlockedWorkbenchError extends Error {}

// A blocked headless iframe never sends the handshake and the SDK leaves boot pending.
export async function bootWorkbench(boot: () => Promise<WebContainer>): Promise<WebContainer> {
  const failure = Promise.withResolvers<never>();

  const onViolation = (event: SecurityPolicyViolationEvent) => {
    if (event.disposition !== 'enforce' || event.effectiveDirective !== 'frame-src') {
      return;
    }

    // Chromium can redact the path on a cross-origin violation.
    const url = URL.parse(event.blockedURI);

    if (url?.origin === 'https://stackblitz.com' && (url.pathname === '/' || url.pathname === '/headless')) {
      failure.reject(new BlockedWorkbenchError('StackBlitz WebContainers are blocked by the frame policy.'));
    }
  };

  document.addEventListener('securitypolicyviolation', onViolation);

  const timer = window.setTimeout(() => failure.reject(new Error('WebContainer startup timed out.')), 60_000);

  try {
    return await Promise.race([failure.promise, boot()]);
  } finally {
    document.removeEventListener('securitypolicyviolation', onViolation);
    window.clearTimeout(timer);
  }
}
