import { useStore } from '@nanostores/react';
import { useEffect } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { ToastContainer } from 'react-toastify';
import { themeStore } from '~/lib/stores/theme';
import Index from '~/routes/_index';
import '@unocss/reset/tailwind-compat.css';
import 'react-toastify/dist/ReactToastify.css';
import '~/styles/index.scss';
import 'virtual:uno.css';

const router = createBrowserRouter([
  { path: '/', Component: Index },
  { path: '/index.html', Component: Index },
  { path: '/chat/:id', Component: Index },
  { path: '*', Component: Index },
]);

export default function BoltWorkbench() {
  const theme = useStore(themeStore);
  useEffect(() => {
    const resolvedMode = theme === 'dark' || theme.startsWith('dark-') ? 'dark' : 'light';
    document.documentElement.dataset.theme = resolvedMode;
    document.documentElement.dataset.colorTheme = theme === 'dark' ? 'dark-dracula' : theme;
    document.documentElement.style.setProperty('--nimi-shell-tone', resolvedMode);
  }, [theme]);

  return (
    <>
      <RouterProvider router={router} />
      <ToastContainer position="bottom-right" autoClose={3000} />
    </>
  );
}
