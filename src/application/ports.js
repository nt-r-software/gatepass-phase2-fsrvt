// Driven ports. Adapters implement these; test/contract checks any implementation.
//
// RequestRepository:  add(request) -> stored request with numeric id
//                     findById(id) -> request | undefined
//                     list() -> request[]
// DecisionRepository: add(decision) -> decision; MUST reject a second decision for the
//                     same requestId with DomainError('already_decided'), atomically
//                     findByRequestId(id) -> decision | undefined
// AuditLog:           append({ at, actor, action, resource, outcome, reason }) -> entry with seq
//                     list() -> entry[] in append order (append-only: no update or delete)
// Clock:              () -> epoch milliseconds
// DocumentCatalog:    list() -> document[]
export {};
