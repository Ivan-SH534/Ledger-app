'use strict';
const $ = s => document.querySelector(s);
const view = $('#view'), sheet = $('#sheet'), photo = $('#photo');

/* ---------- 小工具 ---------- */
// 建立元素；文字一律走 textContent，不會被當成 HTML
function h(tag, props = {}, ...kids) {
  const svg = ['svg', 'g', 'path', 'circle', 'polyline', 'text'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('aria-') && v != null) { el.setAttribute(k, v); continue; }  // aria 要寫出 true/false
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'color') el.style.setProperty('--c', v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
const num = n => n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const money = n => (n < 0 ? '-$' : '$') + num(Math.abs(n));
const pct = (n, t) => (t ? n / t * 100 : 0).toFixed(1) + '%';
const sum = list => Math.round(list.reduce((a, t) => a + t.amount, 0) * 100) / 100;
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const now = new Date();
const TODAY = iso(now.getFullYear(), now.getMonth() + 1, now.getDate());

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('on'), 2600);
}
async function api(path, opts = {}) {
  if (PHONE) return Local.api(path, opts);  // 手機 App：資料在手機上（phone.js）
  let res;
  try { res = await fetch(path, opts); }
  catch { throw new Error('連不上記帳程式，請確認電腦上的家庭記帳還開著'); }
  const data = await res.json().catch(() => ({ error: '無法連線，請重新掃描連線碼' }));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
const send = (method, path, body) => api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/* ---------- 狀態 ---------- */
let db = { groups: [], transactions: [] };
let info = {};  // 小分類 -> {icon, color, group}
const S = {
  tab: 'stats', kind: 'expense', unit: 'year',
  y: now.getFullYear(), m: now.getMonth() + 1,
  day: null, pick: null, open: new Set(), q: '',
};
const catInfo = c => info[c] || { icon: '📦', color: '#8a8f98', group: '其他' };

async function reload() {
  db = await api('/api/data');
  info = {};
  for (const g of db.groups) for (const [name, icon] of g.subs) info[name] = { icon, color: g.color, group: g.name };
  render();
}

/* ---------- 統計 ---------- */
const periodKey = () => S.unit === 'year' && S.tab === 'stats' ? `${S.y}-` : `${S.y}-${pad(S.m)}-`;
const periodText = () => S.unit === 'year' ? `${S.y}年度` : `${S.y}年${S.m}月`;
function shift(step) {
  if (S.unit === 'year' && S.tab === 'stats') S.y += step;
  else { const d = new Date(S.y, S.m - 1 + step, 1); S.y = d.getFullYear(); S.m = d.getMonth() + 1; }
  S.day = S.pick = null;
  render();
}

function summarize() {
  const list = db.transactions.filter(t => t.kind === S.kind && t.date.startsWith(periodKey()));
  const groups = new Map();
  for (const t of list) {
    const c = catInfo(t.category), def = db.groups.find(g => g.name === c.group);
    if (!groups.has(c.group)) groups.set(c.group, { name: c.group, icon: def.icon, color: def.color, list: [], subs: new Map() });
    const g = groups.get(c.group);
    g.list.push(t);
    if (!g.subs.has(t.category)) g.subs.set(t.category, []);
    g.subs.get(t.category).push(t);
  }
  const out = [...groups.values()].map(g => ({
    ...g, total: sum(g.list),
    subs: [...g.subs].map(([name, l]) => ({ name, list: l, total: sum(l) })).sort((a, b) => b.total - a.total),
  })).sort((a, b) => b.total - a.total);
  return { groups: out, total: sum(list) };
}

function donut(groups, total) {
  const W = 400, H = 310, cx = W / 2, cy = H / 2, R = 92, r = 57, GAP = 5, ROUND = 3, SPACE = 37;
  const at = (rad, a) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  const svg = h('svg', { class: 'donut' + (S.pick ? ' picked' : ''), viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '分類占比圖' });
  // 最大的一塊置中在正下方，其餘往左右上方分散，標籤才不會擠在同一側
  let a = Math.PI / 2 - groups[0].total / total * Math.PI;
  const slices = groups.map(g => {
    const s = { g, from: a, to: a += g.total / total * 2 * Math.PI };
    s.mid = (s.from + s.to) / 2;
    return s;
  });

  for (const s of slices) {
    const label = `${s.g.name} ${money(s.g.total)}，${pct(s.g.total, total)}`;
    const choose = () => { S.pick = S.pick === s.g.name ? null : s.g.name; render(`[data-slice="${s.g.name}"]`); };
    const attrs = {
      class: 'slice' + (S.pick === s.g.name ? ' on' : ''), 'data-slice': s.g.name, tabindex: 0, role: 'button',
      'aria-label': label, 'aria-pressed': S.pick === s.g.name, onclick: choose,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } },
    };
    let shape;
    if (slices.length === 1) {
      shape = h('circle', { ...attrs, cx, cy, r: (R + r) / 2, fill: 'none', stroke: s.g.color, 'stroke-width': R - r });
    } else {
      // 兩側等寬間隙；內縮後用圓角描邊補回，做出圓角
      const arc = (R1, r1, padding) => {
        const o = padding / R1, i = padding / r1;
        if (s.from + i >= s.to - i) return null;
        const big = s.to - s.from - 2 * o > Math.PI ? 1 : 0, bigIn = s.to - s.from - 2 * i > Math.PI ? 1 : 0;
        return `M${at(R1, s.from + o)} A${R1} ${R1} 0 ${big} 1 ${at(R1, s.to - o)} L${at(r1, s.to - i)} A${r1} ${r1} 0 ${bigIn} 0 ${at(r1, s.from + i)}Z`;
      };
      const round = arc(R - ROUND, r + ROUND, GAP / 2 + ROUND);
      shape = round
        ? h('path', { ...attrs, d: round, fill: s.g.color, stroke: s.g.color, 'stroke-width': ROUND * 2, 'stroke-linejoin': 'round' })
        : h('path', { ...attrs, d: arc(R, r, Math.min(GAP / 2, (s.to - s.from) * r * .2)), fill: s.g.color });
    }
    shape.append(Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'title'), { textContent: label }));
    svg.append(shape);
  }

  // 標籤：左右分邊，依高度排開，保證不重疊
  for (const side of [-1, 1]) {
    let list = slices.filter(s => (Math.cos(s.mid) >= -1e-9 ? 1 : -1) === side && (s.g.total / total >= .01 || S.pick === s.g.name));
    const max = Math.floor((H - 44) / SPACE) + 1;
    if (list.length > max) list = [...list].sort((x, y) => y.g.total - x.g.total).slice(0, max);
    list.sort((x, y) => Math.sin(x.mid) - Math.sin(y.mid));
    list.forEach((s, i) => { s.y = Math.max(cy + (R + 34) * Math.sin(s.mid), 22, i ? list[i - 1].y + SPACE : 0); });
    for (let i = list.length - 1, limit = H - 22; i >= 0; i--) { list[i].y = Math.min(list[i].y, limit); limit = list[i].y - SPACE; }
    for (const s of list) {
      const edge = side < 0 ? 4 : W - 4, anchor = side < 0 ? 'start' : 'end';
      const elbow = cx + side * (R + 30);
      const pts = [at(R + 4, s.mid), at(R + 13, s.mid), [elbow, s.y], [edge, s.y]].map(p => p.map(n => n.toFixed(1)).join(',')).join(' ');
      svg.append(h('g', { class: 'lead' + (S.pick === s.g.name ? ' on' : ''), 'aria-hidden': true },
        h('polyline', { points: pts, stroke: s.g.color }),
        h('text', { x: edge, y: s.y - 5, 'text-anchor': anchor }, s.g.name),
        h('text', { x: edge, y: s.y + 14, 'text-anchor': anchor, class: 'pct' }, pct(s.g.total, total))));
    }
  }
  const p = groups.find(g => g.name === S.pick);
  svg.append(
    h('text', { class: 'big', x: cx, y: cy + 2 }, money(p ? p.total : total)),
    h('text', { class: 'cap', x: cx, y: cy + 22 }, p ? p.name : S.kind === 'income' ? '總收入' : '總支出'));
  return svg;
}

