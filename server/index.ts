import path from 'node:path';
import { MiniApp } from './http.ts';
import { getDb } from './db.ts';
import { seedIfEmpty } from './seed.ts';
import { authRouter } from './routes/authRoutes.ts';
import { shopRouter } from './routes/shopRoutes.ts';
import { publicRouter } from './routes/publicRoutes.ts';

export function createApp() {
  const db = getDb();
  seedIfEmpty(db);

  const app = new MiniApp();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  app.mount('/api/auth', authRouter);
  app.mount('/api/shop', shopRouter);
  app.mount('/api/public', publicRouter);
  app.serveStatic(path.resolve(process.cwd(), 'public'));

  return app;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const port = Number(process.env.PORT) || 3001;
  const app = createApp();
  const server = app.createServer();
  server.listen(port, () => {
    console.log(`BarberFlow rodando em http://localhost:${port}`);
  });
}
