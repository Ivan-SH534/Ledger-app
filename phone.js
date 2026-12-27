'use strict';
/* 手機 App 模式
   放在 HTTPS 網站（例如 GitHub Pages）、從 iPhone Safari「加入主畫面」後使用。
   記錄存在這支手機（離線也能記），定期到電腦的同步頁合併，電腦就是備份。
   電腦版（http）不會進入這個模式；在電腦網址後加 ?phone 可以試用（試用資料存在電腦的瀏覽器）。
   這個檔案在 app.js 之前載入，只宣告東西；用到的 h、toast、openSheet 等在 app.js。 */
const PHONE = location.protocol === 'https:' || new URLSearchParams(location.search).has('phone');
const APP_VERSION = '2026.12.27.3';
const APP_NAME = '記帳小本本';  // 手機 App 的名稱（主畫面名稱在 index.html 和 manifest.webmanifest）
const SYNC_MARK = '家庭記帳同步資料';
const FIELDS = ['date', 'kind', 'category', 'item', 'amount', 'qty', 'merchant', 'note', 'invoice_no'];
const UID_OK = /^[0-9A-Za-z-]{8,64}$/;

/* ---------- 手機上的資料 ----------
   每筆：FIELDS + uid（跨裝置不變的編號）、created（排序用）、updated（最後修改，毫秒）、
   deleted（刪除標記，同步時電腦才知道要一起刪）、dirty（改過但還沒確認同步到電腦） */
const Local = {
  KEY: 'ledger.tx.v1', META: 'ledger.meta.v1', GROUPS: 'ledger.groups.v1',
  PREFS: 'ledger.shops.v1',  // 店家釘選/隱藏：{店名: {state: 'pin'|'hide'|'', updated, dirty}}
  groups: null,
  read(key, fallback) {
    const s = localStorage.getItem(key);
    if (s == null) return fallback;
    try { return JSON.parse(s); }
    catch { throw new Error('手機上的記帳資料讀取失敗，請先不要再新增，並把這個狀況告訴管理的人'); }
  },
  write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { throw new Error('手機儲存空間不足，這筆沒有存到'); }
  },
  rows() { return this.read(this.KEY, []); },
  save(rows) { this.write(this.KEY, rows); },
  meta() { return this.read(this.META, {}); },
  setMeta(patch) { this.write(this.META, { ...this.meta(), ...patch }); },
  prefs() { return this.read(this.PREFS, {}); },
  savePrefs(prefs) { this.write(this.PREFS, prefs); },
  // 還沒同步到電腦的項目：記錄 + 店家設定
  pending() { return this.rows().filter(r => r.dirty).length + Object.values(this.prefs()).filter(p => p.dirty).length; },

  async loadGroups() {
    if (this.groups) return this.groups;
    try {
      const res = await fetch('groups.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error();
      this.groups = await res.json();
      this.write(this.GROUPS, this.groups);  // 留一份，離線也能用
    } catch {
      this.groups = this.read(this.GROUPS, null);
      if (!this.groups) throw new Error('第一次開啟需要連上網路');
    }
    return this.groups;
  },

  // 模擬電腦版的 /api/...，app.js 的畫面因此不用分兩套
  async api(path, opts = {}) {
    const method = opts.method || 'GET', body = opts.body ? JSON.parse(opts.body) : {};
    const groups = await this.loadGroups();
    if (method === 'GET' && path === '/api/data') {
      const transactions = this.rows().filter(r => !r.deleted)
        .sort((a, b) => b.date.localeCompare(a.date) || (b.created || 0) - (a.created || 0))
        .map(r => ({ id: r.uid, ...pickFields(r) }));
      const shopPrefs = Object.fromEntries(Object.entries(this.prefs()).filter(([, p]) => p.state).map(([n, p]) => [n, p.state]));
      return { groups, transactions, shopPrefs, aiReady: false, lan: false, local: false, phone: true };
    }
    const rows = this.rows(), stamp = Date.now();
    if (method === 'POST' && path === '/api/shop-pref') {
      if (!['pin', 'hide', ''].includes(body.state)) throw new Error('設定不正確');
      const prefs = this.prefs();
      prefs[cleanShop(body.name)] = { state: body.state, updated: stamp, dirty: 1 };
      this.savePrefs(prefs);
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/shop-rename') {
      const from = cleanShop(body.from), to = cleanShop(body.to);
      if (from === to) return { ok: true, count: 0 };
      let count = 0;
      for (const r of rows) {
        if (r.deleted || (r.merchant || '').trim() !== from) continue;
        Object.assign(r, { merchant: to, updated: stamp, dirty: 1 });
        count++;
      }
      const prefs = this.prefs();
      if (prefs[from]?.state) {  // 設定跟著搬到新名稱
        if (!prefs[to]?.state) prefs[to] = { state: prefs[from].state, updated: stamp, dirty: 1 };
        prefs[from] = { state: '', updated: stamp, dirty: 1 };
      }
      this.save(rows);
      this.savePrefs(prefs);
      return { ok: true, count };
    }
    if (method === 'POST' && path === '/api/tx') {
      if (!Array.isArray(body.rows) || !body.rows.length) throw new Error('沒有可儲存的記錄');
      const add = body.rows.map(r => cleanTx(r, groups));
      const used = new Set(rows.filter(r => !r.deleted && r.invoice_no).map(r => r.invoice_no));
      if (body.allowDuplicate !== true && add.some(t => t.invoice_no && used.has(t.invoice_no)))
        throw Object.assign(new Error('這張發票已經記過了'), { status: 409 });
      add.forEach((t, i) => rows.push({ ...t, uid: newUid(), created: stamp + i, updated: stamp, deleted: 0, dirty: 1 }));
      this.save(rows);
      return { ok: true };
    }
    const hit = path.match(/^\/api\/tx\/([0-9A-Za-z-]+)$/);
    if (hit && (method === 'PUT' || method === 'DELETE')) {
      const row = rows.find(r => r.uid === hit[1] && !r.deleted);
      if (!row) throw Object.assign(new Error('找不到這筆記錄'), { status: 404 });
      if (method === 'PUT') Object.assign(row, cleanTx(body, groups));
      else row.deleted = 1;
      row.updated = stamp; row.dirty = 1;
      this.save(rows);
      return { ok: true };
    }
    throw new Error('手機 App 沒有這個功能');
  },
};

