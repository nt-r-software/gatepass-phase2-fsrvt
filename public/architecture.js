const FLOWS = {
  Login: [
    [['Browser', 'Gateway', 'BFF'], 'The browser asks to log in. The backend creates state, nonce and a PKCE challenge.'],
    [['Browser', 'Keycloak'], 'Keycloak authenticates the demo user and returns a one-time code.'],
    [['BFF', 'Keycloak'], 'The backend swaps the code and verifier for tokens and keeps them server-side.'],
    [['Browser', 'BFF'], 'The browser receives only an opaque HttpOnly cookie.'],
  ],
  Request: [
    [['Browser', 'BFF', 'Gateway'], 'A same-origin POST is forwarded with the access token.'],
    [['API'], 'The API verifies signature, issuer, audience, expiry and token type.'],
    [['Policy'], 'The policy checks the role grants requests:submit.'],
    [['Audit', 'Store'], 'The action is recorded, then the pending request is stored. It lapses after 72 hours.'],
  ],
  Approval: [
    [['API', 'Policy'], 'Only an admin holds requests:decide, and never for their own request.'],
    [['Use case', 'Store'], 'The request must exist, be pending and not have expired.'],
    [['Audit'], 'The decision is recorded before it is applied.'],
    [['Store'], 'A separate decision record is added. A second one is refused. An approval lasts 8 hours.'],
  ],
  Denial: [
    [['API'], 'Missing or invalid token: 401. Signing keys unavailable: 503.'],
    [['Policy'], 'No explicit grant for the role and action means deny: 403.'],
    [['Audit'], 'The denial is recorded with its reason. If recording fails, the answer is still no.'],
  ],
  Failure: [
    [['API', 'Keycloak'], 'Keys cannot be fetched: 503, never allow.'],
    [['Audit'], 'The audit log fails: 503 and no state changes.'],
    [['Audit', 'Store'], 'The store fails after the audit entry: a second "failed" entry is appended.'],
    [['Store'], 'Restart: sessions, requests, decisions and audit are lost. Everything is in memory.'],
  ],
};
const ACTORS = ['Browser', 'Gateway', 'BFF', 'Keycloak', 'API', 'Policy', 'Use case', 'Audit', 'Store'];
const $ = (id) => document.getElementById(id);
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
let flow = 'Login';
let step = 0;

function render() {
  const steps = FLOWS[flow];
  const [active, detail] = steps[step];
  for (const tab of $('flows').children) tab.setAttribute('aria-selected', String(tab.textContent === flow));
  $('actors').replaceChildren(...ACTORS.map((name) => {
    const item = node('span', name);
    if (active.includes(name)) item.className = 'active';
    return item;
  }));
  $('detail').textContent = detail;
  $('position').textContent = `Step ${step + 1} of ${steps.length}`;
  $('previous').disabled = step === 0;
  $('next').disabled = step === steps.length - 1;
  $('steps').replaceChildren(...steps.map(([, text], i) => {
    const item = node('li', `${i + 1}. ${text}`);
    if (i === step) item.setAttribute('aria-current', 'step');
    return item;
  }));
}

$('flows').replaceChildren(...Object.keys(FLOWS).map((name) => {
  const tab = Object.assign(node('button', name), { type: 'button' });
  tab.setAttribute('role', 'tab');
  tab.addEventListener('click', () => { flow = name; step = 0; render(); });
  return tab;
}));
$('previous').addEventListener('click', () => { step -= 1; render(); });
$('next').addEventListener('click', () => { step += 1; render(); });
render();
