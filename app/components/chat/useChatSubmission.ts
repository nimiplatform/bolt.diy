import type { UIMessage } from 'ai';
import { useCallback, useRef } from 'react';
import type { useBoltAccess } from '~/lib/nimi/workspace-access';

export type ChatAppend = (message: UIMessage, action?: 'implement') => void | Promise<void>;

export function useChatSubmission(
  runtime: ReturnType<typeof useBoltAccess>,
  send: (message: UIMessage) => void,
  enableBuild: () => void,
  canContinue?: () => Promise<boolean>,
) {
  // A frozen Markdown block retains its first handler even when the connection or model changes.
  const current = useRef({ runtime, send, enableBuild, canContinue });
  current.current = { runtime, send, enableBuild, canContinue };

  const ensureReady = useCallback((feature?: string): boolean | Promise<boolean> => {
    const { runtime } = current.current;
    const checkConversation = (allowed: boolean) => allowed && (current.current.canContinue?.() ?? true);

    if (!runtime) {
      return checkConversation(true);
    }

    if (runtime.requireAiAccess) {
      return runtime.requireAiAccess(feature).then(checkConversation);
    }

    if (runtime.connected && runtime.state === 'ready') {
      return checkConversation(true);
    }

    runtime.openCenter();

    return false;
  }, []);

  const append = useCallback<ChatAppend>(
    (message, action) => {
      const feature = action === 'implement' ? 'Implement changes with AI' : 'Discuss code with AI';

      const proceed = (ready: boolean) => {
        if (!ready) {
          return;
        }

        if (action === 'implement') {
          current.current.enableBuild();
        }

        current.current.send(message);
      };

      const ready = ensureReady(feature);

      if (typeof ready === 'boolean') {
        return proceed(ready);
      }

      return ready.then(proceed);
    },
    [ensureReady],
  );

  return { ensureReady, append };
}
