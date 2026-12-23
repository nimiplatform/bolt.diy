# bolt.diy

Choose a text model in Nimi Center and ask a question in **Discuss**. Your workspace profile is saved on this device for the current user. Edit your Nimi account separately in Nimi Center.

In the installed app, the window can block the StackBlitz workbench. You can still discuss code. To work with files, open [bolt.diy in your browser](https://bolt-diy.nimi.xyz/). The link carries no chats or local files. Choose **Open Sample** in the browser or select a project there with **Import ZIP** or **Import Folder**.

- **Discuss** asks questions about the code without running project tools. Text files from an open project are included for context.
- **Build** lets a model that supports tool calls read and edit files and run commands in the workbench. Review the requested actions before approving them. **Full Access** lets tools run without asking again until you switch projects or reconnect.

Open a file to edit it yourself and choose **Save**. Start the project's development server in the terminal and open **Preview** to check the result. Running projects requires access to StackBlitz WebContainers. To move the project's text files, choose **Export → Download Code**. If your browser supports **Save to folder**, confirm the destination before replacing files with matching names. Keep a separate copy of binary assets. Direct deployment, remote Git import, custom MCP servers and Browser Use Cloud are unavailable in this edition.

Reopen a conversation from the sidebar. Nimi keeps conversations and project snapshots in your account's app storage. In **Settings → Data**, export chats separately from your profile and display preferences. Resetting preferences keeps your chats and projects. Prompts, attachments, source text and tool results sent to a cloud model go to that service and may incur charges.

If the connection drops, keep your draft open and reconnect with the Nimi button. If Build can't use tools, choose a model with tool support or use Discuss and make the edits yourself.
