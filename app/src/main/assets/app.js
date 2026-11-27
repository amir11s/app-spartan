'use strict';
const $ = s => document.querySelector(s);
const STATES = { todo: 'انجام نشده', doing: 'در حال انجام', done: 'انجام شده' };
const MAX_FILE = 10 * 1024 * 1024;
const native = window.Android; // پل ارتباطی با اندروید (در مرورگر وجود ندارد)
let token = null, data = null, tab = 'todo', filter = 'all', timer = null, busy = false, seq = 0;

const store = {
  get() { try { return localStorage.getItem('server') || ''; } catch (e) { return ''; } },
  set(v) { try { localStorage.setItem('server', v); } catch (e) {} }
};
const serverUrl = () => store.get() || window.SERVER_URL || '';

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids.filter(k => k !== null && k !== false && k !== undefined));
  return n;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(t.timer); t.timer = setTimeout(() => t.hidden = true, 3500);
}

async function api(action, fields = {}) {
  const url = serverUrl();
  if (!url) throw new Error('آدرس سرور تنظیم نشده است');
  const body = new FormData();
  if (token) body.append('token', token);
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), fields.file ? 120000 : 20000);
  let json;
  try {
    const res = await fetch(url + '?action=' + action, { method: 'POST', body, signal: ctl.signal });
    json = await res.json();
  } catch (e) {
    throw new Error('ارتباط با سرور برقرار نشد');
  } finally { clearTimeout(to); }
  if (!json.ok) throw new Error(json.error || 'خطای سرور');
  return json;
}

// ---------- ورود و خروج ----------
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  btn.disabled = true; $('#loginError').textContent = '';
  try {
    token = null;
    const r = await api('login', { password: $('#password').value.trim() });
    token = r.token;
    if (native) native.setSession(serverUrl(), token, r.user.id);
    $('#password').value = '';
    $('#welcome').textContent = r.user.welcome;
    $('#roleTitle').textContent = 'پنل ' + r.user.title + ' • تیم اسپارتان‌ها';
    tab = 'todo'; filter = 'all'; data = null;
    $('#login').hidden = true; $('#panel').hidden = false;
    $('#list').replaceChildren(el('p', { className: 'empty', textContent: 'در حال دریافت…' }));
    $('#tabs').replaceChildren(); $('#filters').replaceChildren(); $('#add').hidden = true;
    await refresh();
    clearInterval(timer); timer = setInterval(refresh, 15000);
  } catch (err) { $('#loginError').textContent = err.message; }
  btn.disabled = false;
};
function leave() {
  token = null; data = null; clearInterval(timer);
  closeModal(); $('#panel').hidden = true; $('#login').hidden = false;
}
$('#logout').onclick = () => {
  if (!confirm('با خروج، اعلان‌ها هم قطع می‌شوند. خارج می‌شوید؟')) return;
  if (native) native.clearSession();
  leave();
};
$('#serverBtn').onclick = () => { $('#serverForm').hidden = !$('#serverForm').hidden; $('#serverUrl').value = serverUrl(); };
$('#serverForm').onsubmit = e => {
  e.preventDefault();
  store.set($('#serverUrl').value.trim()); $('#serverForm').hidden = true; toast('آدرس ذخیره شد');
};

async function refresh() {
  if (!token || busy) return;
  const mine = ++seq, t = token;
  try {
    const r = await api('list');
    if (mine !== seq || t !== token) return;
    data = r; $('#offline').hidden = true; render();
  } catch (err) {
    if (t !== token) return;
    if (err.message === 'دوباره وارد شوید') { leave(); $('#loginError').textContent = err.message; return; }
    $('#offline').textContent = err.message; $('#offline').hidden = false;
  }
}

async function send(action, fields) {
  if (busy) return false;
  busy = true; seq++;
  try {
    data = await api(action, fields); render();
    if (native) native.syncNow();
    return true;
  } catch (err) { toast(err.message); return false; }
  finally { busy = false; }
}

