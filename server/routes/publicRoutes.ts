import { MiniRouter } from '../http.ts';
import { getDb } from '../db.ts';
import { getPublicShopStatus } from '../domain.ts';

export const publicRouter = new MiniRouter();

publicRouter.get('/barbershops', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, name, slug, address, is_open FROM barbershops ORDER BY name ASC')
    .all() as Array<{ id: string; name: string; slug: string; address: string; is_open: number }>;

  res.json(
    rows.map((r) => ({
      ...r,
      is_open: Boolean(r.is_open),
    }))
  );
});

publicRouter.get('/barbershops/:slug/status', (req, res) => {
  const db = getDb();
  const status = getPublicShopStatus(db, req.params.slug);
  if (!status) {
    res.status(404).json({ error: 'Barbearia não encontrada.' });
    return;
  }
  res.json(status);
});
