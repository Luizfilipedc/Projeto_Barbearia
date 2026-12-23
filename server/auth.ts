import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppRequest, AppResponse } from './http.ts';

export interface AuthPayload {
  userId: string;
  barbershopId: string;
  role: string;
  scope?: 'session' | 'owner';
  exp: number;
}

const COOKIE_NAME = 'barberflow_session';
const OWNER_COOKIE_NAME = 'barberflow_owner';
let cachedSecret: string | null = null;

function getSecret(): string {
  if (cachedSecret) return cachedSecret;
  if (process.env.SESSION_SECRET) {
    cachedSecret = process.env.SESSION_SECRET;
    return cachedSecret;
  }

  const secretPath = path.resolve(process.cwd(), 'data', '.session_secret');
  try {
    if (fs.existsSync(secretPath)) {
      cachedSecret = fs.readFileSync(secretPath, 'utf8').trim();
      if (cachedSecret) return cachedSecret;
    }
  } catch {
    // Fallback to generated secret in memory
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  } catch {
    // Ignore write failure
  }
  cachedSecret = generated;
  return cachedSecret;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signToken(payload: AuthPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token: string): AuthPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AuthPayload;
    if (!parsed.userId || !parsed.barbershopId || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signSessionToken(payload: Omit<AuthPayload, 'exp' | 'scope'>, ttlSeconds = 60 * 60 * 24 * 7): string {
  return signToken({
    ...payload,
    scope: 'session',
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
}

export function verifySessionToken(token: string): AuthPayload | null {
  const parsed = verifyToken(token);
  if (!parsed || (parsed.scope && parsed.scope !== 'session')) return null;
  return parsed;
}

export function signOwnerToken(barbershopId: string, userId: string, ttlSeconds = 60 * 30): string {
  return signToken({
    userId,
    barbershopId,
    role: 'owner',
    scope: 'owner',
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
}

export function verifyOwnerToken(token: string): AuthPayload | null {
  const parsed = verifyToken(token);
  if (!parsed || parsed.scope !== 'owner') return null;
  return parsed;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(val);
  }
  return result;
}

export function setSessionCookie(res: AppResponse, token: string): void {
  res.setCookie(COOKIE_NAME, token, 60 * 60 * 24 * 7);
}

export function clearSessionCookie(res: AppResponse): void {
  res.clearCookie(COOKIE_NAME);
  res.clearCookie(OWNER_COOKIE_NAME);
}

export function setOwnerCookie(res: AppResponse, token: string): void {
  res.setCookie(OWNER_COOKIE_NAME, token, 60 * 30);
}

export function clearOwnerCookie(res: AppResponse): void {
  res.clearCookie(OWNER_COOKIE_NAME);
}

export function requireAuth(req: AppRequest, res: AppResponse): void {
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
  let token: string | undefined;

  if (authHeader?.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;
    const cookies = parseCookies(cookieHeader);
    token = cookies[COOKIE_NAME];
  }

  if (!token) {
    res.status(401).json({ error: 'Sessão não autenticada. Faça login para continuar.' });
    return;
  }

  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
    return;
  }

  req.auth = payload;
}

export function isOwnerUnlocked(req: AppRequest): boolean {
  if (!req.auth) return false;
  const headerToken = typeof req.headers['x-owner-token'] === 'string' ? req.headers['x-owner-token'].trim() : undefined;
  let token = headerToken;
  if (!token) {
    const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;
    const cookies = parseCookies(cookieHeader);
    token = cookies[OWNER_COOKIE_NAME];
  }
  if (!token) return false;
  const payload = verifyOwnerToken(token);
  return Boolean(payload && payload.barbershopId === req.auth.barbershopId);
}

export function requireOwner(req: AppRequest, res: AppResponse): void {
  if (!req.auth) {
    requireAuth(req, res);
    if (res.ended()) return;
  }
  if (!isOwnerUnlocked(req)) {
    res.status(403).json({
      error: 'Acesso restrito ao dono. Informe a senha do dono para visualizar ou alterar estes dados.',
      code: 'OWNER_LOCKED',
    });
  }
}
