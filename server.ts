import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { initializeDatabase } from './server/database/schema.ts';
import { ConnectionManager } from './server/ws/connectionManager.ts';
import { createApiRouter } from './server/api/routes.ts';
import { writeSystemLog } from './server/logging/logger.ts';

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    } else if (args[i].startsWith('--port=')) {
      const parsed = Number(args[i].slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  // In AI Studio preview containers, nginx may occupy 8080 while the app must serve on 3000
  if (Number.isInteger(envPort) && envPort > 0 && !(process.env.NODE_ENV !== 'production' && envPort === 8080)) {
    return envPort;
  }
  return 3000;
}

export async function createAppServer(options?: { dbPath?: string; attachVite?: boolean }) {
  const { db, dbPath } = initializeDatabase(options?.dbPath);
  const app = express();
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'display-capture=*, camera=*');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const connectionManager = new ConnectionManager(httpServer, db);

  app.use('/api', createApiRouter(db, connectionManager));

  const shouldAttachVite = options?.attachVite ?? true;
  if (shouldAttachVite) {
    if (process.env.NODE_ENV !== 'production') {
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, watch: null },
        appType: 'spa',
      });
      // Vite 8 @vite/client still opens an HMR WebSocket even with hmr: false;
      // serve a no-HMR client module with the required CSS/HMR exports so no dead WS errors occur.
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  if (!queryToInject) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    writeSystemLog(db, {
      severity: 'error',
      component: 'api',
      message,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return { app, httpServer, db, dbPath, connectionManager };
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectExecution) {
  const port = resolveServerPort();
  const { httpServer, dbPath, connectionManager } = await createAppServer();

  httpServer.listen(port, '0.0.0.0', () => {
    console.info(`[LUDO AI LIVE] Server listening on http://0.0.0.0:${port} (SQLite: ${dbPath})`);
  });

  const shutdown = () => {
    connectionManager.close();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
