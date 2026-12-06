// Entry point of the admin console: login, tabs and navigation between sections.
import { api, h, sections, state } from './lib.js';
import './status.js';
import './audit.js';
import './tools.js';

const $ = (sel) => document.querySelector(sel);

function showLogin() {
  state.csrf = null;
  $('#app').hidden = true;
  $('#login').hidden = false;
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#who').textContent = state.email;
  $('#tabs').replaceChildren(...sections.map((s) => h('button', { type: 'button', 'data-id': s.id, onclick: () => open(s.id) }, s.title)));
  open(state.section ?? sections[0]?.id);
}

async function open(id) {
  const section = sections.find((s) => s.id === id);
  if (!section) return;
  state.section = id;
  for (const b of document.querySelectorAll('#tabs button')) {
    if (b.dataset.id === id) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const view = $('#view');
  view.replaceChildren(h('p', { class: 'muted' }, 'Cargando…'));
  try {
    const content = h('div');
    await section.render(content);
    view.replaceChildren(content);
  } catch (err) {
    view.replaceChildren(h('p', { class: 'error' }, err.message));
  }
}

state.onUnauthorized = showLogin;

// 'totp': one step with the authenticator code. 'email': password first, then the code that arrives by email.
const login = { mode: 'totp', challenge: null };

function setStep(step) {
  const waitingCode = step === 'code';
  $('#code-field').hidden = login.mode === 'email' && !waitingCode;
  $('#code-hint').hidden = !waitingCode;
  $('#code-field input').required = !$('#code-field').hidden;
  for (const name of ['email', 'password']) $(`#login-form [name=${name}]`).readOnly = waitingCode;
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    if (login.mode === 'email' && !login.challenge) {
      login.challenge = (await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } })).challenge;
      setStep('code');
      return;
    }
    const out = login.mode === 'email'
      ? await api('/login/verify', { method: 'POST', body: { challenge: login.challenge, code: f.get('code') } })
      : await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password'), code: f.get('code') } });
    login.challenge = null;
    setStep('start');
    e.target.reset();
    state.csrf = out.csrf;
    state.email = out.email;
    showApp();
  } catch (err) {
    // A wrong code in email mode starts again: the challenge may be spent.
    if (login.challenge) {
      login.challenge = null;
      setStep('start');
    }
    $('#login-error').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

login.mode = (await api('/mode').catch(() => ({}))).secondFactor ?? 'totp';
setStep('start');

try {
  const me = await api('/me');
  state.csrf = me.csrf;
  state.email = me.email;
  showApp();
} catch {
  showLogin();
}
