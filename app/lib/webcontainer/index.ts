import inspectorScript from '/assets/preview-inspector.js?raw';
import { WebContainer } from '@webcontainer/api';
import { BlockedWorkbenchError, bootWorkbench, workbenchStatus } from './startup';
import { WORK_DIR_NAME } from '~/utils/constants';
import { cleanStackTrace } from '~/utils/stacktrace';

interface WebContainerContext {
  loaded: boolean;
}

export const webcontainerContext: WebContainerContext = import.meta.hot?.data.webcontainerContext ?? {
  loaded: false,
};

if (import.meta.hot) {
  import.meta.hot.data.webcontainerContext = webcontainerContext;
}

export let webcontainer: Promise<WebContainer> = new Promise(() => {
  // noop for ssr
});

if (!import.meta.env.SSR) {
  webcontainer =
    import.meta.hot?.data.webcontainer ??
    Promise.resolve()
      .then(() => {
        const boot = () =>
          WebContainer.boot({
            coep: import.meta.env.BOLT_NIMI ? 'require-corp' : 'credentialless',
            workdirName: WORK_DIR_NAME,
            forwardPreviewErrors: true,
          });

        return import.meta.env.BOLT_NIMI ? bootWorkbench(boot) : boot();
      })
      .then(async (webcontainer) => {
        const { workbenchStore } = await import('~/lib/stores/workbench');

        await webcontainer.setPreviewScript(inspectorScript);

        // Listen for preview errors
        webcontainer.on('preview-message', (message) => {
          console.log('WebContainer preview message:', message);

          // Handle both uncaught exceptions and unhandled promise rejections
          if (message.type === 'PREVIEW_UNCAUGHT_EXCEPTION' || message.type === 'PREVIEW_UNHANDLED_REJECTION') {
            const isPromise = message.type === 'PREVIEW_UNHANDLED_REJECTION';
            const title = isPromise ? 'Unhandled Promise Rejection' : 'Uncaught Exception';
            workbenchStore.actionAlert.set({
              type: 'preview',
              title,
              description: 'message' in message ? message.message : 'Unknown error',
              content: `Error occurred at ${message.pathname}${message.search}${message.hash}\nPort: ${message.port}\n\nStack trace:\n${cleanStackTrace(message.stack || '')}`,
              source: 'preview',
            });
          }
        });

        webcontainerContext.loaded = true;

        return webcontainer;
      });

  webcontainer.then(
    () => workbenchStatus.set('ready'),
    (error) => {
      workbenchStatus.set(error instanceof BlockedWorkbenchError ? 'blocked' : 'failed');
      console.error('WebContainer startup failed', error);
    },
  );

  if (import.meta.hot) {
    import.meta.hot.data.webcontainer = webcontainer;
  }
}
