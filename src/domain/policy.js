// Every authorization decision is made here. Anything not explicitly granted is denied.
export const ACTIONS = Object.freeze({
  VIEW_PROFILE: 'profile:view',
  LIST_DOCUMENTS: 'documents:list',
  READ_DOCUMENT: 'documents:read',
  LIST_REQUESTS: 'requests:list',
  READ_REQUEST: 'requests:read',
  SUBMIT_REQUEST: 'requests:submit',
  DECIDE_REQUEST: 'requests:decide',
  READ_AUDIT: 'audit:read',
});

const anyone = () => null;
const denyUnless = (predicate, reason) => (principal, resource) => (predicate(principal, resource) ? null : reason);

// A rule returns null to allow, or the reason for denying.
const READER = {
  [ACTIONS.VIEW_PROFILE]: anyone,
  [ACTIONS.LIST_DOCUMENTS]: anyone,
  [ACTIONS.READ_DOCUMENT]: denyUnless((p, doc) => doc?.classification === 'general', 'restricted_document'),
  [ACTIONS.LIST_REQUESTS]: anyone,
  [ACTIONS.READ_REQUEST]: denyUnless((p, request) => request?.ownerId === p.sub, 'not_owner'),
  [ACTIONS.SUBMIT_REQUEST]: anyone,
};

const ADMIN = {
  [ACTIONS.VIEW_PROFILE]: anyone,
  [ACTIONS.LIST_DOCUMENTS]: anyone,
  [ACTIONS.READ_DOCUMENT]: anyone,
  [ACTIONS.LIST_REQUESTS]: anyone,
  [ACTIONS.READ_REQUEST]: anyone,
  [ACTIONS.SUBMIT_REQUEST]: anyone,
  // Maker-checker: nobody approves their own request.
  [ACTIONS.DECIDE_REQUEST]: denyUnless((p, request) => request?.ownerId !== p.sub, 'own_request'),
  [ACTIONS.READ_AUDIT]: anyone,
};

const GRANTS = new Map([['reader', READER], ['admin', ADMIN]]);

export function authorize(principal, action, resource) {
  let reason = 'no_grant';
  if (typeof principal?.sub === 'string' && principal.sub && Array.isArray(principal.roles)) {
    for (const role of principal.roles) {
      const grants = GRANTS.get(role);
      if (!grants || !Object.hasOwn(grants, action)) continue;
      const denial = grants[action](principal, resource);
      if (denial === null) return { allowed: true, reason: null };
      reason = denial;
    }
  }
  return { allowed: false, reason };
}