function catRow(o, total, color, props, arrow) {
  return h('button', { class: 'cat', color, ...props },
    h('span', { class: 'ico', 'aria-hidden': true }, o.icon),
    h('span', {},
      h('span', { class: 'row' }, h('span', { class: 'name' }, o.name), h('span', { class: 'badge' }, o.list.length),
        h('span', { class: 'amt' }, money(o.total)), h('span', { class: 'p' }, pct(o.total, total))),
      h('span', { class: 'track', style: 'display:block' }, h('i', { style: `width:${o.total / total * 100}%` }))),
    h('span', { class: 'chev', 'aria-hidden': true }, arrow));
}

function seg(options, current, set) {
  return h('div', { class: 'seg' }, Object.entries(options).map(([k, label]) =>
    h('button', { 'aria-pressed': k === current, onclick: () => set(k) }, label)));
}
const periodBar = text => h('div', { class: 'period' },
  h('button', { 'aria-label': '上一期', onclick: () => shift(-1) }, '‹'),
  h('button', { class: 'now', title: '回到本期', onclick: () => { S.y = now.getFullYear(); S.m = now.getMonth() + 1; S.day = S.pick = null; render(); } }, text),
  h('button', { 'aria-label': '下一期', onclick: () => shift(1) }, '›'));

function emptyState(text) {
  const last = db.transactions[0];
  return h('div', { class: 'empty' }, h('p', {}, text),
    last && !last.date.startsWith(periodKey()) && h('button', {
      class: 'ghost', onclick: () => { [S.y, S.m] = last.date.split('-').map(Number); S.day = S.pick = null; render(); },
    }, `看最近有記錄的月份（${+last.date.slice(0, 4)}年${+last.date.slice(5, 7)}月）`));
}

