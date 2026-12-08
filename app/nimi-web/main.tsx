import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BoltRuntimeBoundary } from '~/lib/nimi/workspace-access';
import './session.css';

const Workbench = lazy(() => import('./workbench'));
const element = document.getElementById('root')!;
const root = createRoot(element);

root.render(
  <BoltRuntimeBoundary>
    <Suspense fallback={null}>
      <Workbench />
    </Suspense>
  </BoltRuntimeBoundary>,
);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    root.unmount();
  });
}
