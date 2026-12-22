import type { UIMessage } from 'ai';
import { generateId } from './fileUtils';
import { escapeBoltTags } from './projectCommands';
import { createMessage } from '~/lib/persistence/messageMigration';

export const SAMPLE_PROJECT_NAME = 'Reading Room (Sample)';

export const SAMPLE_PROJECT_FILES: ReadonlyArray<{ path: string; content: string }> = [
  {
    path: 'package.json',
    content: JSON.stringify(
      {
        name: 'reading-room-sample',
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          dev: 'node server.mjs',
          start: 'node server.mjs',
        },
      },
      null,
      2,
    ),
  },
  {
    path: 'server.mjs',
    content: `import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const relativePath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\\/+/, '');
  const resolved = path.resolve(root, relativePath);

  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const body = await readFile(resolved);
    const ext = path.extname(resolved);
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(port, () => {
  console.log(\`Reading Room sample running at http://localhost:\${port}\`);
});
`,
  },
  {
    path: 'index.html',
    content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Reading Room</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <main class="sheet">
      <header class="masthead">
        <p class="eyebrow">Sample Workbench Project</p>
        <h1>Reading Room</h1>
        <p class="lead">
          Inspect the source in Code, edit and compare changes in Diff, or run
          <code>npm run dev</code> in the terminal to open Preview.
        </p>
        <div class="filters" role="tablist" aria-label="Shelf filter">
          <button type="button" data-filter="all" aria-selected="true">All</button>
          <button type="button" data-filter="reading" aria-selected="false">Reading</button>
          <button type="button" data-filter="finished" aria-selected="false">Finished</button>
        </div>
      </header>

      <ul id="book-list" class="book-list" aria-live="polite"></ul>
    </main>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`,
  },
  {
    path: 'styles.css',
    content: `:root {
  color-scheme: light dark;
  --bg: #f6f4ef;
  --surface: #ffffff;
  --ink: #1e1b18;
  --muted: #645d55;
  --accent: #7c4dff;
  --border: rgba(30, 27, 24, 0.12);
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #151419;
    --surface: #1e1c24;
    --ink: #f3f1ec;
    --muted: #aca69d;
    --accent: #a682ff;
    --border: rgba(243, 241, 236, 0.14);
  }
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: Georgia, 'Times New Roman', serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.6;
}

.sheet {
  max-width: 44rem;
  margin: 0 auto;
  padding: 3rem 1.5rem 4rem;
}

.eyebrow {
  margin: 0 0 0.5rem;
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 0.75rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--accent);
}

h1 {
  margin: 0;
  font-size: clamp(2rem, 5vw, 3rem);
  font-weight: 600;
  letter-spacing: -0.02em;
}

.lead {
  margin: 0.75rem 0 1.5rem;
  color: var(--muted);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 0.95rem;
}

.filters {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 1.5rem;
}

.filters button {
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 0.85rem;
  padding: 0.45rem 0.9rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
}

.filters button[aria-selected='true'] {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.book-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.9rem;
}

.book-card {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  padding: 1.1rem 1.25rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.85rem;
}

.book-card h2 {
  margin: 0 0 0.2rem;
  font-size: 1.15rem;
}

.book-card p {
  margin: 0;
  color: var(--muted);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 0.88rem;
}

.status-btn {
  flex-shrink: 0;
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 0.78rem;
  padding: 0.35rem 0.75rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--ink);
  cursor: pointer;
}
`,
  },
  {
    path: 'app.js',
    content: `const books = [
  {
    id: 'elements',
    title: 'The Elements of Typographic Style',
    author: 'Robert Bringhurst',
    note: 'Spacing, rhythm, and editorial hierarchy.',
    status: 'reading',
  },
  {
    id: 'grid',
    title: 'Grid Systems in Graphic Design',
    author: 'Josef Müller-Brockmann',
    note: 'Modular proportions for calm reading layouts.',
    status: 'finished',
  },
  {
    id: 'design-everyday',
    title: 'The Design of Everyday Things',
    author: 'Don Norman',
    note: 'Clear affordances and direct feedback loops.',
    status: 'reading',
  },
];

let activeFilter = 'all';

const listEl = document.getElementById('book-list');
const filterButtons = Array.from(document.querySelectorAll('[data-filter]'));

function render() {
  if (!listEl) {
    return;
  }

  const visible = activeFilter === 'all' ? books : books.filter((book) => book.status === activeFilter);
  listEl.replaceChildren();

  for (const book of visible) {
    const item = document.createElement('li');
    item.className = 'book-card';

    const details = document.createElement('div');
    const heading = document.createElement('h2');
    heading.textContent = book.title;
    const meta = document.createElement('p');
    meta.textContent = \`\${book.author} — \${book.note}\`;
    details.append(heading, meta);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'status-btn';
    toggle.textContent = book.status === 'finished' ? 'Finished' : 'Reading';
    toggle.addEventListener('click', () => {
      book.status = book.status === 'finished' ? 'reading' : 'finished';
      render();
    });

    item.append(details, toggle);
    listEl.append(item);
  }
}

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    activeFilter = button.dataset.filter || 'all';

    for (const candidate of filterButtons) {
      candidate.setAttribute('aria-selected', String(candidate === button));
    }

    render();
  });
}

render();
`,
  },
  {
    path: 'README.md',
    content: `# Reading Room (Sample Project)

A zero-dependency web project for exploring bolt.diy's Code, Diff, Terminal, and WebContainer Preview views.

## Try it out

1. Open \`styles.css\` or \`index.html\` in **Code**, make an edit, and click **Save**.
2. Switch to **Diff** to review your line-by-line changes.
3. Run \`npm run dev\` in the workbench terminal and open **Preview** to see it live.
4. Ask a question in **Discuss** or switch to **Build** to request AI-assisted edits (you review and approve each proposed tool action).
`,
  },
];

export function createSampleProjectMessages(): UIMessage[] {
  const userMessage = createMessage({
    role: 'user',
    id: generateId(),
    text: 'Open the Reading Room sample project',
  });

  const filesMessage = createMessage({
    flags: ['imported-project-files'],
    role: 'assistant',
    id: generateId(),
    text: `Loaded the **Reading Room** sample project. Inspect files in **Code**, edit and compare in **Diff**, or run \`npm run dev\` in the workbench terminal to open **Preview**.

<boltArtifact id="imported-files" title="Reading Room (Sample)" type="bundled">
${SAMPLE_PROJECT_FILES.map(
  (file) => `<boltAction type="file" filePath="${file.path}">
${escapeBoltTags(file.content)}
</boltAction>`,
).join('\n\n')}
</boltArtifact>`,
  });

  return [userMessage as UIMessage, filesMessage as UIMessage];
}