function statsView() {
  const { groups, total } = summarize();
  if (!groups.some(g => g.name === S.pick)) S.pick = null;
  const rows = groups.flatMap(g => {
    const open = S.open.has(g.name);
    const toggle = () => { open ? S.open.delete(g.name) : S.open.add(g.name); render(`[data-group="${g.name}"]`); };
    return [
      catRow(g, total, g.color, { 'data-group': g.name, 'aria-expanded': open, onclick: toggle }, '⌄'),
      ...(open ? g.subs.map(s => {
        const row = catRow({ ...s, icon: catInfo(s.name).icon }, total, g.color,
          { onclick: () => listSheet(`${s.name} · ${periodText()}`, s.list) }, '›');
        row.classList.add('sub');
        return row;
      }) : []),
    ];
  });
  return [
    h('header', { class: 'top' }, h('span'), h('h1', {}, money(total)),
      h('div', { class: 'right' },
        h('button', { class: 'round', title: '全部收合',  onclick: () => { S.open.clear(); render(); } }, '收合'),
        h('button', { class: 'round', title: '全部展開',  onclick: () => { groups.forEach(g => S.open.add(g.name)); render(); } }, '展開'))),
    h('div', { class: 'filters' },
      seg({ month: '月', year: '年' }, S.unit, v => { S.unit = v; render(); }),
      seg({ expense: '支出', income: '收入' }, S.kind, v => { S.kind = v; S.pick = null; render(); })),
    groups.length
      ? h('div', { class: 'cols' }, h('div', {}, donut(groups, total)), h('div', {}, rows))
      : emptyState(`${periodText()}沒有${S.kind === 'income' ? '收入' : '支出'}記錄`),
    periodBar(periodText()),
  ];
}

/* ---------- 明細 ---------- */
function txRow(t) {
  const c = catInfo(t.category);
  return h('button', { class: 'tx', color: c.color, onclick: () => editSheet(t) },
    h('span', { class: 'ico', 'aria-hidden': true }, c.icon),
    h('span', { style: 'min-width:0' },
      h('span', { class: 't', style: 'display:block' }, t.item || t.category),
      h('span', { class: 't small muted', style: 'display:block' }, [t.category, t.merchant, t.qty !== 1 && `×${num(t.qty)}`, t.note].filter(Boolean).join(' · '))),
    h('b', { class: t.kind === 'income' ? 'in' : '' }, (t.kind === 'income' ? '+' : '') + money(t.amount)));
}
const balance = l => sum(l.filter(t => t.kind === 'income')) - sum(l.filter(t => t.kind !== 'income'));
function dayGroups(list) {
  const days = new Map();
  for (const t of list) days.has(t.date) ? days.get(t.date).push(t) : days.set(t.date, [t]);
  return [...days].flatMap(([d, l]) => {
    const [y, m, dd] = d.split('-').map(Number);
    return [h('div', { class: 'day' }, h('span', {}, `${m}月${dd}日 週${'日一二三四五六'[new Date(y, m - 1, dd).getDay()]}`), h('span', {}, money(balance(l)))), ...l.map(txRow)];
  });
}

