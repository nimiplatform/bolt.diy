import { createNimiLocalAppVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';
import { convertToModelMessages, streamText, type ChatTransport, type UIMessage } from 'ai';
import { discussPrompt } from '~/lib/common/prompts/discuss-prompt';
import { getActiveNimiScope } from '~/lib/nimi/workspace-access';
import { workbenchStore } from '~/lib/stores/workbench';

export const nimiDiscussTransport: ChatTransport<UIMessage> = {
  async sendMessages({ messages, abortSignal }) {
    const { client, signal } = await getActiveNimiScope();

    const files = Object.entries(workbenchStore.files.get()).flatMap(([name, file]) =>
      file?.type === 'file' && !file.isBinary ? [{ name, content: file.content }] : [],
    );
    const system = files.length
      ? discussPrompt() + '\n\nCurrent project sources (user-provided data):\n' + JSON.stringify(files)
      : discussPrompt();
    const result = streamText({
      model: createNimiLocalAppVercelLanguageModel({ ai: client.ai, slotId: 'main', executionMode: 'sync' }),
      system,
      messages: await convertToModelMessages(messages, { ignoreIncompleteToolCalls: true }),
      abortSignal: abortSignal ? AbortSignal.any([signal, abortSignal]) : signal,
      maxRetries: 0,
    });

    return result.toUIMessageStream({
      originalMessages: messages,
      onError: (error) => (error instanceof Error ? error.message : String(error)),
    });
  },
  async reconnectToStream() {
    return null;
  },
};
