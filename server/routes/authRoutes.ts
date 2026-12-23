import crypto from 'node:crypto';
import { MiniRouter } from '../http.ts';
import { getDb, slugify } from '../db.ts';
import {
  clearSessionCookie,
  hashPassword,
  isOwnerUnlocked,
  requireAuth,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
} from '../auth.ts';

export const authRouter = new MiniRouter();

authRouter.post('/register', (req, res) => {
  const {
    barbershopName,
    ownerName,
    email,
    password,
    ownerPassword,
    phone = '',
    address = '',
    chairsCount = 3,
  } = req.body ?? {};

  if (!barbershopName || !ownerName || !email || !password) {
    res.status(400).json({ error: 'Preencha nome da barbearia, responsável, e-mail e senha.' });
    return;
  }

  if (typeof password !== 'string' || password.length < 6) {
    res.status(400).json({ error: 'A senha de login deve ter pelo menos 6 caracteres.' });
    return;
  }

  const resolvedOwnerPin =
    typeof ownerPassword === 'string' && ownerPassword.trim() ? ownerPassword.trim() : password;
  if (resolvedOwnerPin.length < 4) {
    res.status(400).json({ error: 'A senha do dono deve ter pelo menos 4 caracteres.' });
    return;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const db = getDb();

  const existingUser = db
    .prepare('SELECT id FROM users WHERE email = ?')
    .get(normalizedEmail);

  if (existingUser) {
    res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
    return;
  }

  const baseSlug = slugify(String(barbershopName));
  let slug = baseSlug;
  let suffix = 1;
  while (db.prepare('SELECT id FROM barbershops WHERE slug = ?').get(slug)) {
    suffix += 1;
    slug = `${baseSlug}-${suffix}`;
  }

  const barbershopId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO barbershops (id, name, slug, phone, address, open_time, close_time, is_open, owner_pin_hash, created_at)
     VALUES (?, ?, ?, ?, ?, '09:00', '20:00', 1, ?, ?)`
  ).run(
    barbershopId,
    String(barbershopName).trim(),
    slug,
    String(phone).trim(),
    String(address).trim(),
    hashPassword(resolvedOwnerPin),
    nowIso
  );

  db.prepare(
    `INSERT INTO users (id, barbershop_id, name, email, password_hash, role, created_at)
     VALUES (?, ?, ?, ?, ?, 'owner', ?)`
  ).run(userId, barbershopId, String(ownerName).trim(), normalizedEmail, hashPassword(password), nowIso);

  const insertService = db.prepare(
    `INSERT INTO services (id, barbershop_id, name, duration_minutes, price_cents, active)
     VALUES (?, ?, ?, ?, ?, 1)`
  );
  insertService.run(crypto.randomUUID(), barbershopId, 'Corte Masculino', 30, 5000);
  insertService.run(crypto.randomUUID(), barbershopId, 'Barba Completa', 25, 3500);
  insertService.run(crypto.randomUUID(), barbershopId, 'Combo Corte + Barba', 50, 7500);

  const safeCount = Math.min(Math.max(Number(chairsCount) || 2, 1), 12);
  const insertChair = db.prepare(
    `INSERT INTO chairs (id, barbershop_id, number, label, barber_name, barber_specialty, status, current_service_session_id, updated_at)
     VALUES (?, ?, ?, ?, ?, '', 'free', NULL, ?)`
  );
  for (let i = 1; i <= safeCount; i += 1) {
    const label = `Cadeira ${String(i).padStart(2, '0')}`;
    const barberName = i === 1 ? String(ownerName).trim() : `Barbeiro ${i}`;
    insertChair.run(crypto.randomUUID(), barbershopId, i, label, barberName, nowIso);
  }

  const token = signSessionToken({ userId, barbershopId, role: 'owner' });
  setSessionCookie(res, token);

  res.status(201).json({
    token,
    user: {
      id: userId,
      name: String(ownerName).trim(),
      email: normalizedEmail,
      role: 'owner',
      barbershop_id: barbershopId,
    },
    barbershop: {
      id: barbershopId,
      name: String(barbershopName).trim(),
      slug,
    },
  });
});

authRouter.post('/login', (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ error: 'Informe e-mail e senha.' });
    return;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const db = getDb();

  const user = db
    .prepare('SELECT id, barbershop_id, name, email, password_hash, role FROM users WHERE email = ?')
    .get(normalizedEmail) as
    | {
        id: string;
        barbershop_id: string;
        name: string;
        email: string;
        password_hash: string;
        role: string;
      }
    | undefined;

  if (!user || !verifyPassword(String(password), user.password_hash)) {
    res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    return;
  }

  const shop = db
    .prepare('SELECT id, name, slug FROM barbershops WHERE id = ?')
    .get(user.barbershop_id) as { id: string; name: string; slug: string } | undefined;

  const token = signSessionToken({
    userId: user.id,
    barbershopId: user.barbershop_id,
    role: user.role,
  });
  setSessionCookie(res, token);

  res.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      barbershop_id: user.barbershop_id,
    },
    barbershop: shop,
  });
});

authRouter.post('/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/me', (req, res) => {
  requireAuth(req, res);
  if (res.ended()) return;

  const db = getDb();
  const user = db
    .prepare('SELECT id, barbershop_id, name, email, role FROM users WHERE id = ? AND barbershop_id = ?')
    .get(req.auth!.userId, req.auth!.barbershopId) as
    | { id: string; barbershop_id: string; name: string; email: string; role: string }
    | undefined;

  if (!user) {
    res.status(401).json({ error: 'Usuário não encontrado.' });
    return;
  }

  const barbershop = db
    .prepare('SELECT id, name, slug, phone, address, open_time, close_time, is_open FROM barbershops WHERE id = ?')
    .get(user.barbershop_id);

  res.json({ user, barbershop, owner_unlocked: isOwnerUnlocked(req) });
});