function logView() {
  const key = `${S.y}-${pad(S.m)}-`;
  const list = db.transactions.filter(t => t.date.startsWith(key));
  const income = sum(list.filter(t => t.kind === 'income')), expense = sum(list.filter(t => t.kind !== 'income'));
  const cal = h('div', { class: 'cal' }, [...'日一二三四五六'].map(d => h('span', {}, d)));
  for (let i = new Date(S.y, S.m - 1, 1).getDay(); i > 0; i--) cal.append(h('i'));
  for (let d = 1, n = new Date(S.y, S.m, 0).getDate(); d <= n; d++) {
    const ds = key + pad(d), l = list.filter(t => t.date === ds);
    const out = sum(l.filter(t => t.kind !== 'income')), inc = sum(l.filter(t => t.kind === 'income'));
    cal.append(h('button', {
      class: ds === TODAY && 'today', 'data-day': ds, 'aria-pressed': S.day === ds,
      'aria-label': `${S.m}月${d}日${out ? `，支出 ${money(out)}` : ''}${inc ? `，收入 ${money(inc)}` : ''}`,
      onclick: () => { S.day = S.day === ds ? null : ds; render(`[data-day="${ds}"]`); },
    }, d, out > 0 && h('small', {}, num(Math.round(out))), inc > 0 && h('small', { class: 'in' }, '+' + num(Math.round(inc)))));
  }
  const results = h('div');
  const fill = () => {
    const q = S.q.trim().toLowerCase();
    const shown = q
      ? db.transactions.filter(t => [t.item, t.category, t.merchant, t.note, t.invoice_no].some(v => (v || '').toLowerCase().includes(q)))
      : S.day ? list.filter(t => t.date === S.day) : list;
    results.replaceChildren(
      ...(q ? [h('p', { class: 'small muted', style: 'margin-top:10px' }, `全部期間共 ${shown.length} 筆，結餘 ${money(balance(shown))}`)] : []),
      ...(shown.length ? dayGroups(shown)
        : q ? [h('p', { class: 'empty' }, '找不到符合的記錄')]
        : S.day ? [h('div', { class: 'empty' }, h('p', {}, '這天沒有記錄'), h('button', { class: 'ghost', onclick: () => editSheet() }, '新增一筆'))]
        : [emptyState('這個月還沒有記錄')]));
  };
  fill();
  return [
    h('header', { class: 'top' }, h('span'), h('h1', {}, '明細'), h('span')),
    h('div', { class: 'cols' },
      h('div', {},
        h('div', { class: 'sums' }, [['收入', income], ['支出', expense], ['結餘', income - expense]].map(([k, v]) =>
          h('div', {}, h('span', { class: 'small muted' }, k), h('b', {}, money(v))))),
        cal),
      h('div', {},
        h('input', { class: 'search', type: 'search', placeholder: '搜尋品項、店家、備註', 'aria-label': '搜尋', value: S.q, oninput: e => { S.q = e.target.value; fill(); } }),
        results)),
    periodBar(`${S.y}年${S.m}月`),
  ];
}

/* ---------- 更多 ---------- */
function moreView() {
  if (PHONE) return phoneMoreView();
  const qr = (svg, alt) => h('img', { class: 'qr', alt, src: 'data:image/svg+xml,' + encodeURIComponent(svg) });
  const phone = h('div', { class: 'panel' }, h('h2', {}, '手機'));
  if (!db.local) phone.append(h('p', { class: 'muted' }, '已連線。可以用瀏覽器選單把這個網頁加到主畫面，之後像 App 一樣打開。'));
  else if (!db.lan) phone.append(h('p', { class: 'muted' }, '目前只有這台電腦能開。要同步手機 App 或用手機連線，請先關閉家庭記帳，改點「家庭記帳（手機連線）」捷徑。'));
  else api('/api/phone').then(p => phone.append(
    h('h3', {}, '同步手機 App'),
    h('p', { class: 'muted' }, '手機連上同一個 Wi-Fi。在記帳 App 按「同步」→「複製手機資料」，再用 iPhone 相機掃描：'),
    qr(p.syncSvg, '同步手機 App 的 QR Code'),
    h('details', {},
      h('summary', {}, '改用手機瀏覽器直接記帳（電腦要一直開著）'),
      h('p', { class: 'muted' }, '用相機掃描這個 QR Code，手機會直接開啟電腦上的記帳畫面：'),
      qr(p.svg, '手機連線 QR Code')),
    h('p', { class: 'small muted' }, `QR Code 等同密碼，請只給家人。位址：${p.url}`))).catch(e => phone.append(e.message));
  return [
    h('header', { class: 'top' }, h('span'), h('h1', {}, '更多'), h('span')),
    h('div', { class: 'panel' }, h('h2', {}, '發票照片判讀'),
      h('p', { class: 'muted' }, 'QR Code 判讀：可用。電子發票在本機解碼，不會上傳。'),
      h('p', { class: 'muted' }, db.aiReady ? 'AI 判讀：已設定。掃描時照片會傳送到 Anthropic。' : 'AI 判讀：尚未設定。設定後也能讀傳統發票、收據，並自動填店名和分類。'),
      !db.aiReady && h('ol', { class: 'muted' },
        h('li', {}, '到 platform.claude.com 建立 API 金鑰（按用量計費）'),
        h('li', {}, '在專案資料夾新增 ', h('code', {}, 'api_key.txt'), '，貼上金鑰後存檔'),
        h('li', {}, '重新整理這一頁'))),
    phone,
    shopPanel(),
    h('div', { class: 'panel' }, h('h2', {}, '資料'),
      h('p', { class: 'muted' }, `共 ${db.transactions.length} 筆記錄`),
      h('div', { class: 'stack' }, h('a', { class: 'ghost', href: '/api/export.csv', download: true }, '匯出 CSV（Excel 可開）'))),
  ];
}

