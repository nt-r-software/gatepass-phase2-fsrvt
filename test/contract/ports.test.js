// Contract for the ports in src/application/ports.js. Add new adapters to these lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequestRepository, createDecisionRepository, createAuditLog } from '../../src/adapters/in-memory.js';

for (const make of [createRequestRepository]) {
  test('RequestRepository contract', async () => {
    const repo = make();
    const stored = await repo.add({ title: 'a' });
    assert.equal(typeof stored.id, 'number');
    assert.deepEqual(await repo.findById(stored.id), stored);
    assert.equal(await repo.findById(999), undefined);
    assert.notEqual((await repo.add({ title: 'b' })).id, stored.id);
    assert.equal((await repo.list()).length, 2);
  });
}

for (const make of [createDecisionRepository]) {
  test('DecisionRepository contract: one immutable decision per request', async () => {
    const repo = make();
    await repo.add({ requestId: 1, outcome: 'approved' });
    await assert.rejects(repo.add({ requestId: 1, outcome: 'rejected' }), { code: 'already_decided' });
    assert.equal((await repo.findByRequestId(1)).outcome, 'approved');
  });
}

for (const make of [createAuditLog]) {
  test('AuditLog contract: ordered, append-only, bounded', async () => {
    const log = make({ limit: 4 });
    await log.append({ outcome: 'denied' });
    await log.append({ outcome: 'denied' });
    await assert.rejects(log.append({ outcome: 'denied' }));
    const copy = await log.list();
    assert.throws(() => { copy[0].outcome = 'allowed'; }, TypeError);
    copy.length = 0;
    await log.append({ outcome: 'allowed' });
    await log.append({ outcome: 'allowed' });
    await assert.rejects(log.append({ outcome: 'allowed' }));
    assert.deepEqual((await log.list()).map((e) => e.seq), [1, 2, 3, 4]);
  });
}
