// In-memory demo adapters: everything resets on restart.
import { DomainError } from '../domain/errors.js';

export function createRequestRepository({ limit = 200 } = {}) {
  const items = new Map();
  let nextId = 1;
  return {
    async add(request) {
      if (items.size >= limit) throw new DomainError('demo_store_full');
      const stored = Object.freeze({ ...request, id: nextId++ });
      items.set(stored.id, stored);
      return stored;
    },
    async findById(id) { return items.get(id); },
    async list() { return [...items.values()]; },
  };
}

export function createDecisionRepository() {
  const byRequest = new Map();
  return {
    async add(decision) {
      // No await between check and write, so concurrent decisions cannot both win.
      if (byRequest.has(decision.requestId)) throw new DomainError('already_decided');
      const stored = Object.freeze({ ...decision });
      byRequest.set(stored.requestId, stored);
      return stored;
    },
    async findByRequestId(id) { return byRequest.get(id); },
  };
}

// Bounded so a demo cannot exhaust memory. A full log refuses writes rather than
// dropping old entries, which makes state changes fail closed.
export function createAuditLog({ limit = 1000 } = {}) {
  const entries = [];
  return {
    async append(entry) {
      // Denials may use only half, so probing cannot block legitimate changes.
      const full = entries.length >= limit
        || (entry.outcome === 'denied' && entries.filter((e) => e.outcome === 'denied').length >= limit / 2);
      if (full) throw new Error('audit log full');
      const stored = Object.freeze({ seq: entries.length + 1, ...entry });
      entries.push(stored);
      return stored;
    },
    async list() { return [...entries]; },
  };
}

export function createDocumentCatalog() {
  const documents = [
    { id: 'DOC-101', title: 'Visitor badge handbook', classification: 'general' },
    { id: 'DOC-102', title: 'Loading dock opening hours', classification: 'general' },
    { id: 'DOC-201', title: 'Master key register (fictional)', classification: 'restricted' },
  ];
  return { async list() { return documents.map((d) => ({ ...d })); } };
}