/* ---------- 彈出表單 ---------- */
let sheetNo = 0;  // 每次換內容就加一，讓過期的判讀結果知道自己該作廢
function openSheet(title, ...body) {
  sheetNo++;
  sheet.setAttribute('aria-label', title);
  sheet.replaceChildren(h('div', { class: 'bar' }, h('button', { onclick: () => sheet.close() }, '取消'), h('h2', {}, title)), ...body.flat().filter(Boolean));
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
const field = (label, input) => h('label', { class: 'field' }, label, input);
const listSheet = (title, list) => openSheet(title, h('p', { class: 'muted small' }, `${list.length} 筆，共 ${money(sum(list))}`), dayGroups(list));

async function run(btn, job, done) {
  btn.disabled = true;
  try { await job(); } catch (e) { btn.disabled = false; toast(e.message); return; }
  sheet.close(); toast(done);
  await reload().catch(e => toast(e.message));
}

function editSheet(t) {
  const f = t ? { ...t } : { kind: 'expense', category: '', date: S.tab === 'log' && S.day || TODAY, item: '', merchant: '', note: '', qty: 1, amount: '', invoice_no: '' };
  let autoCat = false;  // 目前的分類是點店家自動帶入的（還沒被手動改過）
  const amount = h('input', { class: 'money', inputmode: 'decimal', placeholder: '0', value: f.amount, autocomplete: 'off' });
  const day = h('input', { type: 'date', value: f.date });
  const item = h('input', { value: f.item, autocomplete: 'off' });
  const merchant = h('input', { value: f.merchant, list: 'shops', autocomplete: 'off' });
  const qty = h('input', { inputmode: 'decimal', value: f.qty });
  const note = h('input', { value: f.note || '', autocomplete: 'off' });
  const top = h('div', { style: 'text-align:center' }), pick = h('div', { class: 'pick' });
  const draw = () => {
    top.replaceChildren(seg({ expense: '支出', income: '收入' }, f.kind, k => {
      if (k === f.kind) return;
      f.kind = k; f.category = ''; autoCat = false; draw();
      if (merchant.value.trim()) applyShop(merchant.value.trim());
    }));
    pick.replaceChildren(...db.groups.filter(g => g.kind === f.kind).flatMap(g => [
      h('h3', {}, g.name),
      h('div', { class: 'chips' }, g.subs.map(([name, icon]) => h('button', {
        color: g.color, 'aria-pressed': f.category === name, 'data-cat': name,
        onclick: e => {
          f.category = name; autoCat = false;
          pick.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.currentTarget));
        },
      }, `${icon} ${name}`))),
    ]));
  };
  draw();

  // 店家：常駐／最近的店家點一下就填入，並帶入這家店最常用的分類（不會蓋掉手動選的分類）
  const shopBox = h('div', { class: 'shops' });
  const markShops = () => shopBox.querySelectorAll('[data-shop]').forEach(b => b.setAttribute('aria-pressed', b.dataset.shop === merchant.value.trim()));
  function applyShop(name) {
    const cat = shopCategory(name, f.kind);
    if (cat && (!f.category || autoCat)) {
      f.category = cat; autoCat = true;
      pick.querySelectorAll('[data-cat]').forEach(b => b.setAttribute('aria-pressed', b.dataset.cat === cat));
    }
    markShops();
  }
  const { regular, recent } = shopLists();
  const shopRow = (label, list) => list.length ? h('div', { class: 'shoprow' }, h('span', { class: 'small muted' }, label),
    h('div', { class: 'chips' }, list.map(s => h('button', {
      color: 'var(--accent)', 'data-shop': s.name, 'aria-pressed': false,
      onclick: () => { merchant.value = s.name; applyShop(s.name); },
    }, (shopState(s.name) === 'pin' ? '📌 ' : '') + s.name)))) : null;
  shopBox.append(...[shopRow('常駐', regular), shopRow('最近', recent)].filter(Boolean));
  merchant.addEventListener('input', markShops);
  merchant.addEventListener('change', () => applyShop(merchant.value.trim()));
  markShops();

  const save = h('button', {
    class: 'primary', onclick: () => {
      const row = { ...f, amount: amount.value.replace(/[,\s]/g, ''), date: day.value, item: item.value, merchant: merchant.value, qty: qty.value, note: note.value };
      // 手動編輯不需檢查發票重複
      run(save, () => t ? send('PUT', `/api/tx/${t.id}`, row) : send('POST', '/api/tx', { rows: [row] }), '已儲存');
    },
  }, '儲存');
  const del = t && h('button', {
    class: 'ghost danger', onclick: () => {
      if (del.dataset.sure) return run(del, () => api(`/api/tx/${t.id}`, { method: 'DELETE' }), '已刪除');
      del.dataset.sure = 1; del.textContent = '再按一次確認刪除';
    },
  }, '刪除這筆');
  openSheet(t ? '編輯記錄' : '新增記錄', top, field('金額', amount), field('品項', item),
    h('div', { class: 'two' }, field('日期', day), field('店家', merchant)), shopBox, pick,
    h('div', { class: 'two' }, field('數量', qty), field('備註', note)),
    t && t.invoice_no && h('p', { class: 'small muted' }, `發票號碼 ${t.invoice_no}`),
    shops(), h('div', { class: 'foot stack' }, save, del));
  if (!t) amount.focus();
}
// 打字時的建議：全部店家（隱藏的除外），常去的排前面
const shops = () => h('datalist', { id: 'shops' },
  [...shopStats().values()].filter(s => shopState(s.name) !== 'hide').sort((a, b) => b.count - a.count).map(s => h('option', { value: s.name })));

