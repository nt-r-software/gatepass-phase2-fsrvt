import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUseCases } from '../../src/application/use-cases.js';
import { createRequestRepository, createDecisionRepository, createAuditLog, createDocumentCatalog } from '../../src/adapters/in-memory.js';

const reader = { sub: 'r', username: 'r', roles: ['reader'] };
const admin = { sub: 'a', username: 'a', roles: ['admin'] };

async function setup(overrides = {}) {
  const ports = { requests: createRequestRepository(), decisions: createDecisionRepository(), audit: createAuditLog(), documents: createDocumentCatalog(), clock: () => 0, ...overrides };
  const useCases = createUseCases(ports);
  return { ports, useCases };
}
const broken = { async append() { throw new Error('down'); }, async list() { return []; } };

test('a broken audit log blocks changes but never turns a denial into an allow', async () => {
  const { ports, useCases } = await setup({ audit: broken });
  await assert.rejects(useCases.submitRequest(reader, { title: 'Spare key' }), { code: 'audit_unavailable' });
  assert.deepEqual(await ports.requests.list(), []);
  await assert.rejects(useCases.readAudit(reader), { code: 'forbidden' });
});

test('concurrent decisions: exactly one wins and the loser is audited', async () => {
  const { ports, useCases } = await setup();
  await useCases.submitRequest(reader, { title: 'Spare key' });
  const results = await Promise.allSettled(['approved', 'rejected'].map((status) => useCases.decideRequest(admin, 1, { status })));
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.ok((await ports.audit.list()).some((e) => e.outcome === 'failed' && e.reason === 'already_decided'));
});

test('a failing decision store leaves the request pending', async () => {
  const { ports, useCases } = await setup({ decisions: { async add() { throw new Error('down'); }, async findByRequestId() {} } });
  await useCases.submitRequest(reader, { title: 'Spare key' });
  await assert.rejects(useCases.decideRequest(admin, 1, { status: 'approved' }), /down/);
  assert.equal((await useCases.listRequests(reader))[0].status, 'pending');
  assert.equal((await ports.audit.list()).at(-1).outcome, 'failed');
});

test('without the role, existing and missing ids look the same', async () => {
  const { useCases } = await setup();
  await useCases.submitRequest(reader, { title: 'Spare key' });
  for (const id of [1, 999]) await assert.rejects(useCases.decideRequest(reader, id, { status: 'approved' }), { code: 'forbidden' });
});
