const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const icon = (id) => `<svg><use href="#i-${id}"/></svg>`;

const state = {
  auth: false,
  client: load('client', null),
  pays: load('pays', []),
  data: {},
  clients: [],
  chooseClient: false,
  tab: load('tab', 'topup'),
  filter: 'all',
  shownBalance: null,
};
const ACTIVE = ['PENDING', 'CONFIRMING', 'REFUND_PENDING'];
const STATUS_RU = {
  PENDING: 'Ожидает оплаты', CONFIRMING: 'Подтверждается', COMPLETED: 'Выполнен',
  EXPIRED: 'Истёк', FAILED: 'Ошибка', REFUND_PENDING: 'Возврат…', REFUNDED: 'Возвращён',
};
const SEPOLIA_CHAIN_ID = 11155111;

/* ---------- UI helpers ---------- */

function toast(msg, type = 'err') {
  const ico = { ok: 'check', err: 'undo', info: 'eth' }[type];
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="t-ico">${icon(ico)}</span><span>${esc(msg)}</span>`;
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); el.addEventListener('animationend', () => el.remove()); }, 3500);
}

// Spinner on the button while the async action runs
const run = (fn) => async function (...a) {
  const btn = this instanceof HTMLButtonElement ? this : null;
  if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  try { await fn.apply(this, a); }
  catch (e) { toast(e.message, 'err'); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove('loading'); } }
};

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { toast('Не удалось скопировать'); return; }
  if (btn) {
    const old = btn.innerHTML;
    btn.classList.add('done'); btn.innerHTML = icon('check');
    setTimeout(() => { btn.classList.remove('done'); btn.innerHTML = old; }, 1400);
  }
  toast('Скопировано', 'ok');
}

function hue(str) {
  let h = 0;
  for (const ch of String(str)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}
function avatar(name, seed) {
  const h = hue(seed);
  const init = String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return `<div class="avatar" style="--h1:hsl(${h} 75% 58%);--h2:hsl(${(h + 50) % 360} 75% 52%)">${esc(init)}</div>`;
}

const short = (s, a = 6, b = 4) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s || '');

// "0.0123" → wei string (for EIP-681 wallet links)
function toWei(eth) {
  const [i, f = ''] = String(eth).split('.');
  try { return (BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18))).toString(); }
  catch { return '0'; }
}

function animateNumber(el, from, to) {
  const dec = Math.max(4, (String(to).split('.')[1] || '').length);
  const shown = Math.min(dec, 8);
  if (from === null || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = String(to);
    return;
  }
  const a = Number(from), b = Number(to), t0 = performance.now(), dur = 700;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = (a + (b - a) * e).toFixed(shown);
    if (k < 1) requestAnimationFrame(step);
    else el.textContent = String(to);
  };
  requestAnimationFrame(step);
}

function addRipple(e) {
  const btn = e.target.closest('.btn, .tab');
  if (!btn || btn.disabled) return;
  const r = btn.getBoundingClientRect(), d = Math.max(r.width, r.height);
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
  btn.append(s);
  s.addEventListener('animationend', () => s.remove());
}
document.addEventListener('pointerdown', addRipple);

/* ---------- Theme ---------- */

function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const dark = t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('#themeBtn').innerHTML = icon(dark ? 'sun' : 'moon');
}
$('#themeBtn').onclick = () => {
  const cur = document.documentElement.dataset.theme
    || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  save('theme', next); applyTheme(next);
};
applyTheme(load('theme', null));

/* ---------- API ---------- */

async function api(method, path, body) {
  const r = await fetch('/web' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && state.auth) { state.auth = false; showLogin(); }
  if (!r.ok) throw new Error(j.error?.message || 'Ошибка ' + r.status);
  return j;
}

/* ---------- Client ---------- */

function paymentStats() {
  const list = state.pays.map((id) => state.data[id]).filter(Boolean);
  const done = list.filter((p) => p.status === 'COMPLETED');
  const spent = done.filter((p) => p.purpose === 'PURCHASE').reduce((s, p) => s + Number(p.amount), 0);
  return { total: list.length, active: list.filter((p) => ACTIVE.includes(p.status)).length, spent };
}

function renderClient() {
  const c = state.client;
  const box = $('#clientBox');
  if (c) {
    const st = paymentStats();
    box.innerHTML = `
      <div class="client-top">
        ${avatar(c.name, c.id)}
        <div class="client-meta">
          <div class="client-name">${esc(c.name)}</div>
          <div class="client-email">${esc(c.email)}</div>
        </div>
        <div class="client-btns">
          <button class="btn ghost sm" id="refreshBal">${icon('refresh')}<span>Обновить</span></button>
          <button class="btn ghost sm" id="anotherClient">${icon('users')}<span>${state.chooseClient ? 'Скрыть' : 'Сменить'}</span></button>
        </div>
      </div>
      <div class="bal-label">Баланс</div>
      <div class="bal" id="bal"><span class="bal-num" id="balNum">${esc(c.balance)}</span><span class="bal-unit">ETH</span></div>
      <div class="id-row">id: ${esc(short(c.id, 8, 6))}
        <button class="icon-btn sm" id="copyId" aria-label="Скопировать id">${icon('copy')}</button></div>
      <div class="stats">
        <div class="stat"><b>${st.total}</b><span>платежей</span></div>
        <div class="stat"><b>${st.active}</b><span>в процессе</span></div>
        <div class="stat"><b>${+st.spent.toFixed(6)}</b><span>ETH потрачено</span></div>
      </div>
      <div class="choices" id="clientChoices"></div>`;
    const num = $('#balNum');
    if (state.shownBalance !== null && state.shownBalance !== c.balance) $('#bal').classList.add('bump');
    animateNumber(num, state.shownBalance, c.balance);
    state.shownBalance = c.balance;
    $('#refreshBal').onclick = run(refreshClient);
    $('#copyId').onclick = function () { copy(c.id, this); };
  } else {
    box.innerHTML = `
      <div class="empty-client">
        <h2>Создайте клиента</h2>
        <p class="mu">Клиент нужен, чтобы пополнять баланс и проводить платежи.</p>
        <form id="clientForm" class="form-grid">
          <div><label for="cName">Имя</label><input id="cName" placeholder="Иван Петров" required></div>
          <div><label for="cMail">Email</label><input id="cMail" type="email" placeholder="ivan@example.com" required></div>
        </form>
        <div class="form-btns">
          <button class="btn primary" id="createClient" form="clientForm" type="submit">${icon('plus')}<span>Создать клиента</span></button>
          <button class="btn ghost" id="anotherClient">${icon('users')}<span>${state.chooseClient ? 'Скрыть список' : 'Выбрать существующего'}</span></button>
        </div>
      </div>
      <div class="choices" id="clientChoices"></div>`;
    $('#clientForm').onsubmit = (e) => e.preventDefault();
    $('#createClient').onclick = run(async function (e) {
      e?.preventDefault();
      const form = $('#clientForm');
      if (!form.reportValidity()) return;
      state.client = await api('POST', '/clients', { name: $('#cName').value.trim(), email: $('#cMail').value.trim() });
      save('client', state.client); state.chooseClient = false; state.shownBalance = null;
      renderClient();
      toast('Клиент создан', 'ok');
    });
  }
  $('#anotherClient').onclick = run(toggleClientChoices);
  renderClientChoices();
}

async function toggleClientChoices() {
  if (state.chooseClient) { state.chooseClient = false; renderClient(); return; }
  state.clients = await api('GET', '/clients');
  state.chooseClient = true;
  renderClient();
}

function renderClientChoices() {
  const box = $('#clientChoices');
  if (!state.chooseClient) { box.innerHTML = ''; return; }
  if (!state.clients.length) { box.innerHTML = '<p class="mu">Клиентов пока нет.</p>'; return; }
  box.innerHTML = state.clients.map((cl, i) => `
    <button class="choice" data-client="${esc(cl.id)}" style="animation-delay:${i * 35}ms">
      ${avatar(cl.name, cl.id)}
      <div class="grow"><div>${esc(cl.name)}</div><div class="mu">${esc(cl.email)}</div></div>
      <b>${esc(cl.balance)} ETH</b>
    </button>`).join('');
  $$('[data-client]', box).forEach((b) => { b.onclick = run(() => selectClient(b.dataset.client)); });
}

async function selectClient(id) {
  state.client = await api('GET', '/clients/' + id);
  state.pays = []; state.data = {}; state.chooseClient = false; state.shownBalance = null;
  save('client', state.client); save('pays', state.pays);
  renderClient(); renderList();
  toast(`Выбран клиент ${state.client.name}`, 'info');
}

async function refreshClient() {
  if (!state.client) return;
  state.client = await api('GET', '/clients/' + state.client.id);
  save('client', state.client); renderClient();
}

/* ---------- Action tabs ---------- */

const TABS = {
  topup: {
    desc: 'Получите уникальный адрес и отправьте на него ETH — сумма зачислится на баланс клиента.',
    chips: ['0.005', '0.01', '0.05', '0.1'], def: '0.01', btn: 'Получить адрес', ico: 'plus',
  },
  balance: {
    desc: 'Мгновенная оплата с внутреннего баланса клиента. Подходит для повторных платежей.',
    chips: ['0.001', '0.002', '0.005', '0.01'], def: '0.002', btn: 'Оплатить с баланса', ico: 'wallet',
  },
  crypto: {
    desc: 'Прямая оплата: клиент отправляет ETH на одноразовый адрес, статус обновится автоматически.',
    chips: ['0.001', '0.005', '0.01', '0.02'], def: '0.005', btn: 'Получить адрес', ico: 'send',
  },
};
const amounts = load('amounts', {});

function setTab(name, animate = true) {
  if (!TABS[name]) name = 'topup';
  state.tab = name; save('tab', name);
  const t = TABS[name];
  $$('.tab').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on); b.setAttribute('aria-selected', on);
  });
  moveInk();
  $('#actionDesc').textContent = t.desc;
  $('#amount').value = amounts[name] ?? t.def;
  $('#actionBtn').innerHTML = `${icon(t.ico)}<span>${t.btn}</span>`;
  $('#chips').innerHTML = t.chips.map((v) => `<button type="button" class="chip" data-amt="${v}">${v}</button>`).join('');
  syncChips(); validateAmount();
  if (animate) {
    const p = $('#actionForm');
    p.classList.remove('swap'); void p.offsetWidth; p.classList.add('swap');
  }
}

function moveInk() {
  const active = $('.tab.active'), ink = $('.tab-ink');
  if (!active || !ink) return;
  ink.style.width = active.offsetWidth + 'px';
  ink.style.transform = `translateX(${active.offsetLeft - 6}px)`;
}
window.addEventListener('resize', moveInk);

function syncChips() {
  const v = amt();
  $$('#chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.amt === v));
}

function validateAmount() {
  const v = amt(), input = $('#amount'), hint = $('#amountHint');
  const ok = /^\d+(\.\d{1,18})?$/.test(v) && Number(v) > 0;
  input.classList.toggle('invalid', v !== '' && !ok);
  let msg = ok ? '' : v === '' ? 'Введите сумму' : 'Некорректная сумма';
  hint.classList.toggle('err', !ok && v !== '');
  if (ok && state.tab === 'balance' && state.client && Number(v) > Number(state.client.balance)) {
    msg = `Недостаточно средств: на балансе ${state.client.balance} ETH`;
    hint.classList.add('err');
  }
  hint.textContent = msg;
  return ok;
}

$$('.tab').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
$('#chips').addEventListener('click', (e) => {
  const c = e.target.closest('[data-amt]');
  if (!c) return;
  $('#amount').value = c.dataset.amt;
  $('#amount').dispatchEvent(new Event('input'));
});
$('#amount').addEventListener('input', () => {
  amounts[state.tab] = $('#amount').value; save('amounts', amounts);
  syncChips(); validateAmount();
});

const needClient = () => { if (!state.client) throw new Error('Сначала создайте клиента'); };
const amt = () => $('#amount').value.trim().replace(',', '.');
const newKey = () => crypto.randomUUID();

$('#actionForm').onsubmit = (e) => e.preventDefault();
$('#actionBtn').onclick = run(async function (e) {
  e?.preventDefault();
  needClient();
  if (!validateAmount()) { $('#amount').focus(); throw new Error($('#amountHint').textContent || 'Некорректная сумма'); }
  const amount = amt();
  if (state.tab === 'topup') {
    addPayment(await api('POST', `/clients/${state.client.id}/topups`, { amount, idempotency_key: newKey() }));
    toast('Адрес для пополнения создан', 'info');
  } else if (state.tab === 'balance') {
    addPayment(await api('POST', '/payments', { client_id: state.client.id, amount, method: 'BALANCE', idempotency_key: newKey() }));
    await refreshClient();
    toast(`Оплачено ${amount} ETH с баланса`, 'ok');
  } else {
    addPayment(await api('POST', '/payments', { client_id: state.client.id, amount, method: 'CRYPTO', idempotency_key: newKey() }));
    toast('Адрес для оплаты создан', 'info');
  }
});

/* ---------- Payments ---------- */

function kindOf(p) {
  if (p.purpose === 'TOPUP') return { title: 'Пополнение', cls: 'topup', ico: 'plus' };
  if (p.method === 'BALANCE') return { title: 'Оплата с баланса', cls: 'balance', ico: 'wallet' };
  return { title: 'Оплата криптой', cls: 'crypto', ico: 'send' };
}

function steps(p) {
  const refundFlow = ['REFUND_PENDING', 'REFUNDED'].includes(p.status);
  const names = refundFlow
    ? [['COMPLETED', 'Оплачен'], ['REFUND_PENDING', 'Возврат'], ['REFUNDED', 'Возвращён']]
    : p.method === 'BALANCE' && p.purpose === 'PURCHASE'
      ? null
      : [['PENDING', 'Ожидание'], ['CONFIRMING', 'Подтверждение'], ['COMPLETED', 'Готово']];
  if (!names) return '';
  const failed = ['EXPIRED', 'FAILED'].includes(p.status);
  const failIdx = p.status === 'EXPIRED' ? 0 : 1;
  const idx = failed ? failIdx : names.findIndex(([s]) => s === p.status);
  const final = !failed && idx === names.length - 1;
  return `<div class="steps">${names.map(([, label], i) => {
    let cls = '', inner = '';
    if (failed && i === idx) { cls = 'fail'; }
    else if (i < idx || (final && i === idx)) { cls = 'done'; inner = icon('check'); }
    else if (i === idx) cls = 'cur';
    const bar = i < names.length - 1 ? `<span class="bar ${i < idx || final ? 'done' : ''}"></span>` : '';
    return `<span class="step ${cls}"><i>${inner}</i><span>${label}</span></span>${bar}`;
  }).join('')}</div>`;
}

function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d) ? '' : d.toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function timerText(exp) {
  const ms = new Date(exp) - Date.now();
  if (!(ms > 0)) return { txt: 'истекает', low: true };
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  return { txt: `${m}:${String(s).padStart(2, '0')}`, low: ms < 120000 };
}

function payHtml(id, i) {
  const p = state.data[id];
  if (!p) return `<div class="skeleton"></div>`;
  const k = kindOf(p);
  const showAddr = p.method === 'CRYPTO' && p.status === 'PENDING' && p.address;
  const canRefund = p.purpose === 'PURCHASE' && p.status === 'COMPLETED';
  const live = ACTIVE.includes(p.status);
  const t = showAddr && p.expires_at ? timerText(p.expires_at) : null;
  const walletLink = showAddr ? `ethereum:${p.address}@${SEPOLIA_CHAIN_ID}?value=${toWei(p.amount)}` : '';
  return `<div class="pay" data-id="${esc(p.id)}" style="animation-delay:${Math.min(i, 8) * 40}ms">
    <div class="pay-ico ${k.cls}">${icon(k.ico)}</div>
    <div class="pay-body">
      <div class="pay-top">
        <span class="pay-title">${k.title} · <span class="pay-amt">${esc(p.amount)} ETH</span></span>
        <span class="badge ${esc(p.status)} ${live ? 'live' : ''}">${esc(STATUS_RU[p.status] || p.status)}</span>
      </div>
      <div class="pay-sub"><span class="mono">${esc(short(p.id, 8, 4))}</span>${p.created_at ? `<span>· ${esc(fmtDate(p.created_at))}</span>` : ''}</div>
      ${steps(p)}
      ${showAddr ? `<div class="addr-box">
          <p class="hint">Отправьте ровно <b>${esc(p.amount)} ETH</b> (Sepolia) на адрес:</p>
          <div class="addr-line"><span class="addr">${esc(p.address)}</span>
            <button class="icon-btn sm" data-copy="${esc(p.address)}" aria-label="Скопировать адрес">${icon('copy')}</button></div>
          <div class="addr-actions">
            <a class="btn ghost sm" href="${esc(walletLink)}">${icon('wallet')}<span>Открыть в кошельке</span></a>
            <a class="btn ghost sm" href="https://sepolia.etherscan.io/address/${esc(p.address)}" target="_blank" rel="noopener">${icon('link')}<span>Etherscan</span></a>
            ${t ? `<span class="timer ${t.low ? 'low' : ''}" data-exp="${esc(p.expires_at)}">${icon('clock')}<span>${t.txt}</span></span>` : ''}
          </div>
        </div>` : ''}
      ${p.refund_tx_hash ? `<div class="addr-box">
          <p class="hint">Транзакция возврата</p>
          <div class="addr-line"><span class="addr">${esc(p.refund_tx_hash)}</span>
            <button class="icon-btn sm" data-copy="${esc(p.refund_tx_hash)}" aria-label="Скопировать хеш">${icon('copy')}</button>
            <a class="icon-btn sm" href="https://sepolia.etherscan.io/tx/${esc(p.refund_tx_hash)}" target="_blank" rel="noopener" aria-label="Открыть в Etherscan">${icon('link')}</a></div>
        </div>` : ''}
      ${canRefund ? `<div class="pay-foot"><button class="btn ghost sm" data-refund="${esc(p.id)}">${icon('undo')}<span>Сделать возврат</span></button></div>` : ''}
    </div>
  </div>`;
}

function matchesFilter(id) {
  const p = state.data[id];
  if (state.filter === 'all' || !p) return state.filter === 'all';
  const active = ACTIVE.includes(p.status);
  return state.filter === 'active' ? active : !active;
}

function renderList(flashIds = []) {
  const box = $('#list');
  const known = state.pays.map((id) => state.data[id]).filter(Boolean);
  const nActive = known.filter((p) => ACTIVE.includes(p.status)).length;
  $('#cAll').textContent = state.pays.length;
  $('#cActive').textContent = nActive;
  $('#cDone').textContent = known.length - nActive;

  const ids = state.pays.filter(matchesFilter);
  if (!ids.length) {
    const msg = state.pays.length
      ? ['Ничего не найдено', 'В этой категории пока нет платежей.']
      : ['Платежей пока нет', 'Выберите действие выше, чтобы создать первый.'];
    box.innerHTML = `<div class="empty"><div class="empty-ico">${icon('inbox')}</div><b>${msg[0]}</b>${msg[1]}</div>`;
    return;
  }
  box.innerHTML = ids.map(payHtml).join('');
  flashIds.forEach((id) => box.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('flash'));
}

$('#list').addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) { copy(c.dataset.copy, c); return; }
  const r = e.target.closest('[data-refund]');
  if (r) openRefund(r.dataset.refund);
});

$('#filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.filter = b.dataset.filter;
  $$('#filters .chip').forEach((c) => c.classList.toggle('active', c === b));
  renderList();
});

// Live countdown for pending crypto addresses
setInterval(() => {
  $$('.timer[data-exp]').forEach((el) => {
    const t = timerText(el.dataset.exp);
    el.lastElementChild.textContent = t.txt;
    el.classList.toggle('low', t.low);
  });
}, 1000);

/* ---------- Refund dialog ---------- */

const dlg = $('#refundDlg');
let refundId = null;

function openRefund(id) {
  const p = state.data[id];
  if (!p) return;
  refundId = id;
  const isCrypto = p.method === 'CRYPTO';
  $('#refundInfo').textContent = isCrypto
    ? `Вернуть ${p.amount} ETH на внешний адрес.`
    : `Вернуть ${p.amount} ETH на баланс клиента.`;
  $('#refundAddrWrap').hidden = !isCrypto;
  $('#refundAddr').value = '';
  $('#refundAddr').classList.remove('invalid');
  $('#refundErr').textContent = '';
  dlg.showModal();
  if (isCrypto) $('#refundAddr').focus();
}

$('#refundCancel').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('#refundAddr').addEventListener('input', () => {
  $('#refundAddr').classList.remove('invalid'); $('#refundErr').textContent = '';
});

$('#refundForm').onsubmit = (e) => e.preventDefault();
$('#refundOk').onclick = run(async function (e) {
  e?.preventDefault();
  const id = refundId, p = state.data[id];
  if (!p) return;
  let body = {};
  if (p.method === 'CRYPTO') {
    const a = $('#refundAddr').value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
      $('#refundAddr').classList.add('invalid');
      $('#refundErr').textContent = 'Адрес должен начинаться с 0x и содержать 40 hex-символов';
      return;
    }
    body = { refund_address: a };
  }
  state.data[id] = await api('POST', `/payments/${id}/refund`, body);
  dlg.close();
  renderList([id]); refreshClient().catch(() => {});
  toast('Возврат выполнен', 'ok');
});

/* ---------- Polling ---------- */

async function refreshPayments() {
  const changed = [];
  for (const id of state.pays) {
    const old = state.data[id];
    if (old && !ACTIVE.includes(old.status)) continue;
    try {
      const p = await api('GET', '/payments/' + id);
      if (old && old.status !== p.status) {
        changed.push(id);
        if (p.status === 'COMPLETED') toast(`${kindOf(p).title}: ${p.amount} ETH получено`, 'ok');
        else if (p.status === 'CONFIRMING') toast('Транзакция найдена, ждём подтверждений', 'info');
      }
      const first = !old;
      state.data[id] = p;
      if (first) changed.push(null);
    } catch {}
  }
  if (changed.length) {
    renderList(changed.filter(Boolean));
    if (state.client) refreshClient().catch(() => {}); else renderClient();
  }
}

function addPayment(p) {
  state.data[p.id] = p;
  if (!state.pays.includes(p.id)) state.pays.unshift(p.id);
  save('pays', state.pays);
  if (state.filter === 'done' && ACTIVE.includes(p.status)) {
    state.filter = 'all';
    $$('#filters .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  }
  renderList([p.id]); renderClient();
}

/* ---------- Auth ---------- */

function showLogin() {
  $('#loginScreen').hidden = false;
  $('main').hidden = true;
  setTimeout(() => $('#pw').focus(), 50);
}

function showApp() {
  $('#loginScreen').hidden = true;
  $('main').hidden = false;
  renderClient();
  setTab(state.tab, false);
  renderList();
  requestAnimationFrame(moveInk);
}

function afterAuth() {
  state.auth = true;
  showApp();
  refreshPayments();
  if (state.client) refreshClient().catch(() => {});
}

$('#loginForm').onsubmit = (e) => e.preventDefault();
$('#loginBtn').onclick = run(async function (e) {
  e?.preventDefault();
  try {
    await api('POST', '/login', { password: $('#pw').value });
  } catch (err) {
    const card = $('.login-card');
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    $('#pw').select();
    throw err;
  }
  $('#pw').value = '';
  afterAuth();
});

$('#pwToggle').onclick = () => {
  const pw = $('#pw'), show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  $('#pwToggle').setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
  $('#pwToggle').style.color = show ? 'var(--ac)' : '';
};

$('#logoutSite').onclick = run(async () => {
  await api('POST', '/logout');
  state.auth = false;
  showLogin();
});

try { localStorage.removeItem('key'); } catch {} // ключ в браузере больше не используется
showLogin();
api('GET', '/session').then(afterAuth).catch(() => {});
setInterval(() => { if (state.auth) refreshPayments(); }, 5000);