/* ---------- 店家 ---------- */
const REGULAR_MIN = 3;   // 記過幾次以上自動成為常駐店家
const RECENT_DAYS = 14;  // 最近幾天內去過的店家列在「最近」
const RECENT_MAX = 8;    // 「最近」最多顯示幾家

let shopCache = null;
function shopStats() {  // 店名 -> {name, count, last, cats: Map('收支|分類' -> 次數)}
  if (shopCache && shopCache.from === db.transactions) return shopCache.map;
  const map = new Map();
  for (const t of db.transactions) {
    const name = (t.merchant || '').trim();
    if (!name) continue;
    if (!map.has(name)) map.set(name, { name, count: 0, last: '', cats: new Map() });
    const s = map.get(name), key = `${t.kind}|${t.category}`;
    s.count++;
    if (t.date > s.last) s.last = t.date;
    s.cats.set(key, (s.cats.get(key) || 0) + 1);
  }
  shopCache = { from: db.transactions, map };
  return map;
}
const shopState = name => (db.shopPrefs || {})[name] || '';  // 'pin' 釘選、'hide' 隱藏、'' 一般

// 包含有設定、但已經沒有記錄的店家（例如釘選後才改名），才能取消設定
function allShops() {
  const stats = shopStats(), list = [...stats.values()];
  for (const [name, state] of Object.entries(db.shopPrefs || {}))
    if (state && !stats.has(name)) list.push({ name, count: 0, last: '', cats: new Map() });
  return list;
}

