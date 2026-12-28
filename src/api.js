// Composition root of the resource server: the only file that wires adapters to use cases.
import { pathToFileURL } from 'node:url';
import { createVerifier } from './adapters/jwt-verifier.js';
import { createHttpApi } from './adapters/http-api.js';
import { createRequestRepository, createDecisionRepository, createAuditLog, createDocumentCatalog } from './adapters/in-memory.js';
import { createUseCases } from './application/use-cases.js';
import { newRequest } from './domain/access-request.js';

export function createApi(config, overrides = {}) {
  const ports = {
    requests: createRequestRepository(),
    decisions: createDecisionRepository(),
    audit: createAuditLog(),
    documents: createDocumentCatalog(),
    clock: Date.now,
    ...overrides,
  };
  // Fictitious seed request. The in-memory add takes effect before the first HTTP request.
  ports.requests.add(newRequest({ title: 'Badge for the north entrance', requester: 'fictional.visitor', ownerId: 'seed' }, ports.clock()));
  return createHttpApi({ verify: createVerifier(config), useCases: createUseCases(ports) });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { OIDC_ISSUER, OIDC_AUDIENCE, OIDC_JWKS_URI, PORT = '3001' } = process.env;
  if (!OIDC_ISSUER || !OIDC_AUDIENCE || !OIDC_JWKS_URI) throw new Error('OIDC_ISSUER, OIDC_AUDIENCE and OIDC_JWKS_URI are required');
  createApi({ issuer: OIDC_ISSUER, audience: OIDC_AUDIENCE, jwksUri: OIDC_JWKS_URI }).listen(Number(PORT));
}
