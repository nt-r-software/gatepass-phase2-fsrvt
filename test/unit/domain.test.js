import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, authorize } from '../../src/domain/policy.js';
import { newRequest, newDecision, statusOf, REQUEST_TTL, GRANT_TTL } from '../../src/domain/access-request.js';

const reader = { sub: 'r', roles: ['reader'] };
const admin = { sub: 'a', roles: ['admin'] };

test('deny by default', () => {
  for (const principal of [undefined, {}, { sub: 'x' }, { sub: 'x', roles: [] }, { sub: 'x', roles: ['root', '__proto__', 'constructor'] }, { roles: ['admin'] }]) {
    for (const action of Object.values(ACTIONS)) assert.equal(authorize(principal, action).allowed, false);
  }
  for (const action of ['unknown', 'toString', undefined]) assert.equal(authorize(admin, action).allowed, false);
});

test('reader and admin permissions', () => {
  assert.equal(authorize(reader, ACTIONS.DECIDE_REQUEST, { ownerId: 'x' }).allowed, false);
  assert.equal(authorize(reader, ACTIONS.READ_AUDIT).allowed, false);
  assert.equal(authorize(reader, ACTIONS.READ_DOCUMENT, { classification: 'restricted' }).reason, 'restricted_document');
  assert.equal(authorize(reader, ACTIONS.READ_REQUEST, { ownerId: 'x' }).reason, 'not_owner');
  assert.equal(authorize(admin, ACTIONS.DECIDE_REQUEST, { ownerId: 'r' }).allowed, true);
  assert.equal(authorize(admin, ACTIONS.DECIDE_REQUEST, { ownerId: 'a' }).reason, 'own_request');
});

test('expiry boundaries', () => {
  const request = newRequest({ title: ' Key ', requester: 'r', ownerId: 'r' }, 0);
  assert.equal(statusOf(request, undefined, REQUEST_TTL - 1), 'pending');
  assert.equal(statusOf(request, undefined, REQUEST_TTL), 'expired');
  const approved = newDecision({ requestId: 1, outcome: 'approved', decidedBy: 'a' }, 0);
  assert.equal(statusOf(request, approved, GRANT_TTL - 1), 'approved');
  assert.equal(statusOf(request, approved, GRANT_TTL), 'expired');
  const rejected = newDecision({ requestId: 1, outcome: 'rejected', decidedBy: 'a' }, 0);
  assert.equal(statusOf(request, rejected, Number.MAX_SAFE_INTEGER), 'rejected');
});