function shopLists() {
  const d = new Date(now);
  d.setDate(d.getDate() - RECENT_DAYS);
  const since = iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  const all = allShops(), pinned = s => shopState(s.name) === 'pin';
  const regular = all.filter(s => pinned(s) || (s.count >= REGULAR_MIN && shopState(s.name) !== 'hide'))
    .sort((a, b) => pinned(b) - pinned(a) || b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'));
  const recent = all.filter(s => !shopState(s.name) && s.count < REGULAR_MIN && s.last >= since)
    .sort((a, b) => b.last.localeCompare(a.last)).slice(0, RECENT_MAX);
  return { regular, recent };
}

function shopCategory(name, kind) {  // 這家店最常用的分類（只看同一種收支）
  let best = null, most = 0;
  for (const [key, n] of shopStats().get(name)?.cats || []) {
    const [k, cat] = key.split('|');
    if (k === kind && n > most) { best = cat; most = n; }
  }
  return best;
}

function shopPanel() {
  return h('div', { class: 'panel' }, h('h2', {}, '店家'),
    h('p', { class: 'muted' }, `記過 ${REGULAR_MIN} 次以上的店家會自動成為常駐，最近 ${RECENT_DAYS} 天去過的列在「最近」。也可以自己釘選、隱藏、改名或合併。`),
    h('div', { class: 'stack' }, h('button', { class: 'ghost', onclick: shopSheet }, `管理店家（${shopStats().size} 家）`)));
}

function shopSheet() {
  const search = h('input', { class: 'search', type: 'search', placeholder: '搜尋店家', 'aria-label': '搜尋店家', oninput: () => fill() });
  const list = h('div');
  let editing = null;  // 正在改名的店家
  const setPref = async (btn, name, state) => {
    btn.disabled = true;
    try { await send('POST', '/api/shop-pref', { name, state }); await reload(); fill(); }
    catch (e) { btn.disabled = false; toast(e.message); }
  };
  const row = (s, regular, recent) => {
    if (editing === s.name) return renameRow(s);
    const st = shopState(s.name);
    const tag = st === 'pin' ? '📌 釘選' : st === 'hide' ? '已隱藏' : regular.has(s.name) ? '常駐' : recent.has(s.name) ? '最近' : '';
    const when = s.last && (s.last.startsWith(TODAY.slice(0, 5)) ? '' : s.last.slice(0, 4) + '/') + `${+s.last.slice(5, 7)}/${+s.last.slice(8)}`;
    const info = [`${s.count} 筆`, when && `最近 ${when}`, tag].filter(Boolean).join(' · ');
    return h('div', { class: 'shop' + (st === 'hide' ? ' off' : '') },
      h('div', { class: 'who' }, h('b', {}, s.name), h('span', { class: 'small muted' }, info)),
      h('div', { class: 'acts' },
        h('button', { class: 'mini', 'aria-pressed': st === 'pin', onclick: e => setPref(e.currentTarget, s.name, st === 'pin' ? '' : 'pin') }, st === 'pin' ? '取消釘選' : '釘選'),
        h('button', { class: 'mini', 'aria-pressed': st === 'hide', onclick: e => setPref(e.currentTarget, s.name, st === 'hide' ? '' : 'hide') }, st === 'hide' ? '取消隱藏' : '隱藏'),
        s.count ? h('button', { class: 'mini', onclick: () => { editing = s.name; fill(); } }, '改名') : null));
  };
  const renameRow = s => {
    const input = h('input', { value: s.name, list: 'shops', autocomplete: 'off', 'aria-label': `把「${s.name}」改成` });
    const ok = h('button', { class: 'mini go' }, '確定');
    const reset = () => {
      const to = input.value.trim(), target = to !== s.name && shopStats().get(to);
      ok.textContent = target ? `合併到「${to}」` : '確定';
      delete ok.dataset.sure;
    };
    input.addEventListener('input', reset);
    ok.addEventListener('click', async () => {
      const to = input.value.trim();
      if (!to) return toast('請輸入店家名稱');
      if (to === s.name) { editing = null; return fill(); }
      const target = shopStats().get(to);
      if (target && !ok.dataset.sure) {  // 合併要按兩次
        ok.dataset.sure = 1;
        ok.textContent = `再按一次確認合併（共 ${s.count + target.count} 筆）`;
        return;
      }
      ok.disabled = true;
      try {
        const r = await send('POST', '/api/shop-rename', { from: s.name, to });
        editing = null;
        await reload(); fill();
        toast(`${target ? `已合併到「${to}」` : `已改名為「${to}」`}，共改了 ${r.count} 筆記錄`);
      } catch (e) { ok.disabled = false; toast(e.message); }
    });
    setTimeout(() => input.focus(), 0);
    return h('div', { class: 'shop editing' },
      h('div', { class: 'who' }, h('b', {}, `把「${s.name}」改成：`), input,
        h('span', { class: 'small muted' }, `${s.count} 筆記錄會一起改。輸入已經有的店家名稱，就是合併成同一家。`)),
      h('div', { class: 'acts' }, ok, h('button', { class: 'mini', onclick: () => { editing = null; fill(); } }, '取消')));
  };
  function fill() {
    const q = search.value.trim().toLowerCase();
    const { regular, recent } = shopLists();
    const reg = new Set(regular.map(s => s.name)), rec = new Set(recent.map(s => s.name));
    const shown = allShops().filter(s => !q || s.name.toLowerCase().includes(q))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'));
    list.replaceChildren(...(shown.length ? shown.map(s => row(s, reg, rec))
      : [h('p', { class: 'empty' }, q ? '找不到這個店家' : '還沒有記過店家')]));
  }
  fill();
  openSheet('管理店家',
    h('p', { class: 'small muted' }, '釘選：一定出現在常駐。隱藏：不再出現在建議裡（記錄不會刪除）。改名：所有記錄一起改。'),
    search, list, shops());
}

/* ---------- 掃發票 ---------- */
// 縮小並轉成 JPEG（iPhone 的 HEIC 也在這裡轉）；瀏覽器讀不了就送原檔
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 3200 / Math.max(bmp.width, bmp.height));
    const c = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', .92));
  } catch { return file; }
}

