import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthPayload } from './auth.ts';

export interface AppRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  auth?: AuthPayload;
}

export interface AppResponse {
  statusCode: number;
  status(code: number): AppResponse;
  json(data: unknown): void;
  setCookie(name: string, value: string, maxAgeSeconds: number): void;
  clearCookie(name: string): void;
  sendStatic(filePath: string): void;
  ended(): boolean;
}

export type RouteHandler = (req: AppRequest, res: AppResponse) => void | Promise<void>;

interface RouteEntry {
  method: string;
  prefix: string;
  segments: string[];
  middlewares: RouteHandler[];
  handler: RouteHandler;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export class MiniRouter {
  private routes: Array<{
    method: string;
    pattern: string;
    middlewares: RouteHandler[];
    handler: RouteHandler;
  }> = [];

  private groupMiddlewares: RouteHandler[] = [];

  use(mw: RouteHandler): void {
    this.groupMiddlewares.push(mw);
  }

  get(pattern: string, handler: RouteHandler): void {
    this.routes.push({ method: 'GET', pattern, middlewares: [...this.groupMiddlewares], handler });
  }

  post(pattern: string, handler: RouteHandler): void {
    this.routes.push({ method: 'POST', pattern, middlewares: [...this.groupMiddlewares], handler });
  }

  patch(pattern: string, handler: RouteHandler): void {
    this.routes.push({ method: 'PATCH', pattern, middlewares: [...this.groupMiddlewares], handler });
  }

  delete(pattern: string, handler: RouteHandler): void {
    this.routes.push({ method: 'DELETE', pattern, middlewares: [...this.groupMiddlewares], handler });
  }

  getRoutes() {
    return this.routes;
  }
}

export class MiniApp {
  private entries: RouteEntry[] = [];
  private staticDir: string | null = null;

  mount(prefix: string, router: MiniRouter): void {
    for (const r of router.getRoutes()) {
      const full = `${prefix}${r.pattern}`.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
      const segments = full === '/' ? [] : full.slice(1).split('/');
      this.entries.push({
        method: r.method,
        prefix,
        segments,
        middlewares: r.middlewares,
        handler: r.handler,
      });
    }
  }

  get(pattern: string, handler: RouteHandler): void {
    const clean = pattern.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
    const segments = clean === '/' ? [] : clean.slice(1).split('/');
    this.entries.push({ method: 'GET', prefix: '', segments, middlewares: [], handler });
  }

  serveStatic(dir: string): void {
    this.staticDir = dir;
  }

  createServer(): http.Server {
    return http.createServer(async (nodeReq, nodeRes) => {
      try {
        await this.handleRequest(nodeReq, nodeRes);
      } catch (err) {
        console.error('Unhandled request error:', err);
        if (!nodeRes.writableEnded) {
          nodeRes.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          nodeRes.end(JSON.stringify({ error: 'Erro interno do servidor.' }));
        }
      }
    });
  }

