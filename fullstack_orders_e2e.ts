/**
 * Chapter 23 — Full-Stack E2E in ONE file, no npm dependencies.
 * Requirements: Node.js >= 22.16 (built-in node:sqlite), TypeScript >= 5 for checking.
 * Run:    node --experimental-strip-types fullstack_orders_e2e.ts
 * Test:   node --experimental-strip-types fullstack_orders_e2e.ts --test
 * Open:   http://localhost:3000
 * OpenAPI http://localhost:3000/openapi.json
 *
 * Architecture: HTML/JS browser -> typed HTTP API -> SQLite with constraints/transactions.
 * Demo credentials: alice@example.test / bob@example.test; password: demo-pass-123
 * Security model is educational: use an identity provider and production auth controls in real apps.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unlinkSync } from 'node:fs';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

const TEST = process.argv.includes('--test');
const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = TEST ? join(tmpdir(), `orders-e2e-${randomUUID()}.sqlite`) : join(process.cwd(), 'orders_e2e.sqlite');
const COOKIE = 'orders_session';
const SESSION_AGE_SECONDS = 60 * 60;
const DEMO_PASSWORD = 'demo-pass-123';

// One source of truth for wire formats: the same schemas feed OpenAPI and runtime validation.
type Schema = {
  type: 'object' | 'string' | 'integer' | 'array';
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  pattern?: string;
};
const string = (minLength = 0): Schema => ({ type: 'string', minLength });
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false });
const CreateOrder = object({
  productId: { type: 'string', enum: ['coffee', 'tea', 'cookie'] },
  quantity: { type: 'integer', minimum: 1, maximum: 20 },
});
const Order = object({
  id: string(1), productId: string(1), quantity: { type: 'integer', minimum: 1 },
  status: { type: 'string', enum: ['pending', 'cancelled'] },
  total: { type: 'string', pattern: '^[0-9]+\\.[0-9]{2}$' },
  currency: { type: 'string', enum: ['PEN'] },
  version: { type: 'integer', minimum: 1 },
  createdAt: string(1),
});
const OrderList = object({ items: { type: 'array', items: Order } });
const LegacyOrder = object({
  id: string(1), product_id: string(1), amount_cents: { type: 'integer', minimum: 0 },
  status: { type: 'string', enum: ['pending', 'cancelled'] },
});
const Problem = object({
  type: string(1), title: string(1), status: { type: 'integer' },
  detail: string(1), code: string(1), requestId: string(1),
});
const LoginRequest = object({ email: string(1), password: string(1) });

function errorsFor(value: unknown, schema: Schema, path = '$'): string[] {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: expected object`];
    const v = value as Record<string, unknown>;
    const errors = (schema.required ?? []).filter(k => !(k in v)).map(k => `${path}.${k}: required`);
    if (schema.additionalProperties === false) {
      errors.push(...Object.keys(v).filter(k => !(k in (schema.properties ?? {}))).map(k => `${path}.${k}: unexpected field`));
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in v) errors.push(...errorsFor(v[key], sub, `${path}.${key}`));
    }
    return errors;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${path}: expected array`];
    return value.flatMap((entry, index) => errorsFor(entry, schema.items!, `${path}[${index}]`));
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return [`${path}: expected string`];
    if (schema.minLength && value.length < schema.minLength) return [`${path}: too short`];
    if (schema.enum && !schema.enum.includes(value)) return [`${path}: unsupported value`];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return [`${path}: invalid format`];
    return [];
  }
  if (!Number.isSafeInteger(value)) return [`${path}: expected safe integer`];
  if (schema.minimum !== undefined && (value as number) < schema.minimum) return [`${path}: too small`];
  if (schema.maximum !== undefined && (value as number) > schema.maximum) return [`${path}: too large`];
  return [];
}
function assertSchema<T>(value: unknown, schema: Schema, label: string): T {
  const problems = errorsFor(value, schema);
  if (problems.length) throw new HttpError(422, 'VALIDATION_ERROR', `${label}: ${problems.join('; ')}`);
  return value as T;
}

const responses = (success: Schema, successCode = '200') => ({
  [successCode]: { description: 'Success', content: { 'application/json': { schema: success } } },
  '400': { description: 'Malformed request', content: { 'application/problem+json': { schema: Problem } } },
  '401': { description: 'Unauthenticated', content: { 'application/problem+json': { schema: Problem } } },
  '403': { description: 'Forbidden', content: { 'application/problem+json': { schema: Problem } } },
  '404': { description: 'Not found', content: { 'application/problem+json': { schema: Problem } } },
  '409': { description: 'Conflict', content: { 'application/problem+json': { schema: Problem } } },
  '422': { description: 'Validation failed', content: { 'application/problem+json': { schema: Problem } } },
  '500': { description: 'Server failure', content: { 'application/problem+json': { schema: Problem } } },
});
const openapi = {
  openapi: '3.1.0', info: { title: 'Orders E2E', version: '2.0.0' },
  components: {
    securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: COOKIE } },
    schemas: { CreateOrder, Order, OrderList, LegacyOrder, Problem, LoginRequest }
  },
  paths: {
    '/api/auth/login': { post: { summary: 'Start demo session', requestBody: { required: true, content: { 'application/json': { schema: LoginRequest } } }, responses: { '200': { description: 'Session established' }, '401': { description: 'Invalid credentials' } } } },
    '/api/auth/logout': { post: { security: [{ sessionCookie: [] }], summary: 'Invalidate session', responses: { '204': { description: 'Logged out' }, '401': { description: 'Unauthenticated' } } } },
    '/api/me': { get: { security: [{ sessionCookie: [] }], summary: 'Current user and CSRF token', responses: { '200': { description: 'Authenticated session' }, '401': { description: 'Unauthenticated' } } } },
    '/api/orders': {
      get: { security: [{ sessionCookie: [] }], summary: 'List my orders', responses: responses(OrderList) },
      post: {
        security: [{ sessionCookie: [] }], summary: 'Create order (Idempotency-Key and X-CSRF-Token required)',
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: string(8) }, { name: 'X-CSRF-Token', in: 'header', required: true, schema: string(1) }],
        requestBody: { required: true, content: { 'application/json': { schema: CreateOrder } } }, responses: responses(Order, '201')
      },
    },
    '/api/orders/{id}': {
      get: {
        security: [{ sessionCookie: [] }], summary: 'Get own order',
        parameters: [{ name: 'id', in: 'path', required: true, schema: string(1) }], responses: responses(Order)
      }
    },
    '/api/orders/{id}/cancel': {
      post: {
        security: [{ sessionCookie: [] }], summary: 'Cancel own order; idempotent retry',
        parameters: [{ name: 'id', in: 'path', required: true, schema: string(1) }, { name: 'Idempotency-Key', in: 'header', required: true, schema: string(8) }, { name: 'X-CSRF-Token', in: 'header', required: true, schema: string(1) }],
        responses: responses(Order)
      }
    },
    '/api/v1/orders/{id}': {
      get: {
        security: [{ sessionCookie: [] }], deprecated: true, summary: 'Legacy client-compatible response',
        parameters: [{ name: 'id', in: 'path', required: true, schema: string(1) }], responses: responses(LegacyOrder)
      }
    },
  },
};

type CreateInput = { productId: 'coffee' | 'tea' | 'cookie'; quantity: number };
type OrderDTO = { id: string; productId: string; quantity: number; status: 'pending' | 'cancelled'; total: string; currency: 'PEN'; version: number; createdAt: string };
type OrderRow = { id: string; owner_id: string; product_id: string; quantity: number; total_cents: number; status: 'pending' | 'cancelled'; version: number; created_at: string };
type SessionRow = { user_id: string; email: string; csrf_token: string; expires_at: number };
type UserRow = { id: string; email: string; salt: string; password_hash: string };
type SavedResponse = { status: number; data: unknown; replayed: boolean };

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL,
    salt TEXT NOT NULL, password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
    csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
    product_id TEXT NOT NULL CHECK (product_id IN ('coffee','tea','cookie')),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    status TEXT NOT NULL CHECK (status IN ('pending','cancelled')),
    version INTEGER NOT NULL CHECK (version >= 1), created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_by_owner ON orders(owner_id, created_at DESC, id DESC);
  CREATE TABLE IF NOT EXISTS idempotency (
    user_id TEXT NOT NULL REFERENCES users(id), operation TEXT NOT NULL,
    idem_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
    response_status INTEGER NOT NULL, response_json TEXT NOT NULL,
    PRIMARY KEY(user_id, operation, idem_key)
  );
`);
function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
for (const [id, email] of [['alice', 'alice@example.test'], ['bob', 'bob@example.test']]) {
  const salt = randomBytes(16).toString('hex');
  const passwordHash = scryptSync(DEMO_PASSWORD, salt, 32).toString('hex');
  db.prepare('INSERT OR IGNORE INTO users(id,email,salt,password_hash) VALUES(?,?,?,?)').run(id, email, salt, passwordHash);
}
function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function toDTO(row: OrderRow): OrderDTO {
  return assertSchema<OrderDTO>({
    id: row.id, productId: row.product_id, quantity: row.quantity,
    status: row.status, total: (row.total_cents / 100).toFixed(2),
    currency: 'PEN', version: row.version, createdAt: row.created_at,
  }, Order, 'Server response');
}
const prices: Record<CreateInput['productId'], number> = { coffee: 1290, tea: 890, cookie: 490 };
function getOrder(id: string): OrderRow | undefined {
  return db.prepare('SELECT * FROM orders WHERE id=?').get(id) as OrderRow | undefined;
}
function ownedOrder(id: string, userId: string): OrderRow {
  const order = getOrder(id);
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (order.owner_id !== userId) throw new HttpError(403, 'ORDER_FORBIDDEN', 'This order belongs to another user');
  return order;
}
function idempotent(userId: string, operation: string, key: string, fingerprint: string, perform: () => { status: number; data: unknown }): SavedResponse {
  return transaction(() => {
    const previous = db.prepare('SELECT * FROM idempotency WHERE user_id=? AND operation=? AND idem_key=?')
      .get(userId, operation, key) as { fingerprint: string; response_status: number; response_json: string } | undefined;
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'Key was reused for a different request');
      return { status: previous.response_status, data: JSON.parse(previous.response_json), replayed: true };
    }
    const result = perform();
    db.prepare('INSERT INTO idempotency VALUES(?,?,?,?,?,?)')
      .run(userId, operation, key, fingerprint, result.status, JSON.stringify(result.data));
    return { ...result, replayed: false };
  });
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
type Context = { requestId: string; user?: SessionRow; setCookie?: string };
function send(res: ServerResponse, status: number, data: unknown, schema?: Schema, headers?: Record<string, string>): void {
  if (schema) {
    const issues = errorsFor(data, schema);
    if (issues.length) throw new Error('Invalid server response: ' + issues.join(', '));
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}
function fail(res: ServerResponse, error: unknown, requestId: string): void {
  const known = error instanceof HttpError;
  const status = known ? error.status : 500;
  const titles: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Content', 500: 'Internal Server Error' };
  const body = {
    type: 'about:blank', title: titles[status] ?? 'Error', status,
    detail: known ? error.message : 'An internal error occurred',
    code: known ? error.code : 'INTERNAL_ERROR', requestId,
  };
  if (!known) console.error(JSON.stringify({ level: 'error', requestId, error: String(error) }));
  send(res, status, body, Problem, { 'Content-Type': 'application/problem+json; charset=utf-8' });
}
function cookieValue(req: IncomingMessage): string | undefined {
  return req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
}
function requireSession(req: IncomingMessage): SessionRow {
  const token = cookieValue(req);
  const session = token ? db.prepare(`SELECT s.user_id, u.email, s.csrf_token, s.expires_at
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(digest(token)) as SessionRow | undefined : undefined;
  if (!session || session.expires_at < Date.now()) throw new HttpError(401, 'AUTH_REQUIRED', 'Please sign in');
  return session;
}
function csrf(req: IncomingMessage, session: SessionRow): void {
  if (req.headers['x-csrf-token'] !== session.csrf_token) throw new HttpError(403, 'CSRF_REJECTED', 'Missing or invalid CSRF token');
}
function idempotencyKey(req: IncomingMessage): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) throw new HttpError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Provide an Idempotency-Key of 8–128 characters');
  return key;
}
function checkOrigin(req: IncomingMessage): void {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) return;
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'ORIGIN_REJECTED', 'Cross-site mutation rejected');
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && req.headers.origin !== `https://${req.headers.host}`) {
    throw new HttpError(403, 'ORIGIN_REJECTED', 'Unexpected request origin');
  }
}
async function jsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.startsWith('application/json')) throw new HttpError(400, 'CONTENT_TYPE', 'Content-Type must be application/json');
  let raw = '';
  for await (const part of req) {
    raw += part.toString();
    if (raw.length > 16_384) throw new HttpError(400, 'BODY_TOO_LARGE', 'Request body exceeds 16 KB');
  }
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'MALFORMED_JSON', 'Invalid JSON request body'); }
}

const PAGE_TS = String.raw`<!doctype html>
<html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Orders · Full-Stack E2E</title>
<style>
:root{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color-scheme:dark;background:#0b1020;color:#f3f6ff}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;padding:32px 16px}main{max-width:920px;margin:auto}
h1{font-size:clamp(26px,4vw,38px);margin:0 0 8px}p{color:#aebbd4;line-height:1.5}
.panel{background:#151e33;border:1px solid #2b3854;border-radius:16px;padding:22px;margin:18px 0}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}input,select,button{font:inherit;border-radius:9px;padding:11px 13px;border:1px solid #405071}
input,select{background:#0c1426;color:#fff;min-width:135px}button{cursor:pointer;color:#fff;background:#3858d6;border:0;font-weight:600}button.secondary{background:#334056}button.danger{background:#9d3656}
button:disabled{opacity:.5;cursor:not-allowed}.muted,small{color:#97a7c5}.alert{padding:12px;border-radius:9px;margin:14px 0;background:#56293c;color:#ffdbe6}.ok{background:#123a31;color:#b3ffe2}
.order{padding:14px 0;border-top:1px solid #31415d;display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap}
code{color:#cbd5ff}.pill{display:inline-block;border-radius:40px;padding:5px 10px;background:#293451;font-size:12px}
label{display:flex;flex-direction:column;gap:6px;color:#bdc9e0;font-size:13px}h2{margin-top:0;font-size:19px}
</style></head><body><main>
<header><div class="pill">Chapter 23 · One-file E2E</div><h1>Pedidos · Full-Stack</h1><p>Interfaz → API TypeScript → SQLite. Crea, consulta y cancela pedidos; prueba autorización e idempotencia.</p></header>
<div id="notice" aria-live="polite"></div>
<section id="auth" class="panel"><h2>Sesión</h2><form id="login" class="row">
<label>Usuario<select id="email"><option value="alice@example.test">Alice</option><option value="bob@example.test">Bob</option></select></label>
<label>Contraseña<input id="password" type="password" value="demo-pass-123" required/></label>
<button>Iniciar sesión</button></form><div id="signed" hidden class="row"><strong id="identity"></strong><button id="logout" class="secondary">Cerrar sesión</button></div></section>
<section id="workspace" hidden><section class="panel"><h2>Crear pedido</h2><form id="create" class="row">
<label>Producto<select id="product"><option value="coffee">Café · S/ 12.90</option><option value="tea">Té · S/ 8.90</option><option value="cookie">Galleta · S/ 4.90</option></select></label>
<label>Cantidad<input id="quantity" type="number" min="1" max="20" value="1" required/></label>
<button id="createButton">Crear pedido</button></form></section>
<section class="panel"><div class="row" style="justify-content:space-between"><h2>Mis pedidos</h2><button class="secondary" id="refresh">Actualizar</button></div><p id="state">Cargando…</p><div id="orders"></div></section>
<section class="panel"><h2>Detalle de pedido</h2><pre id="details" class="muted">Selecciona «Consultar» en un pedido.</pre></section></section>
<p><small>Contrato: <a href="/openapi.json" style="color:#99b5ff">/openapi.json</a>. Usuarios de demostración, datos persistidos localmente. No hay pagos reales.</small></p>
</main><script type="module">
type Session = { user: { id: string; email: string }; csrfToken: string };
type ApiOptions = { method?: string; body?: unknown; idem?: string };
let session: Session | null = null;
const el = (id: string) => document.getElementById(id) as HTMLElement & { value: string };
const setBusy = (busy: boolean): void => document.querySelectorAll('button').forEach(b => b.disabled = busy);
function notice(text: string, success = false): void {
  const root = el('notice'); root.replaceChildren();
  if (!text) return;
  const item = document.createElement('div'); item.className = success ? 'alert ok' : 'alert'; item.textContent = text; root.append(item);
}
async function api(path: string, { method = 'GET', body, idem }: ApiOptions = {}): Promise<any> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session && method !== 'GET') headers['X-CSRF-Token'] = session.csrfToken;
  if (idem) headers['Idempotency-Key'] = idem;
  const response = await fetch(path, { method, credentials: 'same-origin', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const problem = data || {};
    throw new Error((problem.code || 'HTTP_' + response.status) + ': ' + (problem.detail || response.statusText) + ' (requestId: ' + response.headers.get('X-Request-ID') + ')');
  }
  return data;
}
function showSession(): void {
  const signedIn = Boolean(session);
  el('login').hidden = signedIn; el('signed').hidden = !signedIn; el('workspace').hidden = !signedIn;
  el('identity').textContent = signedIn ? session.user.email : '';
  if (!signedIn) { el('orders').replaceChildren(); el('details').textContent = 'Selecciona «Consultar» en un pedido.'; }
}
async function loadOrders(): Promise<void> {
  el('state').textContent = 'Loading: consultando el servidor…'; el('orders').replaceChildren();
  try {
    const { items } = await api('/api/orders');
    el('state').textContent = items.length ? items.length + ' pedido(s) · datos del servidor' : 'Empty: todavía no hay pedidos.';
    for (const order of items) {
      const row = document.createElement('div'); row.className = 'order';
      const text = document.createElement('div');
      const title = document.createElement('strong'); title.textContent = order.productId + ' × ' + order.quantity + ' · S/ ' + order.total;
      const meta = document.createElement('div'); meta.className = 'muted'; meta.textContent = order.status + ' · ' + order.id.slice(0, 16);
      text.append(title, meta);
      const buttons = document.createElement('div'); buttons.className = 'row';
      const view = document.createElement('button'); view.className = 'secondary'; view.textContent = 'Consultar';
      view.onclick = async () => { setBusy(true); try { const detail = await api('/api/orders/' + encodeURIComponent(order.id)); el('details').textContent = JSON.stringify(detail, null, 2); notice('Pedido consultado correctamente', true); } catch (e) { notice(e.message); } finally { setBusy(false); } };
      buttons.append(view);
      if (order.status === 'pending') {
        const cancel = document.createElement('button'); cancel.className = 'danger'; cancel.textContent = 'Cancelar';
        cancel.onclick = async () => { setBusy(true); notice('Cancelando pedido…'); try {
          const updated = await api('/api/orders/' + encodeURIComponent(order.id) + '/cancel', { method: 'POST', idem: crypto.randomUUID() });
          el('details').textContent = JSON.stringify(updated, null, 2); notice('Success: pedido cancelado y confirmado', true); await loadOrders();
        } catch (e) { notice(e.message); } finally { setBusy(false); } };
        buttons.append(cancel);
      }
      row.append(text, buttons); el('orders').append(row);
    }
  } catch (e) { el('state').textContent = 'Error al consultar pedidos'; notice(e.message); }
}
el('login').addEventListener('submit', async event => { event.preventDefault(); setBusy(true); notice('Autenticando…');
  try { session = await api('/api/auth/login', { method: 'POST', body: { email: el('email').value, password: el('password').value } }); showSession(); notice('Sesión iniciada', true); await loadOrders(); }
  catch (e) { notice(e.message); } finally { setBusy(false); }
});
el('logout').onclick = async () => { setBusy(true); try { await api('/api/auth/logout', { method: 'POST' }); session = null; showSession(); notice('Sesión cerrada', true); } catch(e) { notice(e.message); } finally { setBusy(false); } };
el('create').addEventListener('submit', async event => { event.preventDefault(); setBusy(true); notice('Creando pedido…');
  try { const order = await api('/api/orders', { method: 'POST', idem: crypto.randomUUID(), body: { productId: el('product').value, quantity: Number(el('quantity').value) } });
    el('details').textContent = JSON.stringify(order, null, 2); notice('Success: pedido creado (201)', true); await loadOrders();
  } catch(e) { notice(e.message); } finally { setBusy(false); }
});
el('refresh').onclick = () => loadOrders();
(async () => { try { session = await api('/api/me'); showSession(); await loadOrders(); } catch(e) { session = null; showSession(); } })();
</script></body></html>`;
// Compile the embedded browser TypeScript into browser JavaScript at runtime.
// This keeps frontend + backend in a single .ts file with no external build tooling.
const PAGE = PAGE_TS.replace(/<script type="module">([\s\S]*?)<\/script>/, (_match, source: string) =>
  `<script type="module">${stripTypeScriptTypes(source, { mode: 'strip' })}</script>`);

async function handle(req: IncomingMessage, res: ServerResponse, requestId: string): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  if (req.method === 'GET' && path === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    res.end(PAGE); return;
  }
  if (req.method === 'GET' && path === '/openapi.json') { send(res, 200, openapi); return; }
  if (!path.startsWith('/api/')) throw new HttpError(404, 'NOT_FOUND', 'No route matched');
  checkOrigin(req);

  if (req.method === 'POST' && path === '/api/auth/login') {
    const data = assertSchema<{ email: string; password: string }>(await jsonBody(req), LoginRequest, 'Login');
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(data.email) as UserRow | undefined;
    // Constant-cost hash even when the email does not exist avoids obvious timing differences.
    const salt = user?.salt ?? 'b2a962c988479f9f9418bb00ce20fa11';
    const target = user?.password_hash ?? '00'.repeat(32);
    const candidate = scryptSync(data.password, salt, 32);
    if (!user || !timingSafeEqual(candidate, Buffer.from(target, 'hex'))) throw new HttpError(401, 'BAD_CREDENTIALS', 'Invalid credentials');
    const token = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(digest(token), user.id, csrfToken, Date.now() + SESSION_AGE_SECONDS * 1000);
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    send(res, 200, { user: { id: user.id, email: user.email }, csrfToken }, undefined,
      { 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_AGE_SECONDS}${secure}` });
    return;
  }

  const session = requireSession(req);
  if (req.method === 'GET' && path === '/api/me') {
    send(res, 200,
      {
        user: {
          id: session.user_id, email:
            session.email
        },
        csrfToken: session.csrf_token
      }); return;
  }
  if (req.method === 'POST' && path === '/api/auth/logout') {
    csrf(req, session);
    const token = cookieValue(req)!;
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(token));
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.writeHead(204, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}` }); res.end(); return;
  }
  if (req.method === 'GET' && path === '/api/orders') {
    const rows = db.prepare('SELECT * FROM orders WHERE owner_id=? ORDER BY created_at DESC,id DESC LIMIT 100')
      .all(session.user_id) as OrderRow[];
    send(res, 200, { items: rows.map(toDTO) }, OrderList); return;
  }
  if (req.method === 'POST' && path === '/api/orders') {
    csrf(req, session);
    const key = idempotencyKey(req);
    const input = assertSchema<CreateInput>(await jsonBody(req), CreateOrder, 'Create order');
    const fingerprint = digest(JSON.stringify(input));
    const result = idempotent(session.user_id, 'create-order', key, fingerprint, () => {
      const id = `ord_${randomUUID()}`;
      db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?)')
        .run(id, session.user_id, input.productId, input.quantity, prices[input.productId] * input.quantity, 'pending', 1, new Date().toISOString());
      if (TEST && req.headers['x-test-fail-after-insert'] === 'yes') throw new Error('Injected failure before COMMIT');
      return { status: 201, data: toDTO(getOrder(id)!) };
    });
    send(res, result.status, result.data, Order,
      { 'Idempotency-Replayed': String(result.replayed), 'Location': `/api/orders/${(result.data as OrderDTO).id}` }); return;
  }
  const getMatch = path.match(/^\/api\/orders\/(ord_[0-9a-f-]+)$/);
  if (req.method === 'GET' && getMatch) {
    send(res, 200, toDTO(ownedOrder(getMatch[1]!, session.user_id)), Order); return;
  }
  const legacyMatch = path.match(/^\/api\/v1\/orders\/(ord_[0-9a-f-]+)$/);
  if (req.method === 'GET' && legacyMatch) {
    const row = ownedOrder(legacyMatch[1]!, session.user_id);
    send(res, 200, { id: row.id, product_id: row.product_id, amount_cents: row.total_cents, status: row.status }, LegacyOrder);
    return;
  }
  const cancelMatch = path.match(/^\/api\/orders\/(ord_[0-9a-f-]+)\/cancel$/);
  if (req.method === 'POST' && cancelMatch) {
    csrf(req, session);
    const key = idempotencyKey(req);
    const orderId = cancelMatch[1]!;
    const result = idempotent(session.user_id, 'cancel-order', key, digest(orderId), () => {
      const row = ownedOrder(orderId, session.user_id);
      if (row.status !== 'pending') throw new HttpError(409, 'ORDER_ALREADY_CANCELLED', 'This order is already cancelled');
      const changed = db.prepare("UPDATE orders SET status='cancelled',version=version+1 WHERE id=? AND status='pending'").run(row.id);
      if (changed.changes !== 1) throw new HttpError(409, 'CONCURRENT_MODIFICATION', 'Order state changed');
      return { status: 200, data: toDTO(getOrder(orderId)!) };
    });
    send(res, result.status, result.data, Order, { 'Idempotency-Replayed': String(result.replayed) }); return;
  }
  throw new HttpError(404, 'NOT_FOUND', 'No route matched');
}

const server = createServer((req, res) => {
  const requestId = randomUUID();
  const started = Date.now();
  res.setHeader('X-Request-ID', requestId);
  res.once('finish', () => console.log(JSON.stringify({ level: 'info', requestId, method: req.method, path: (req.url ?? '').split('?')[0], status: res.statusCode, durationMs: Date.now() - started })));
  handle(req, res, requestId).catch(error => {
    if (!res.headersSent) fail(res, error, requestId);
    else res.destroy(error instanceof Error ? error : new Error(String(error)));
  });
});

async function selfTest(base: string): Promise<void> {
  type Reply = { response: Response; body: any };
  const call = async (url: string, options: RequestInit = {}): Promise<Reply> => {
    const response = await fetch(base + url, options);
    const body = response.status === 204 ? null : await response.json();
    return { response, body };
  };
  const headers = (cookie?: string, csrfToken?: string, extra: Record<string, string> = {}) => ({
    'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}),
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...extra,
  });
  const login = async (email: string) => {
    const result = await call('/api/auth/login', { method: 'POST', headers: headers(), body: JSON.stringify({ email, password: DEMO_PASSWORD }) });
    assert.equal(result.response.status, 200);
    return { cookie: result.response.headers.get('set-cookie')!.split(';')[0]!, csrf: result.body.csrfToken as string };
  };
  const home = await fetch(base + '/');
  const html = await home.text();
  assert.equal(home.status, 200);
  assert.ok(html.includes('Crear pedido') && html.includes('Consultar') && html.includes('Cancelar'));
  assert.ok(!html.includes('let session: Session'), 'Browser TypeScript must be stripped to JavaScript');
  const unauthenticated = await call('/api/orders');
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(errorsFor(unauthenticated.body, Problem).length, 0);
  const alice = await login('alice@example.test');
  const bob = await login('bob@example.test');
  const key = randomUUID();
  const create = () => call('/api/orders', { method: 'POST', headers: headers(alice.cookie, alice.csrf, { 'Idempotency-Key': key }), body: JSON.stringify({ productId: 'coffee', quantity: 2 }) });
  const created = await create();
  assert.equal(created.response.status, 201);
  assert.equal(errorsFor(created.body, Order).length, 0);
  const orderId = created.body.id as string;
  const retry = await create();
  assert.equal(retry.response.status, 201); assert.equal(retry.body.id, orderId);
  assert.equal(retry.response.headers.get('idempotency-replayed'), 'true');
  const byId = await call('/api/orders/' + orderId, { headers: headers(alice.cookie) });
  assert.equal(byId.response.status, 200); assert.equal(byId.body.id, orderId);
  const forbidden = await call('/api/orders/' + orderId, { headers: headers(bob.cookie) });
  assert.equal(forbidden.response.status, 403);
  const invalid = await call('/api/orders', { method: 'POST', headers: headers(alice.cookie, alice.csrf, { 'Idempotency-Key': randomUUID() }), body: JSON.stringify({ productId: 'coffee', quantity: -1 }) });
  assert.equal(invalid.response.status, 422);
  const cancellationKey = randomUUID();
  const cancel = (idem: string) => call('/api/orders/' + orderId + '/cancel', { method: 'POST', headers: headers(alice.cookie, alice.csrf, { 'Idempotency-Key': idem }) });
  const cancelled = await cancel(cancellationKey);
  assert.equal(cancelled.response.status, 200); assert.equal(cancelled.body.status, 'cancelled');
  assert.equal((await cancel(cancellationKey)).response.headers.get('idempotency-replayed'), 'true');
  const conflict = await cancel(randomUUID());
  assert.equal(conflict.response.status, 409);
  const oldClient = await call('/api/v1/orders/' + orderId, { headers: headers(alice.cookie) });
  assert.equal(oldClient.response.status, 200); assert.equal(errorsFor(oldClient.body, LegacyOrder).length, 0);
  assert.equal(oldClient.body.amount_cents, 2580);
  const beforeRollback = (await call('/api/orders', { headers: headers(alice.cookie) })).body.items.length;
  const failure = await call('/api/orders', { method: 'POST', headers: headers(alice.cookie, alice.csrf, { 'Idempotency-Key': randomUUID(), 'X-Test-Fail-After-Insert': 'yes' }), body: JSON.stringify({ productId: 'tea', quantity: 3 }) });
  assert.equal(failure.response.status, 500);
  assert.equal(errorsFor(failure.body, Problem).length, 0);
  assert.equal(failure.response.headers.get('x-request-id'), failure.body.requestId);
  const afterRollback = (await call('/api/orders', { headers: headers(alice.cookie) })).body.items.length;
  assert.equal(afterRollback, beforeRollback, 'Failed transaction must roll back the inserted order');
  const logout = await call('/api/auth/logout', { method: 'POST', headers: headers(alice.cookie, alice.csrf) });
  assert.equal(logout.response.status, 204);
  assert.equal((await call('/api/orders', { headers: headers(alice.cookie) })).response.status, 401);
  const spec = await call('/openapi.json');
  assert.equal(spec.body.openapi, '3.1.0');
  assert.ok(spec.body.paths['/api/orders/{id}/cancel']);
  console.log('\n✅ ALL E2E CHECKS PASSED: OpenAPI, schemas, auth/owner, transactions, idempotency, 401/403/409/500, legacy v1, request IDs, rollback, logout.\n');
}

server.listen(TEST ? 0 : PORT, async () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : PORT;
  const base = `http://localhost:${actualPort}`;
  if (!TEST) { console.log(`\nOrders E2E ready: ${base}\nOpenAPI: ${base}/openapi.json\nDemo: alice@example.test / bob@example.test — ${DEMO_PASSWORD}\n`); return; }
  try { await selfTest(base); process.exitCode = 0; }
  catch (error) { console.error('❌ E2E TEST FAILED:', error); process.exitCode = 1; }
  finally {
    server.close(() => { db.close(); try { unlinkSync(DB_PATH); } catch { } });
  }
});