photo.addEventListener('change', async () => {
  const file = photo.files[0];
  photo.value = '';
  if (!file) return;
  const img = await shrink(file), url = URL.createObjectURL(img);
  const shot = h('img', { class: 'shot', src: url, alt: '發票照片', onload: () => URL.revokeObjectURL(url) });
  openSheet('掃發票', shot, h('div', { class: 'busy', role: 'status' }, h('div', { class: 'spin' }), '判讀中，請稍候…'));
  const job = sheetNo, current = () => sheet.open && job === sheetNo;
  try {
    const r = await api('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: img });
    if (current()) reviewSheet(r, shot);
  } catch (e) {
    if (current()) openSheet('掃發票', shot, h('p', { class: 'note' }, e.message),
      h('div', { class: 'stack' }, h('button', { class: 'primary', onclick: () => photo.click() }, '換一張照片'), h('button', { class: 'ghost', onclick: () => { sheet.close(); editSheet(); } }, '改用手動輸入')));
  }
});

function reviewSheet(r, shot) {
  const store = h('input', { value: r.store, list: 'shops', autocomplete: 'off', placeholder: '請填店名' });
  const day = h('input', { type: 'date', value: r.date || TODAY });
  const lines = h('div'), check = h('div'), known = db.transactions.some(t => r.invoice_no && t.invoice_no === r.invoice_no);
  const rows = [];
  const save = h('button', { class: 'primary' });
  const amountOf = x => Number(x.amount.value.replace(/[,\s]/g, ''));
  const refresh = () => {
    const s = Math.round(rows.reduce((a, x) => a + (amountOf(x) || 0), 0) * 100) / 100;
    save.textContent = `${known ? '仍要儲存' : '儲存'} ${rows.length} 筆，共 ${money(s)}`;
    save.disabled = !rows.length;
    check.replaceChildren(...(Math.abs(s - r.total) >= 1 ? [h('p', { class: 'note' }, `品項加總 ${money(s)}，與發票總額 ${money(r.total)} 不同，請核對`)] : []));
  };
  const add = i => {
    const x = {
      item: h('input', { value: i.item, 'aria-label': '品項', placeholder: '品項', style: 'margin:0' }),
      category: h('select', { 'aria-label': '分類' }, db.groups.filter(g => g.kind === 'expense').map(g =>
        h('optgroup', { label: g.name }, g.subs.map(([n, icon]) => h('option', { value: n, selected: n === i.category }, `${icon} ${n}`))))),
      qty: h('input', { value: i.qty, inputmode: 'decimal', 'aria-label': '數量' }),
      amount: h('input', { value: i.amount, inputmode: 'decimal', 'aria-label': '金額', style: 'text-align:right', oninput: refresh }),
    };
    const el = h('div', { class: 'line' }, x.item, h('button', { class: 'del', 'aria-label': '移除這項', onclick: () => { rows.splice(rows.indexOf(x), 1); el.remove(); refresh(); } }, '✕'),
      h('div', { class: 'sub' }, x.category, x.qty, x.amount));
    rows.push(x); lines.append(el);
  };
  r.items.forEach(add);
  save.addEventListener('click', () => run(save, () => send('POST', '/api/tx', {
    allowDuplicate: known,
    rows: rows.map(x => ({ kind: 'expense', date: day.value, merchant: store.value, invoice_no: r.invoice_no, note: '', item: x.item.value, category: x.category.value, qty: x.qty.value, amount: x.amount.value.replace(/[,\s]/g, '') })),
  }), '發票已記帳'));
  refresh();
  openSheet('核對發票', shot,
    h('p', { class: 'small muted' }, [`來源：${r.source}`, r.invoice_no && `號碼 ${r.invoice_no}`, `總額 ${money(r.total)}`].filter(Boolean).join(' · ')),
    known && h('p', { class: 'note' }, '這張發票已經記過了，再存一次會重複。'),
    r.warnings.map(w => h('p', { class: 'note' }, w)),
    h('div', { class: 'two' }, field('店家', store), field('日期', day)),
    h('p', { class: 'small muted' }, '品項／分類、數量、小計'), lines,
    h('button', { class: 'ghost', onclick: () => { add({ item: '', category: '其他', qty: 1, amount: '' }); refresh(); } }, '＋ 加一項'),
    shops(), h('div', { class: 'foot' }, check, save));
}

/* ---------- 畫面切換 ---------- */
function render(focus) {
  const y = scrollY;
  view.replaceChildren(...{ stats: statsView, log: logView, more: moreView }[S.tab]());
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.dataset.tab === S.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  scrollTo(0, y);
  if (focus) view.querySelector(focus)?.focus({ preventScroll: true });
  if (PHONE) phoneBadge();
}
document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => { S.tab = b.dataset.tab; render(); scrollTo(0, 0); }));
$('#add').addEventListener('click', () => editSheet());
$('#scan').addEventListener('click', () => PHONE ? syncSheet() : photo.click());  // 手機 App 沒有掃發票，這顆改成「同步」
sheet.addEventListener('click', e => { if (e.target === sheet && !sheet.querySelector('input')) sheet.close(); });
// 家人在另一台裝置記帳後，切回來時更新
document.addEventListener('visibilitychange', () => { if (!document.hidden && !sheet.open && db.groups.length) reload().catch(() => {}); });
if (PHONE) phoneSetup();
reload().catch(e => view.replaceChildren(h('p', { class: 'empty' }, e.message)));