  async dispatch(
    method: string,
    urlPath: string,
    options: { headers?: Record<string, string>; body?: Record<string, unknown> } = {}
  ): Promise<{ status: number; data: unknown; headers: Record<string, string | string[]> }> {
    const urlObj = new URL(urlPath, 'http://localhost');
    const cleanPath = urlObj.pathname.replace(/\/+$/, '') || '/';
    const reqSegments = cleanPath === '/' ? [] : cleanPath.slice(1).split('/');
    const cookiesToSet: string[] = [];
    let isEnded = false;
    let outData: unknown = null;
    let outHeaders: Record<string, string | string[]> = {};

    const res: AppResponse = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(data: unknown) {
        if (isEnded) return;
        isEnded = true;
        outData = data;
        outHeaders = { 'Content-Type': 'application/json; charset=utf-8' };
        if (cookiesToSet.length > 0) outHeaders['Set-Cookie'] = cookiesToSet;
      },
      setCookie(name: string, value: string, maxAgeSeconds: number) {
        cookiesToSet.push(
          `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`
        );
      },
      clearCookie(name: string) {
        cookiesToSet.push(`${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      },
      sendStatic() {
        isEnded = true;
      },
      ended() {
        return isEnded;
      },
    };

    const normalizedHeaders: http.IncomingHttpHeaders = {};
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    const matched = this.matchRoute(method.toUpperCase(), reqSegments);
    if (!matched) {
      return { status: 404, data: { error: 'Rota não encontrada.' }, headers: {} };
    }

    const req: AppRequest = {
      method: method.toUpperCase(),
      path: cleanPath,
      params: matched.params,
      query: urlObj.searchParams,
      headers: normalizedHeaders,
      body: options.body ?? {},
    };

    for (const mw of matched.entry.middlewares) {
      await mw(req, res);
      if (res.ended()) return { status: res.statusCode, data: outData, headers: outHeaders };
    }

    await matched.entry.handler(req, res);
    return { status: res.statusCode, data: outData, headers: outHeaders };
  }

  private matchRoute(method: string, reqSegments: string[]) {
    for (const entry of this.entries) {
      if (entry.method !== method) continue;
      if (entry.segments.length !== reqSegments.length) continue;

      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < entry.segments.length; i += 1) {
        const expected = entry.segments[i];
        const actual = reqSegments[i];
        if (expected.startsWith(':')) {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } else if (expected !== actual) {
          matched = false;
          break;
        }
      }
      if (matched) return { entry, params };
    }
    return null;
  }

  private async handleRequest(nodeReq: http.IncomingMessage, nodeRes: http.ServerResponse): Promise<void> {
    const method = (nodeReq.method || 'GET').toUpperCase();
    const urlObj = new URL(nodeReq.url || '/', 'http://localhost');
    const cleanPath = urlObj.pathname.replace(/\/+$/, '') || '/';
    const reqSegments = cleanPath === '/' ? [] : cleanPath.slice(1).split('/');

    const cookiesToSet: string[] = [];
    let isEnded = false;

    const res: AppResponse = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(data: unknown) {
        if (isEnded) return;
        isEnded = true;
        const headers: Record<string, string | string[]> = {
          'Content-Type': 'application/json; charset=utf-8',
        };
        if (cookiesToSet.length > 0) {
          headers['Set-Cookie'] = cookiesToSet;
        }
        nodeRes.writeHead(this.statusCode, headers);
        nodeRes.end(JSON.stringify(data));
      },
      setCookie(name: string, value: string, maxAgeSeconds: number) {
        cookiesToSet.push(
          `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`
        );
      },
      clearCookie(name: string) {
        cookiesToSet.push(`${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      },
      sendStatic(filePath: string) {
        if (isEnded) return;
        isEnded = true;
        const ext = path.extname(filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const content = fs.readFileSync(filePath);
        nodeRes.writeHead(this.statusCode, { 'Content-Type': mime });
        nodeRes.end(content);
      },
      ended() {
        return isEnded;
      },
    };

    // Match API routes
    for (const entry of this.entries) {
      if (entry.method !== method) continue;
      if (entry.segments.length !== reqSegments.length) continue;

      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < entry.segments.length; i += 1) {
        const expected = entry.segments[i];
        const actual = reqSegments[i];
        if (expected.startsWith(':')) {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } else if (expected !== actual) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;

      const body = method === 'GET' || method === 'HEAD' ? {} : await parseJsonBody(nodeReq);
      const req: AppRequest = {
        method,
        path: cleanPath,
        params,
        query: urlObj.searchParams,
        headers: nodeReq.headers,
        body,
      };

      for (const mw of entry.middlewares) {
        await mw(req, res);
        if (res.ended()) return;
      }

      await entry.handler(req, res);
      return;
    }

    // Static files fallback (non-/api)
    if (this.staticDir && !cleanPath.startsWith('/api')) {
      const requested = cleanPath === '/' ? 'index.html' : cleanPath.slice(1);
      const safePath = path.resolve(this.staticDir, requested);
      if (safePath.startsWith(this.staticDir) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        res.sendStatic(safePath);
        return;
      }
      const indexFile = path.join(this.staticDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendStatic(indexFile);
        return;
      }
    }

    res.status(404).json({ error: 'Rota não encontrada.' });
  }
}

async function parseJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalSize = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalSize += buf.length;
    if (totalSize > 1024 * 1024) {
      throw new Error('Payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}