// ---------- نمایش ----------
const fmt = ts => new Date(ts * 1000).toLocaleString('fa-IR-u-ca-persian', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const userName = id => (data.users.find(u => u.id === id) || {}).name || id;

function remaining(ts) {
  const s = ts - Date.now() / 1000, fa = n => Math.floor(n).toLocaleString('fa-IR');
  if (s <= 0) return ['late', 'مهلت تمام شده'];
  const text = s >= 86400 ? fa(s / 86400) + ' روز مانده' : s >= 3600 ? fa(s / 3600) + ' ساعت مانده' : fa(Math.max(1, s / 60)) + ' دقیقه مانده';
  return [s <= 5 * 3600 ? 'soon' : '', text];
}

function render() {
  if (!data || !token) return;
  const master = data.me.role === 'master';
  $('#add').hidden = !master;
  const shown = t => t.assignees.filter(a => filter === 'all' || a.user === filter);
  const count = k => data.tasks.filter(t => shown(t).some(a => a.status === k)).length;
  $('#tabs').replaceChildren(...Object.entries(STATES).map(([k, v]) =>
    el('button', { className: k === tab ? 'on' : '', textContent: `${v} (${count(k).toLocaleString('fa-IR')})`, onclick: () => { tab = k; render(); } })));
  $('#filters').replaceChildren(...(master ? [{ id: 'all', name: 'همه' }, ...data.users] : []).map(u =>
    el('button', { className: u.id === filter ? 'on' : '', textContent: u.name, onclick: () => { filter = u.id; render(); } })));

  const tasks = data.tasks.filter(t => shown(t).some(a => a.status === tab)).sort((a, b) => a.deadline - b.deadline);
  $('#list').replaceChildren(...tasks.map(t => {
    const open = shown(t).some(a => a.status !== 'done');
    const [cls, left] = remaining(t.deadline);
    return el('article', { className: 'card ' + tab },
      el('h3', { textContent: t.title }),
      t.desc && el('p', { className: 'desc', textContent: t.desc }),
      el('p', { className: 'meta', textContent: 'ددلاین: ' + fmt(t.deadline) }),
      open && el('p', { className: 'meta ' + cls, textContent: left }),
      // اسکرام مستر وضعیت همه افراد تسک را می‌بیند
      ...shown(t).filter(a => master || a.status === tab).map(a => person(t, a, master)),
      master && el('div', { className: 'tools' },
        el('button', { className: 'ghost', textContent: 'ویرایش', onclick: () => taskForm(t) }),
        el('button', { className: 'ghost', textContent: 'حذف', onclick: () => confirm('این تسک حذف شود؟') && send('delete', { id: t.id }) })));
  }));
  if (!tasks.length) $('#list').append(el('p', { className: 'empty', textContent: 'تسکی در این بخش نیست ⚔️' }));
}

function person(t, a, master) {
  const states = el('div', { className: 'states' }, ...Object.entries(STATES).map(([k, v]) =>
    el('button', {
      className: k + (a.status === k ? ' on' : ''), textContent: v,
      onclick: () => {
        if (k === 'done' && a.status !== 'done') return doneForm(t, a);
        if (k !== a.status) send('status', { id: t.id, user: a.user, status: k });
      }
    })));
  return el('div', { className: 'person' },
    master && el('b', { textContent: userName(a.user) }),
    states,
    a.doneAt ? el('p', { className: 'meta' + (a.doneAt > t.deadline ? ' late' : ''), textContent: 'انجام شد: ' + fmt(a.doneAt) + (a.doneAt > t.deadline ? ' (با تأخیر)' : '') }) : null,
    a.note && el('p', { className: 'note', textContent: '📝 ' + a.note }),
    ...a.files.map(f => el('button', { className: 'file', textContent: '📎 ' + f.name + ' — دانلود', onclick: () => download(f.url) })),
    a.status === 'done' && el('button', { className: 'ghost', textContent: 'افزودن فایل یا توضیح', onclick: () => doneForm(t, a) }));
}

function download(path) {
  const url = serverUrl() + path;
  if (native) native.openUrl(url); else window.open(url);
}

// ---------- فرم‌ها ----------
function openModal(...kids) { $('#sheet').replaceChildren(...kids); $('#modal').hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#sheet').replaceChildren(); }
const cancelBtn = () => el('button', { type: 'button', className: 'ghost', textContent: 'انصراف', onclick: closeModal });

function doneForm(t, a) {
  const note = el('textarea', { rows: 3, placeholder: 'توضیح (اختیاری)', value: a.note });
  const file = el('input', { type: 'file' });
  const ok = el('button', { className: 'primary', textContent: 'ثبت به عنوان انجام شده' });
  const form = el('form', {}, note, el('label', { textContent: 'پیوست فایل یا عکس (اختیاری، حداکثر ۱۰ مگابایت)' }), file, ok, cancelBtn());
  form.onsubmit = async e => {
    e.preventDefault();
    const fields = { id: t.id, user: a.user, status: 'done', note: note.value };
    const f = file.files[0];
    if (f) { if (f.size > MAX_FILE) return toast('حجم فایل بیشتر از ۱۰ مگابایت است'); fields.file = f; }
    ok.disabled = true; ok.textContent = 'در حال ارسال…';
    if (await send('status', fields)) { closeModal(); toast('ثبت و برای اسکرام مستر ارسال شد'); }
    else { ok.disabled = false; ok.textContent = 'ثبت به عنوان انجام شده'; }
  };
  openModal(el('h3', { textContent: t.title }), form);
}

function taskForm(t) {
  const title = el('input', { placeholder: 'عنوان تسک', maxLength: 150, value: t ? t.title : '' });
  const desc = el('textarea', { rows: 3, placeholder: 'توضیحات', value: t ? t.desc : '' });
  const checks = data.users.map(u => el('input', { type: 'checkbox', value: u.id, checked: !!t && t.assignees.some(a => a.user === u.id) }));
  const boxes = el('div', { className: 'checks' }, ...data.users.map((u, i) => el('label', {}, checks[i], `${u.name} (${u.title})`)));

  // انتخاب تاریخ شمسی
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const initial = new Date(t ? t.deadline * 1000 : Date.now() + 86400000);
  const days = [];
  for (let i = 0; i < 366; i++) { const d = new Date(start); d.setDate(d.getDate() + i); days.push(d); }
  const initDay = new Date(initial); initDay.setHours(0, 0, 0, 0);
  if (initDay < start) days.unshift(initDay);
  const option = (value, text, selected) => el('option', { value, textContent: text, selected });
  const day = el('select', {}, ...days.map(d => option(d.getTime(),
    d.toLocaleDateString('fa-IR-u-ca-persian', { weekday: 'long', day: 'numeric', month: 'long' }), d.getTime() === initDay.getTime())));
  const num = n => n.toLocaleString('fa-IR', { minimumIntegerDigits: 2 });
  const hour = el('select', {}, ...Array.from({ length: 24 }, (_, h) => option(h, 'ساعت ' + num(h), h === initial.getHours())));
  const mins = [...new Set([0, 15, 30, 45, 59, t ? initial.getMinutes() : 0])].sort((a, b) => a - b);
  const minute = el('select', {}, ...mins.map(m => option(m, 'دقیقه ' + num(m), m === (t ? initial.getMinutes() : 0))));

  const ok = el('button', { className: 'primary', textContent: t ? 'ذخیره تغییرات' : 'ارسال تسک' });
  const form = el('form', {}, title, desc,
    el('label', { textContent: 'برای چه کسانی؟' }), boxes,
    el('label', { textContent: 'روز ددلاین' }), day,
    el('label', { textContent: 'زمان ددلاین' }), el('div', { className: 'row' }, hour, minute),
    ok, cancelBtn());
  form.onsubmit = async e => {
    e.preventDefault();
    const d = new Date(+day.value); d.setHours(+hour.value, +minute.value, 0, 0);
    const who = checks.filter(c => c.checked).map(c => c.value);
    if (!title.value.trim()) return toast('عنوان تسک را بنویسید');
    if (!who.length) return toast('حداقل یک نفر را انتخاب کنید');
    if (!t && d <= new Date()) return toast('ددلاین باید در آینده باشد');
    ok.disabled = true;
    const fields = { title: title.value, desc: desc.value, assignees: who.join(','), deadline: d.getTime() / 1000 };
    if (t) fields.id = t.id;
    if (await send(t ? 'edit' : 'create', fields)) { closeModal(); toast('انجام شد'); } else ok.disabled = false;
  };
  openModal(el('h3', { textContent: t ? 'ویرایش تسک' : 'تسک جدید' }), form);
}
$('#add').onclick = () => data && taskForm(null);

// دکمه برگشت گوشی
window.onBack = () => { if (!$('#modal').hidden) { closeModal(); return true; } return false; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
