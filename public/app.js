const $ = (id) => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text; // textContent only: no HTML injection
  if (className) node.className = className;
  return node;
}

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function showLogin(message = '') {
  $('portal').hidden = true;
  $('account').hidden = true;
  $('anonymous').hidden = false;
  notify(message);
}

async function api(path, body) {
  const res = await fetch(`/bff/api/${path}`, body && {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) showLogin('Your session has ended. Log in again.');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function render(isAdmin) {
  const [{ documents }, { requests }] = await Promise.all([api('documents'), api('requests')]);
  $('documents').replaceChildren(...documents.map((d) => {
    const li = el('li');
    li.append(el('span', `${d.id} · ${d.title}`), el('span', d.classification, `tag ${d.classification}`));
    return li;
  }));
  $('requests').replaceChildren(...requests.map((r) => {
    const li = el('li');
    const text = el('span', `#${r.id} ${r.title} (${r.requester})`);
    if (r.expiresAt && r.status !== 'expired') {
      const what = r.status === 'approved' ? 'Access ends' : 'Lapses';
      text.append(el('small', `${what} ${new Date(r.expiresAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`));
    }
    li.append(text, el('span', r.status, `tag ${r.status}`));
    if (isAdmin && r.status === 'pending') {
      const actions = el('span', '', 'actions');
      for (const [label, status] of [['Approve', 'approved'], ['Reject', 'rejected']]) {
        const button = el('button', label, status === 'rejected' ? 'secondary' : '');
        button.addEventListener('click', () => act(isAdmin, `requests/${r.id}/decision`, { status }));
        actions.append(button);
      }
      li.append(actions);
    }
    return li;
  }));
  if (!requests.length) $('requests').append(el('li', 'No requests yet.'));
  if (isAdmin) await renderAudit();
}

async function renderAudit() {
  const { entries } = await api('audit');
  $('audit-card').hidden = false;
  $('audit').replaceChildren(...entries.slice(-10).reverse().map((e) => {
    const li = el('li');
    const what = [e.actor, e.action, e.resource, e.reason].filter(Boolean).join(' · ');
    li.append(el('span', what), el('span', e.outcome, `tag ${e.outcome}`));
    return li;
  }));
  if (!entries.length) $('audit').append(el('li', 'Nothing recorded yet.'));
}

async function act(isAdmin, path, body) {
  try {
    notify('');
    await api(path, body);
    await render(isAdmin);
    return true;
  } catch (err) {
    if (err.status !== 401) {
      await render(isAdmin).catch(() => {});
      notify(`Action failed: ${err.message}`);
    }
    return false;
  }
}

async function start() {
  const res = await fetch('/bff/api/me');
  if (res.status === 401) {
    const failed = new URLSearchParams(location.search).has('error');
    return showLogin(failed ? 'Login did not complete. Please try again.' : '');
  }
  $('account').hidden = false;
  if (res.status === 403) return notify('403: your account has no GatePass role.');
  if (!res.ok) return notify('The service is unavailable. Try again shortly.');
  const me = await res.json();
  const isAdmin = me.roles.includes('admin');
  $('who').textContent = `${me.username} · ${isAdmin ? 'admin' : 'reader'}`;
  $('requests-title').textContent = isAdmin ? 'All requests' : 'My requests';
  $('portal').hidden = false;
  $('new-request').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    if (await act(isAdmin, 'requests', { title: form.title.value })) form.reset();
  });
  await render(isAdmin);
}

start().catch(() => notify('The service is unavailable. Try again shortly.'));
