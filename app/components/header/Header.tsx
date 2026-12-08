import { useStore } from '@nanostores/react';
import { lazy, Suspense } from 'react';
import { Link } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import { useBoltAccess } from '~/lib/nimi/workspace-access';
import { ChatDescription } from '~/lib/persistence/ChatDescription.client';
import { chatStore } from '~/lib/stores/chat';
import { classNames } from '~/utils/classNames';

const HeaderActionButtons = lazy(() =>
  import('./HeaderActionButtons.client').then((module) => ({ default: module.HeaderActionButtons })),
);

export function Header() {
  const chat = useStore(chatStore);
  const access = useBoltAccess();

  return (
    <header
      className={classNames('flex items-center px-4 border-b h-[var(--header-height)]', {
        'border-transparent': !chat.started,
        'border-bolt-elements-borderColor': chat.started,
      })}
    >
      <div className="flex items-center gap-2 z-logo text-bolt-elements-textPrimary cursor-pointer">
        <div className="i-ph:sidebar-simple-duotone text-xl" />
        {import.meta.env.BOLT_NIMI_WEB ? (
          <Link to="/" className="text-2xl font-semibold text-accent flex items-center">
            {/* <span className="i-bolt:logo-text?mask w-[46px] inline-block" /> */}
            <img src="/logo-light-styled.png" alt="logo" className="w-[90px] inline-block dark:hidden" />
            <img src="/logo-dark-styled.png" alt="logo" className="w-[90px] inline-block hidden dark:block" />
          </Link>
        ) : (
          <a href="/" className="text-2xl font-semibold text-accent flex items-center">
            {/* <span className="i-bolt:logo-text?mask w-[46px] inline-block" /> */}
            <img src="/logo-light-styled.png" alt="logo" className="w-[90px] inline-block dark:hidden" />
            <img src="/logo-dark-styled.png" alt="logo" className="w-[90px] inline-block hidden dark:block" />
          </a>
        )}
      </div>
      {chat.started && ( // Display ChatDescription and HeaderActionButtons only when the chat has started.
        <>
          <span className="flex-1 px-4 truncate text-center text-bolt-elements-textPrimary">
            <ClientOnly>{() => <ChatDescription />}</ClientOnly>
          </span>
          <ClientOnly>
            {() =>
              !import.meta.env.BOLT_NIMI_WEB && (
                <div className="">
                  <Suspense fallback={null}>
                    <HeaderActionButtons chatStarted={chat.started} />
                  </Suspense>
                </div>
              )
            }
          </ClientOnly>
        </>
      )}
      {access && (
        <div className="bolt-header-access">
          <nimi-model-pill slot-id="main" />
          <nimi-status-pill variant="compact" align="end" />
        </div>
      )}
    </header>
  );
}
