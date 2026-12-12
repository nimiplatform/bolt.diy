import type { UIMessage } from 'ai';
import { useCallback, useRef } from 'react';
import type { useBoltAccess } from '~/lib/nimi/workspace-access';

export type ChatAppend = (message: UIMessage, action?: 'implement') => void;

export function useChatSubmission(
  runtime: ReturnType<typeof useBoltAccess>,
  send: (message: UIMessage) => void,
  enableBuild: () => void,
) {
  // A frozen Markdown block retains its first handler even when the connection or model changes.
  const current = useRef({ runtime, send, enableBuild });
  current.current = { runtime, send, enableBuild };

  const ensureReady = useCallback(() => {
    const { runtime } = current.current;

    if (!runtime || (runtime.connected && runtime.state === 'ready')) {
      return true;
    }

    runtime.openCenter();

    return false;
  }, []);

  const append = useCallback<ChatAppend>(
    (message, action) => {
      if (!ensureReady()) {
        return;
      }

      if (action === 'implement') {
        current.current.enableBuild();
      }

      current.current.send(message);
    },
    [ensureReady],
  );

  return { ensureReady, append };
}
