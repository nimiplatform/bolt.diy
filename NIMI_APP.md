# bolt.diy

Import a project with **Import ZIP** or **Import Folder**, or start with a description of what you want to build. Choose a text model from the Nimi button at the edge of the window.

- **Discuss** asks questions about the code without running project tools. The current text files are included for context.
- **Build** lets a model that supports tool calls read and edit files and run commands in the workbench. Review the requested actions before approving them. Use the tool access menu to change how approvals work.

Open a file to edit it yourself and choose **Save**. Start the project's development server in the terminal and open **Preview** to check the result. Running projects requires access to StackBlitz WebContainers. Custom MCP servers and Browser Use Cloud are unavailable in this edition.

Reopen a conversation from the sidebar. Nimi keeps conversations and project snapshots in your account's app storage. Export a copy before moving a project to another workspace. Prompts, attachments, source text and tool results sent to a cloud model go to that service and may incur charges.

If the connection drops, keep your draft open and reconnect with the Nimi button. If Build can't use tools, choose a model with tool support or use Discuss and make the edits yourself.