const pickFields = r => Object.fromEntries(FIELDS.map(k => [k, r[k]]));

function cleanShop(value) {
  const name = String(value ?? '').trim().slice(0, 500);
  if (!name) throw new Error('請輸入店家名稱');
  return name;
}

function newUid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  const x = [...b].map(n => n.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// 與電腦版 ledger_app.clean_tx 相同的檢查
function cleanTx(raw, groups) {
  const kindOf = {};
  for (const g of groups) for (const [name] of g.subs) kindOf[name] = g.kind;
  const tx = {};
  for (const k of ['date', 'category', 'item', 'merchant', 'note', 'invoice_no']) tx[k] = String(raw[k] ?? '').trim().slice(0, 500);
  const d = new Date(tx.date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.date) || isNaN(d) || d.toISOString().slice(0, 10) !== tx.date) throw new Error('日期格式不正確');
  if (!tx.category) throw new Error('請選擇分類');
  tx.kind = raw.kind === 'income' ? 'income' : 'expense';
  if ((kindOf[tx.category] ?? tx.kind) !== tx.kind) throw new Error('分類與收支類型不符');
  for (const [key, label, def] of [['amount', '金額', null], ['qty', '數量', 1]]) {
    const v = raw[key] === '' || raw[key] == null ? def : raw[key];
    const n = v == null || typeof v === 'boolean' || (typeof v === 'string' && !v.trim()) ? NaN : Number(v);
    if (!Number.isFinite(n)) throw new Error(`${label}請輸入數字`);
    if (n <= 0) throw new Error(`${label}必須大於 0`);
    tx[key] = n;
  }
  return tx;
}

/* ---------- 同步 ----------
   1. 手機「複製手機資料」：全部記錄（含刪除標記）複製到剪貼簿
   2. 電腦同步頁貼上：電腦以修改時間較新的為準合併，回傳合併後的完整資料
   3. 手機「貼上並匯入」：同樣以較新的為準合併；回傳資料裡的 ack 確認哪些已經送到電腦 */
function syncText() {
  const tx = Local.rows().map(r => ({ uid: r.uid, ...pickFields(r), created: r.created || 0, updated: r.updated, deleted: r.deleted ? 1 : 0 }));
  const prefs = Object.entries(Local.prefs()).map(([name, p]) => ({ name, state: p.state, updated: p.updated }));
  return SYNC_MARK + '\n' + JSON.stringify({ v: 1, from: 'phone', sent: Date.now(), tx, prefs });
}

