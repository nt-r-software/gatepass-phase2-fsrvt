import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createVerifier, HttpError } from './auth.js';
import { sendJson, readJson } from './http.js';

const MAX_REQUESTS = 200;

const documents = [
  { id: 'DOC-101', title: 'Visitor badge handbook', classification: 'general' },
  { id: 'DOC-102', title: 'Loading dock opening hours', classification: 'general' },
  { id: 'DOC-201', title: 'Master key register (fictional)', classification: 'restricted' },
];

export function createApi(config) {
  const verify = createVerifier(config);
  // In-memory demo data: it resets on restart.
  const requests = [
    { id: 1, owner: 'seed', requester: 'fictional.visitor', title: 'Badge for the north entrance', status: 'pending' },
  ];
  let nextId = 2;

  async function route(req, res) {
    const { pathname } = new URL(req.url, 'http://api');
    if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, { status: 'ok' });

    // Identity comes only from the verified token. X-User, X-Roles, etc. are never read.
    const user = await verify(req.headers.authorization);
    const isAdmin = user.roles.includes('admin');
    if (!isAdmin && !user.roles.includes('reader')) throw new HttpError(403, 'forbidden');
    const view = ({ owner, ...rest }) => rest;

    if (req.method === 'GET' && pathname === '/api/me') {
      return sendJson(res, 200, { username: user.username, roles: user.roles });
    }
    if (req.method === 'GET' && pathname === '/api/documents') {
      const visible = documents.filter((d) => isAdmin || d.classification === 'general');
      return sendJson(res, 200, { documents: visible });
    }
    if (pathname === '/api/requests' && req.method === 'GET') {
      const visible = requests.filter((r) => isAdmin || r.owner === user.sub);
      return sendJson(res, 200, { requests: visible.map(view) });
    }
    if (pathname === '/api/requests' && req.method === 'POST') {
      const { title } = await readJson(req);
      if (typeof title !== 'string' || title.trim().length < 3 || title.trim().length > 120) {
        throw new HttpError(400, 'invalid_title');
      }
      if (requests.length >= MAX_REQUESTS) throw new HttpError(409, 'demo_store_full');
      const item = { id: nextId++, owner: user.sub, requester: user.username, title: title.trim(), status: 'pending' };
      requests.push(item);
      return sendJson(res, 201, view(item));
    }
    const decision = /^\/api\/requests\/(\d+)\/decision$/.exec(pathname);
    if (decision && req.method === 'POST') {
      if (!isAdmin) throw new HttpError(403, 'forbidden');
      const { status } = await readJson(req);
      if (status !== 'approved' && status !== 'rejected') throw new HttpError(400, 'invalid_status');
      const item = requests.find((r) => r.id === Number(decision[1]));
      if (!item) throw new HttpError(404, 'not_found');
      if (item.status !== 'pending') throw new HttpError(409, 'already_decided');
      item.status = status;
      return sendJson(res, 200, view(item));
    }
    throw new HttpError(404, 'not_found');
  }

  return http.createServer((req, res) => {
    route(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) console.error('api error:', err.message);
      const headers = status === 401 ? { 'www-authenticate': 'Bearer realm="gatepass"' } : {};
      sendJson(res, status, { error: err instanceof HttpError ? err.code : 'internal_error' }, headers);
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { OIDC_ISSUER, OIDC_AUDIENCE, OIDC_JWKS_URI, PORT = '3001' } = process.env;
  if (!OIDC_ISSUER || !OIDC_AUDIENCE || !OIDC_JWKS_URI) throw new Error('OIDC_ISSUER, OIDC_AUDIENCE and OIDC_JWKS_URI are required');
  createApi({ issuer: OIDC_ISSUER, audience: OIDC_AUDIENCE, jwksUri: OIDC_JWKS_URI }).listen(Number(PORT));
}
