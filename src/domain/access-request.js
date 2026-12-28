// A request (what was asked) and a decision (what was answered) are separate, immutable records.
// The status is derived from both and the current time, so nothing has to run for it to expire.
import { DomainError } from './errors.js';

export const REQUEST_TTL = 72 * 60 * 60_000; // a request nobody answers lapses
export const GRANT_TTL = 8 * 60 * 60_000; // an approval does not last forever

export function newRequest({ title, requester, ownerId }, now) {
  if (typeof title !== 'string' || title.trim().length < 3 || title.trim().length > 120) {
    throw new DomainError('invalid_title');
  }
  return { ownerId, requester, title: title.trim(), createdAt: now, expiresAt: now + REQUEST_TTL };
}

export function newDecision({ requestId, outcome, decidedBy }, now) {
  if (outcome !== 'approved' && outcome !== 'rejected') throw new DomainError('invalid_status');
  return { requestId, outcome, decidedBy, decidedAt: now, expiresAt: outcome === 'approved' ? now + GRANT_TTL : null };
}

export function statusOf(request, decision, now) {
  if (!decision) return now < request.expiresAt ? 'pending' : 'expired';
  if (decision.outcome === 'approved' && now >= decision.expiresAt) return 'expired';
  return decision.outcome;
}