async function importText(text, fromPc) {
  const start = text.indexOf('{');
  let data = null;
  try { if (start >= 0) data = JSON.parse(text.slice(start)); } catch { /* 下面統一處理 */ }
  if (!data || data.v !== 1 || !Array.isArray(data.tx)) throw new Error('這不是家庭記帳的同步資料或備份檔');
  if (fromPc && data.from !== 'pc') throw new Error('這是手機自己複製出去的資料。請貼上電腦網頁上「複製回傳資料」的內容');
  const groups = await Local.loadGroups();
  const rows = Local.rows(), byUid = new Map(rows.map(r => [r.uid, r]));
  const c = { added: 0, updated: 0, deleted: 0, skipped: 0 };
  for (const raw of data.tx) {
    if (!raw || typeof raw.uid !== 'string' || !UID_OK.test(raw.uid) || !Number.isFinite(raw.updated)) { c.skipped++; continue; }
    const cur = byUid.get(raw.uid);
    if (cur && cur.updated >= raw.updated) continue;  // 手機上的一樣新或更新
    let tx;
    try { tx = cleanTx(raw, groups); } catch { c.skipped++; continue; }
    const row = {
      ...tx, uid: raw.uid, updated: raw.updated, deleted: raw.deleted ? 1 : 0, dirty: 0,
      created: cur ? cur.created : Number(raw.created) || Number(raw.n) || 0,
    };
    if (cur) {
      if (row.deleted) c.deleted += cur.deleted ? 0 : 1; else c.updated++;
      Object.assign(cur, row);
    } else {
      if (!row.deleted) c.added++;
      rows.push(row); byUid.set(row.uid, row);
    }
  }
  // 店家釘選/隱藏：每個店家各自以較新的設定為準
  const prefs = Local.prefs();
  for (const p of Array.isArray(data.prefs) ? data.prefs : []) {
    if (!p || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 500
      || !['pin', 'hide', ''].includes(p.state) || !Number.isFinite(p.updated)) continue;
    const name = p.name.trim();
    if ((prefs[name]?.updated ?? -1) < p.updated) prefs[name] = { state: p.state, updated: p.updated, dirty: 0 };
  }
  if (Number.isFinite(data.ack)) {
    for (const r of rows) if (r.dirty && r.updated <= data.ack) r.dirty = 0;
    for (const p of Object.values(prefs)) if (p.dirty && p.updated <= data.ack) p.dirty = 0;
  }
  Local.save(rows);
  Local.savePrefs(prefs);
  if (fromPc) Local.setMeta({ lastSync: Date.now() });
  return c;
}

const countText = c => `新增 ${c.added}、更新 ${c.updated}、刪除 ${c.deleted} 筆` + (c.skipped ? `，${c.skipped} 筆格式不對已略過` : '');

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 改用舊方法 */ }
  const ta = h('textarea', { readonly: true, style: 'position:fixed;top:0;left:0;opacity:0' });
  ta.value = text;
  (sheet.open ? sheet : document.body).append(ta);  // 對話框開著時，外面的元素無法選取
  ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

// iPhone：跳出分享選單，可選「儲存到檔案」；不支援時改成下載
async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  (sheet.open ? sheet : document.body).append(a);
  a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// 與電腦版匯出的 CSV 欄位相同
