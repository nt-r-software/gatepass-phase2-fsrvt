// Contract between the HTTP adapter and its clients: how domain outcomes map to status codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpApi } from '../../src/adapters/http-api.js';
import { DomainError } from '../../src/domain/errors.js';

test('domain errors map to stable status codes without leaking details', async (t) => {
  let failure;
  const server = createHttpApi({ verify: async () => ({}), useCases: { async profile() { throw failure; } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  t.mock.method(console, 'error', () => {});
  const cases = { forbidden: 403, not_found: 404, invalid_title: 400, invalid_status: 400, already_decided: 409, request_expired: 409, demo_store_full: 409, audit_unavailable: 503 };
  for (const [code, status] of [...Object.entries(cases), [null, 500]]) {
    failure = code ? new DomainError(code) : new Error('secret internals');
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me`);
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), { error: code ?? 'internal_error' });
  }
});
