import type { UIMessage } from 'ai';
import React, { useState } from 'react';
import { toast } from 'react-toastify';
import { Button } from '~/components/ui/Button';
import { classNames } from '~/utils/classNames';
import { createSampleProjectMessages, SAMPLE_PROJECT_NAME } from '~/utils/sampleProject';

interface OpenSampleProjectButtonProps {
  className?: string;
  importChat?: (description: string, messages: UIMessage[]) => Promise<void>;
}

export const OpenSampleProjectButton: React.FC<OpenSampleProjectButtonProps> = ({ className, importChat }) => {
  const [isLoading, setIsLoading] = useState(false);

  const handleOpenSample = async () => {
    if (!importChat || isLoading) {
      return;
    }

    setIsLoading(true);

    try {
      await importChat(SAMPLE_PROJECT_NAME, createSampleProjectMessages());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to open sample project');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Button
      onClick={handleOpenSample}
      title="Open Sample Project"
      variant="default"
      size="lg"
      className={classNames(
        'gap-2 bg-bolt-elements-background-depth-1',
        'text-bolt-elements-textPrimary',
        'hover:bg-bolt-elements-background-depth-2',
        'border border-bolt-elements-borderColor',
        'h-10 px-4 py-2 min-w-[120px] justify-center',
        'transition-all duration-200 ease-in-out',
        className,
      )}
      disabled={isLoading || !importChat}
    >
      <span className="i-ph:code-block w-4 h-4" />
      {isLoading ? 'Opening sample…' : 'Open Sample'}
    </Button>
  );
};