function csvText(list) {
  const cell = v => {
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;  // 避免 Excel 把文字當公式
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['日期', '收支', '分類', '品項', '金額', '數量', '店家', '備註', '發票號碼'];
  const body = [...list].reverse().map(t => FIELDS.map(k => k === 'kind' ? (t.kind === 'income' ? '收入' : '支出') : t[k]));
  return '\ufeff' + [head, ...body].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

function fmtTime(ms) {
  const d = new Date(ms), y = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : '';
  return `${y}${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------- 畫面 ---------- */
function syncSheet() {
  const lastSync = Local.meta().lastSync, pending = Local.pending();
  const box = h('textarea', { class: 'paste', rows: 3, placeholder: '在這裡長按，選「貼上」', 'aria-label': '電腦回傳資料', autocomplete: 'off', spellcheck: 'false' });
  const copy = h('button', {
    class: 'primary', onclick: async () => {
      const ok = await copyText(syncText());
      toast(ok ? '已複製，接著用相機掃電腦上的 QR Code' : '無法複製，請改用「更多」頁的「儲存備份檔」');
    },
  }, '複製手機資料');
  const go = h('button', {
    class: 'primary', onclick: async () => {
      let text = box.value.trim();
      if (!text && navigator.clipboard?.readText) {
        try { text = (await navigator.clipboard.readText()).trim(); } catch { /* 使用者沒允許貼上 */ }
      }
      if (!text) return toast('請先在上方長按，貼上電腦的回傳資料');
      go.disabled = true;
      try {
        const c = await importText(text, true);
        sheet.close();
        toast('同步完成：' + countText(c));
        await reload();
      } catch (e) { go.disabled = false; toast(e.message); }
    },
  }, '貼上並匯入');
  openSheet('同步到電腦',
    h('p', { class: 'muted' }, pending ? `有 ${pending} 項變更還沒同步到電腦。` : '手機上的記錄都已同步。',
      lastSync ? `上次同步：${fmtTime(lastSync)}` : ''),
    h('ol', { class: 'steps' },
      h('li', {}, h('b', {}, '複製手機資料'), copy),
      h('li', {}, h('b', {}, '掃電腦上的 QR Code'),
        h('p', { class: 'muted small' }, '電腦點「家庭記帳（手機連線）」捷徑，到「更多」頁，用 iPhone 相機掃「同步手機 App」的 QR Code。在打開的網頁長按貼上，按「送出」。')),
      h('li', {}, h('b', {}, '把電腦的回傳資料貼回來'),
        h('p', { class: 'muted small' }, '網頁上按「複製回傳資料」，回到這裡：'), box, go)));
}

function phoneMoreView() {
  const live = Local.rows().filter(r => !r.deleted).length, pending = Local.pending();
  const lastSync = Local.meta().lastSync;
  const restore = h('input', {
    type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true,
    onchange: async e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try { toast('已還原：' + countText(await importText(await file.text(), false))); await reload(); }
      catch (err) { toast(err.message); }
    },
  });
  return [
    h('header', { class: 'top' }, h('span'), h('h1', {}, '更多'), h('span')),
    h('div', { class: 'panel' }, h('h2', {}, '同步到電腦'),
      h('p', { class: 'muted' }, `手機上共 ${live} 筆，${pending ? `${pending} 項變更還沒同步` : '都已同步'}。`),
      h('p', { class: 'muted' }, lastSync ? `上次同步：${fmtTime(lastSync)}` : '還沒有同步過。'),
      h('div', { class: 'stack' }, h('button', { class: 'primary', onclick: syncSheet }, '開始同步'))),
    shopPanel(),
    h('div', { class: 'panel' }, h('h2', {}, '備份與匯出'),
      h('p', { class: 'muted' }, '備份檔可以存到「檔案」App，換手機或資料不見時用來還原。還原只會補上和更新，不會刪掉手機上較新的記錄。'),
      h('div', { class: 'stack' },
        h('button', { class: 'ghost', onclick: () => saveFile(`${APP_NAME}備份_${TODAY}.json`, syncText(), 'application/json') }, '儲存備份檔'),
        h('button', { class: 'ghost', onclick: () => restore.click() }, '從備份檔還原'),
        h('button', { class: 'ghost', onclick: () => saveFile(`${APP_NAME}_${TODAY}.csv`, csvText(db.transactions), 'text/csv') }, '匯出 CSV（Excel 可開）'),
        restore)),
    h('div', { class: 'panel' }, h('h2', {}, '請注意'),
      h('ul', { class: 'muted' },
        h('li', {}, '記錄只存在這支手機。刪除主畫面上的 App 圖示，資料會跟著被刪除。'),
        h('li', {}, '請定期同步，電腦上的資料就是你的備份。'),
        h('li', {}, '掃發票要用電腦版。'))),
    h('p', { class: 'small muted', style: 'text-align:center' }, `${APP_NAME} ${APP_VERSION}`),
  ];
}

function phoneBadge() {
  const btn = $('#scan'), n = Local.pending();
  let dot = btn.querySelector('.dot');
  btn.setAttribute('aria-label', n ? `同步，有 ${n} 項變更還沒同步` : '同步');
  if (!n) return dot?.remove();
  if (!dot) btn.append(dot = h('i', { class: 'dot', 'aria-hidden': true }));
  dot.textContent = n > 99 ? '99+' : n;
}

function phoneSetup() {
  document.title = APP_NAME;  // 電腦版的標題維持「家庭記帳」（電腦程式用它辨認視窗）
  $('#scan').replaceChildren(h('span', { 'aria-hidden': true }, '🔄'), '同步');
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.storage?.persist?.().catch(() => {});  // 請 iPhone 不要自動清掉資料
  const lastSync = Local.meta().lastSync, n = Local.pending();
  const days = lastSync ? Math.floor((Date.now() - lastSync) / 864e5) : null;
  if (n && (days == null ? n >= 20 : days >= 7))
    setTimeout(() => toast(days == null ? `有 ${n} 項變更還沒同步過，記得同步到電腦備份` : `已經 ${days} 天沒同步，有 ${n} 項變更待同步`), 800);
}
