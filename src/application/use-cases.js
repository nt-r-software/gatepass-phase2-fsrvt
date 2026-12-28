// Application layer: authorize, audit, then change state. Knows nothing about HTTP or JWT.
import { ACTIONS, authorize } from '../domain/policy.js';
import { newRequest, newDecision, statusOf } from '../domain/access-request.js';
import { DomainError } from '../domain/errors.js';

export function createUseCases({ requests, decisions, audit, documents, clock }) {
  // No audit record, no change: a failing audit log stops the operation.
  async function record(principal, action, resource, outcome, reason = null) {
    try {
      await audit.append({ at: clock(), actor: principal.username ?? principal.sub, action, resource, outcome, reason });
    } catch {
      throw new DomainError('audit_unavailable');
    }
  }

  async function deny(principal, action, resource, reason) {
    // A denial stays a denial even if it cannot be recorded.
    await record(principal, action, resource, 'denied', reason).catch(() => {});
    throw new DomainError('forbidden');
  }

  async function ensure(principal, action, resource, label = null) {
    const { allowed, reason } = authorize(principal, action, resource);
    if (!allowed) await deny(principal, action, label, reason);
  }

  const view = async (request) => {
    const decision = await decisions.findByRequestId(request.id);
    const status = statusOf(request, decision, clock());
    return {
      id: request.id,
      requester: request.requester,
      title: request.title,
      status,
      createdAt: new Date(request.createdAt).toISOString(),
      // When the current state lapses: the pending request, or the approval.
      expiresAt: decision?.outcome === 'rejected' ? null : new Date((decision ?? request).expiresAt).toISOString(),
    };
  };

  return {
    async profile(principal) {
      await ensure(principal, ACTIONS.VIEW_PROFILE);
      return { username: principal.username, roles: principal.roles };
    },

    async listDocuments(principal) {
      await ensure(principal, ACTIONS.LIST_DOCUMENTS);
      return (await documents.list()).filter((d) => authorize(principal, ACTIONS.READ_DOCUMENT, d).allowed);
    },

    async listRequests(principal) {
      await ensure(principal, ACTIONS.LIST_REQUESTS);
      const visible = (await requests.list()).filter((r) => authorize(principal, ACTIONS.READ_REQUEST, r).allowed);
      return Promise.all(visible.map(view));
    },

    async submitRequest(principal, { title } = {}) {
      await ensure(principal, ACTIONS.SUBMIT_REQUEST);
      const draft = newRequest({ title, requester: principal.username, ownerId: principal.sub }, clock());
      await record(principal, ACTIONS.SUBMIT_REQUEST, null, 'allowed');
      return view(await requests.add(draft));
    },

    async decideRequest(principal, id, { status } = {}) {
      const action = ACTIONS.DECIDE_REQUEST;
      const label = `request:${id}`;
      // Role check first, so callers without it cannot probe which ids exist.
      if (!authorize(principal, action).allowed) await deny(principal, action, label, 'no_grant');
      const request = await requests.findById(id);
      if (!request) throw new DomainError('not_found');
      await ensure(principal, action, request, label);
      const decision = newDecision({ requestId: id, outcome: status, decidedBy: principal.sub }, clock());
      const previous = await decisions.findByRequestId(id);
      if (statusOf(request, previous, decision.decidedAt) !== 'pending') {
        const code = previous ? 'already_decided' : 'request_expired';
        await record(principal, action, label, 'refused', code);
        throw new DomainError(code);
      }
      await record(principal, action, label, 'allowed', status);
      try {
        await decisions.add(decision);
      } catch (err) {
        await record(principal, action, label, 'failed', err.code ?? 'store_error');
        throw err;
      }
      return view(request);
    },

    async readAudit(principal) {
      await ensure(principal, ACTIONS.READ_AUDIT);
      return (await audit.list()).map((e) => ({ ...e, at: new Date(e.at).toISOString() }));
    },
  };
}
