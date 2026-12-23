const webApp = 'https://bolt-diy.nimi.xyz/';

export function WorkbenchNotice({
  status,
  zh,
}: {
  status: 'loading' | 'starting' | 'blocked' | 'failed';
  zh?: boolean;
}) {
  if (status === 'loading' || status === 'starting') {
    return (
      <p role="status" className="px-3 py-2 text-sm text-bolt-elements-textSecondary">
        {status === 'loading'
          ? zh
            ? '正在打开对话…'
            : 'Opening your conversation…'
          : zh
            ? '工作台正在启动，可以先讨论代码。'
            : 'Starting the workbench. You can discuss code now.'}
      </p>
    );
  }

  const blocked = status === 'blocked';

  return (
    <div role="status" className="space-y-1 px-3 py-2 text-sm text-bolt-elements-textPrimary">
      <p>
        {zh
          ? blocked
            ? '当前窗口阻止了 StackBlitz 工作台启动。'
            : '工作台未能启动。请检查能否访问 StackBlitz，再重新打开应用。'
          : blocked
            ? 'This window blocks the StackBlitz workbench.'
            : 'The workbench could not start. Check access to StackBlitz and reopen the app.'}{' '}
        {zh
          ? '仍可讨论代码。打开示例、导入文件和构建项目需要工作台。'
          : 'Discuss is available. Samples, project imports and Build need the workbench.'}
      </p>
      {window.location.origin !== new URL(webApp).origin && (
        <p>
          <a href={webApp} target="_blank" rel="noopener noreferrer" className="font-medium underline">
            {zh ? '在浏览器中打开 bolt.diy' : 'Open bolt.diy in your browser'}
          </a>
          {' · '}
          {zh
            ? '链接不会带上对话或本机项目文件。请在浏览器中另行选择需要导入的文件。'
            : 'The link sends no chats or local project files. Choose files separately in the browser.'}
        </p>
      )}
    </div>
  );
}
