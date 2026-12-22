import type { UIMessage } from 'ai';
import { useCallback, useRef } from 'react';
import type { useBoltAccess } from '~/lib/nimi/workspace-access';

export type ChatAppend = (message: UIMessage, action?: 'implement') => void | Promise<void>;

export function useChatSubmission(
  runtime: ReturnType<typeof useBoltAccess>,
  send: (message: UIMessage) => void,
  enableBuild: () => void,
) {
  // A frozen Markdown block retains its first handler even when the connection or model changes.
  const current = useRef({ runtime, send, enableBuild });
  current.current = { runtime, send, enableBuild };

  const ensureReady = useCallback(async (feature?: string): Promise<boolean> => {
    const { runtime } = current.current;

    if (!runtime) {
      return true;
    }

    if (runtime.requireAiAccess) {
      return runtime.requireAiAccess(feature);
    }

    if (runtime.connected && runtime.state === 'ready') {
      return true;
    }

    runtime.openCenter();

    return false;
  }, []);

  const append = useCallback<ChatAppend>((message, action) => {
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

    const { runtime } = current.current;

    if (!runtime) {
      proceed(true);

      return undefined;
    }

    if (!runtime.requireAiAccess) {
      if (runtime.connected && runtime.state === 'ready') {
        proceed(true);
      } else {
        runtime.openCenter();
      }

      return undefined;
    }

    return runtime.requireAiAccess(feature).then(proceed);
  }, []);

  return { ensureReady, append };
}
