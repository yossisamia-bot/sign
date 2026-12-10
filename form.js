// quick-sign / form - טופס ידידותי בנייד שממלא PDF קיים בדיוק במקומות שלו.
// הכל קורה במכשיר: התשובות, הציור על שכבה שקופה בגודל העמוד, וההטמעה ב-PDF (pdf-lib).
// הגיאומטריה מגיעה מ-form.json (publish_form.py) - לא מנחשים כאן.
// למה שכבת-תמונה ולא טקסט וקטורי: pdf-lib לא יודע bidi, ושם עברי עם מספר יוצא הפוך.
// הדפדפן כן יודע, אז מציירים בקנבס (4 פיקסלים לנקודה = 288dpi) ומטמיעים שכבה אחת לעמוד.
import { PDFDocument } from 'https://esm.sh/pdf-lib@1.17.1';

const $ = id => document.getElementById(id);
const show = (el, on = true) => el.classList.toggle('hide', !on);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

function fail(msg) {
  show($('loading'), false);
  show($('app'), false);
  const e = $('err');
  e.textContent = msg;
  show(e, true);
}

const slug = new URLSearchParams(location.search).get('d');
// המפתח ב-fragment (#k=...) - לא נשלח לשרת. הקבצים בריפו הציבורי מוצפנים.
const keyB64 = new URLSearchParams(location.hash.slice(1)).get('k');
if (!slug || !/^[a-z0-9-]{3,64}$/.test(slug)) {
  fail('חסר מזהה טופס בכתובת. בקשו את הלינק המלא.');
  throw new Error('bad slug');
}
if (!keyB64) {
  fail('הלינק חסר את המפתח לפתיחת הטופס. כנראה נחתך בהעברה - בקשו את הלינק המלא.');
  throw new Error('no key');
}
const b64ToBytes = s => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
};

let spec, pdfBytes;
const previews = [];
try {
  const key = await crypto.subtle.importKey('raw', b64ToBytes(keyB64), 'AES-GCM', false, ['decrypt']);
  const base = `docs/${slug}/`;
  const grab = async name => {
    const r = await fetch(base + name);
    if (!r.ok) throw new Error(name + ' ' + r.status);
    const raw = new Uint8Array(await r.arrayBuffer());
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  };
  const [f, p] = await Promise.all([grab('form.enc'), grab('doc.enc')]);
  spec = JSON.parse(new TextDecoder().decode(f));
  pdfBytes = p;
  const imgs = await Promise.all(spec.page_sizes.map((_, i) => grab(`page-${i + 1}.enc`)));
  for (const b of imgs) previews.push(URL.createObjectURL(new Blob([b], { type: 'image/png' })));
} catch (e) {
  fail('לא הצלחתי לפתוח את הטופס. ייתכן שהלינק נחתך - בקשו לינק חדש.');
  throw e;
}
document.title = spec.title;
const INK = spec.ink || '#1d3a8a';
const FS = spec.fs || 10;

/* ---------- מצב ---------- */
// sessionStorage: מי שקופץ לוואטסאפ לבדוק מספר ת.ז וחוזר לא מאבד את מה שמילא,
// ובסגירת הלשונית זה נמחק. חתימות לא נשמרות בכלל.
const STORE = 'qf:' + slug;
let A = {};
try { A = JSON.parse(sessionStorage.getItem(STORE) || '{}'); } catch { A = {}; }
A = Object.assign({}, spec.prefill || {}, A);
const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
if (!A.date) A.date = today();
const save = () => { try { sessionStorage.setItem(STORE, JSON.stringify(A)); } catch { /* מצב פרטי */ } };
const SIG = {}, SIGW = {};

const cond = w => !w || (w.eq !== undefined ? A[w.f] === w.eq : !!A[w.f]);
const personOn = key => { const p = spec.persons.find(x => x.key === key); return !!p && cond(p.when); };
const people = () => spec.persons.filter(p => cond(p.when));
const pname = p => (A[p.name] || '').trim() || p.label;
const itemOn = it => (!it.who || personOn(it.who)) && cond(it.when);
const qOn = (it, who) => personOn(who) && (!it.only || A[it.only.q + '.' + who] === it.only.eq);
const filled = v => typeof v === 'string' ? v.trim() !== '' : !!v;

const steps = [...spec.steps, { kind: 'done', title: 'הטופס מוכן' }];
let cur = Math.max(0, Math.min(+(sessionStorage.getItem(STORE + ':step') || 0), steps.length - 2));
let overlayUrls = [], filledBytes = null, filledUrl = null;

/* ---------- ת.ז ---------- */
function validId(v) {
  v = String(v || '').trim();
  if (!/^\d{5,9}$/.test(v)) return false;
  v = v.padStart(9, '0');
  let s = 0;
  for (let i = 0; i < 9; i++) { let d = +v[i] * ((i % 2) + 1); if (d > 9) d -= 9; s += d; }
  return s % 10 === 0;
}

/* ---------- ציור על שכבת העמוד ---------- */
const S = 4;
const HEB = /[֐-׿]/;
const setFont = (g, fs) => { g.font = `${fs * S}px Arial, "Noto Sans Hebrew", "Segoe UI", sans-serif`; };
// RLE...PDF כופה הקשר מימין-לשמאל גם בדפדפן שמתעלם מ-ctx.direction
const rtlWrap = s => HEB.test(s) ? '‫' + s + '‬' : s;

function drawText(g, s, r, align, fs) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (!s) return;
  const pad = 2.5, w = (r[2] - r[0] - 2 * pad) * S, t = rtlWrap(s);
  g.save();
  g.fillStyle = INK;
  g.direction = HEB.test(s) ? 'rtl' : 'ltr';
  let size = fs;
  setFont(g, size);
  while (g.measureText(t).width > w && size > 5) { size -= 0.25; setFont(g, size); }
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  const x = align === 'center' ? (r[0] + r[2]) / 2 : align === 'left' ? r[0] + pad : r[2] - pad;
  g.fillText(t, x * S, ((r[1] + r[3]) / 2 + size * 0.36) * S);
  g.restore();
}

function drawComb(g, digits, pos) {
  g.save();
  g.fillStyle = INK; g.direction = 'ltr'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  setFont(g, FS);
  const y = ((pos.y[0] + pos.y[1]) / 2 + FS * 0.36) * S;
  for (let i = 0; i < digits.length && i < pos.xs.length - 1; i++)
    g.fillText(digits[i], (pos.xs[i] + pos.xs[i + 1]) / 2 * S, y);
  g.restore();
}

function drawX(g, b) {
  const i = 1.4;
  g.save();
  g.strokeStyle = INK; g.lineWidth = 1.1 * S; g.lineCap = 'round';
  g.beginPath();
  g.moveTo((b[0] + i) * S, (b[1] + i) * S); g.lineTo((b[2] - i) * S, (b[3] - i) * S);
  g.moveTo((b[2] - i) * S, (b[1] + i) * S); g.lineTo((b[0] + i) * S, (b[3] - i) * S);
  g.stroke();
  g.restore();
}

// פריסת טקסט חופשי על כמה קווים (שורה ראשונה קצרה כי השאלה יושבת בתחילתה).
// מחזיר null אם לא נכנס גם בגופן 6 - ואז מבקשים לקצר במקום להדפיס צפוף מדי.
const measurer = document.createElement('canvas').getContext('2d');
function layoutLines(g, s, lines, fs) {
  const words = String(s || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  for (let size = fs; size >= 6; size -= 0.5) {
    setFont(g, size);
    const out = []; let li = 0, line = '', ok = true;
    for (const wd of words) {
      const tryS = line ? line + ' ' + wd : wd;
      if (!line || g.measureText(tryS).width <= (lines[li][1] - lines[li][0] - 4) * S) { line = tryS; continue; }
      out.push(line); line = wd; li++;
      if (li >= lines.length) { ok = false; break; }
    }
    if (ok) { out.push(line); return { out, size }; }
  }
  return null;
}
function drawLines(g, s, lines, fs) {
  const lay = layoutLines(g, s, lines, fs);
  if (!lay) return;
  g.save();
  g.fillStyle = INK; g.direction = 'rtl'; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
  setFont(g, lay.size);
  lay.out.forEach((ln, i) => { const L = lines[i]; g.fillText(rtlWrap(ln), (L[1] - 2) * S, (L[2] - 2) * S); });
  g.restore();
}

function drawFit(g, c, r) {
  const bw = r[2] - r[0] - 3, bh = r[3] - r[1] - 3;
  const k = Math.min(bw / c.width, bh / c.height);
  const w = c.width * k, h = c.height * k;
  g.drawImage(c, (r[0] + (r[2] - r[0] - w) / 2) * S, (r[1] + (r[3] - r[1] - h) / 2) * S, w * S, h * S);
}

function overlays() {
  const cans = spec.page_sizes.map(([w, h]) => {
    const c = el('canvas'); c.width = Math.ceil(w * S); c.height = Math.ceil(h * S); return c;
  });
  const g = p => cans[p - 1].getContext('2d');
  for (const st of spec.steps) for (const it of st.items || []) {
    if (!itemOn(it)) continue;
    const v = A[it.id];
    switch (it.k) {
      case 'text': case 'date':
        if (filled(v)) drawText(g(it.pos.p), v, it.pos.r, it.pos.align || 'right', it.fs || FS);
        break;
      case 'id':
        if (filled(v)) drawComb(g(it.pos.p), String(v).trim().padStart(9, '0'), it.pos);
        break;
      case 'pick': {
        const o = it.opts.find(o => o.v === v);
        if (o && o.pos) drawX(g(o.pos.p), o.pos.b);
        break;
      }
      case 'qs': {
        let anyOn = false;
        for (const p of people()) {
          if (!qOn(it, p.key)) continue;
          const a = A[it.id + '.' + p.key];
          if (!a) continue;
          const xs = spec.qcols[p.key][a];
          drawX(g(it.p), [xs[0], it.y, xs[1], it.y + spec.qbox]);
          const f = it.follow;
          if (f && a === f.on) {
            anyOn = true;
            if (!f.shared) {
              const val = A[f.id + '.' + p.key], ps = f.pos[p.key];
              if (filled(val)) drawText(g(ps.p), val, ps.r, 'center', f.fs || 9);
            }
          }
        }
        const f = it.follow;
        if (f && f.shared && anyOn && filled(A[f.id])) drawText(g(f.pos.p), A[f.id], f.pos.r, 'right', f.fs || 9);
        break;
      }
      case 'lines':
        if (filled(v)) drawLines(g(it.pos.p), v, it.pos.lines, it.fs || 9);
        break;
      case 'sig': {
        const t = trimmedSig(it.id);
        if (t) drawFit(g(it.pos.p), t, it.pos.r);
        break;
      }
    }
  }
  return cans;
}

/* ---------- לוח חתימה ---------- */
// הנקודות נשמרות יחסית לרוחב הלוח: סיבוב מסך או רינדור מחדש של השלב לא מעוותים את החתימה,
// ונקודות שיצאו מהלוח (setPointerCapture) נשמרות ונכנסות לתמונה - לקח 9 של quick-sign.
const INK_W = 2.6;
function paintStroke(g, s) {
  g.beginPath(); g.moveTo(s[0].x, s[0].y);
  if (s.length === 1) g.lineTo(s[0].x + 0.0004, s[0].y);
  for (let i = 1; i < s.length; i++) g.lineTo(s[i].x, s[i].y);
  g.stroke();
}
let pads = [];
function makePad(canvas, id, onInk) {
  const ctx = canvas.getContext('2d');
  const strokes = SIG[id] || (SIG[id] = []);
  let curS = null, cssW = 0;
  const style = () => { ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = INK; ctx.lineWidth = INK_W / cssW; };
  function redraw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!cssW) return;
    const dpr = canvas.width / cssW;
    ctx.setTransform(dpr * cssW, 0, 0, dpr * cssW, 0, 0);
    style();
    for (const s of strokes) paintStroke(ctx, s);
  }
  function size() {
    const r = canvas.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    cssW = r.width; SIGW[id] = cssW;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; }
    redraw();
  }
  if (window.ResizeObserver) new ResizeObserver(size).observe(canvas);
  const pt = ev => { const r = canvas.getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.width }; };
  canvas.addEventListener('pointerdown', ev => {
    ev.preventDefault();
    canvas.setPointerCapture?.(ev.pointerId);
    curS = [pt(ev)]; strokes.push(curS);
    redraw();
    canvas.classList.add('has'); onInk?.();
  });
  canvas.addEventListener('pointermove', ev => {
    if (!curS) return;
    ev.preventDefault();
    const p = pt(ev), last = curS[curS.length - 1];
    curS.push(p);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
  });
  const end = () => { curS = null; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  if (strokes.length) canvas.classList.add('has');
  const api = { size, clear() { strokes.length = 0; end(); redraw(); canvas.classList.remove('has'); } };
  pads.push(api);
  return api;
}
function trimmedSig(id) {
  const strokes = SIG[id];
  if (!strokes || !strokes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (const p of s) {
    if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
  }
  const lw = INK_W / (SIGW[id] || 340);
  const m = lw + Math.max(x1 - x0, y1 - y0) * 0.02;
  x0 -= m; y0 -= m; x1 += m; y1 += m;
  const K = 1200 / Math.max(x1 - x0, y1 - y0);
  const c = el('canvas');
  c.width = Math.max(1, Math.ceil((x1 - x0) * K)); c.height = Math.max(1, Math.ceil((y1 - y0) * K));
  const g = c.getContext('2d');
  g.setTransform(K, 0, 0, K, -x0 * K, -y0 * K);
  g.lineCap = g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = lw;
  for (const s of strokes) paintStroke(g, s);
  return c;
}

/* ---------- רכיבי השלבים ---------- */
function clearBad(w) { if (!w) return; w.classList.remove('bad'); w.querySelector(':scope > .err')?.remove(); }

function inputField(key, label, opts = {}) {
  const w = el('label', 'fld'); w.dataset.id = key;
  w.innerHTML = `<span>${esc(label)}</span>`;
  const inp = el(opts.area ? 'textarea' : 'input');
  if (!opts.area) inp.type = opts.num ? 'tel' : 'text';
  if (opts.num) { inp.inputMode = 'numeric'; inp.classList.add('ltr'); }
  if (opts.ltr) inp.classList.add('ltr');
  if (opts.max) inp.maxLength = opts.max;
  inp.autocomplete = 'off';
  inp.value = A[key] || '';
  inp.addEventListener('input', () => {
    if (opts.num) inp.value = inp.value.replace(/\D/g, '');
    A[key] = inp.value; save(); clearBad(w);
  });
  w.appendChild(inp);
  return w;
}

function segButtons(key, opts, onPick) {
  const seg = el('div', 'seg');
  for (const [v, t] of opts) {
    const b = el('button'); b.type = 'button'; b.textContent = t;
    if (A[key] === v) b.classList.add('on', v);
    b.addEventListener('click', () => { A[key] = v; save(); onPick ? onPick() : rerender(); });
    seg.appendChild(b);
  }
  return seg;
}

function refNote(ref, fallback) {
  if (ref && /^\d+$/.test(ref)) return `סימנת "כן" - לטופס מצרפים גם שאלון מפורט מס' ${ref} ומידע רפואי רלוונטי (כולל תוצאות בדיקות). הסוכן יעביר לך את השאלון.`;
  if (ref) return `סימנת "כן" - לטופס מצרפים גם ${ref}. הסוכן יעביר לך אותו.`;
  return fallback || '';
}

function renderQ(it, st) {
  const ppl = people().filter(p => qOn(it, p.key));
  if (!ppl.length) return null;
  const w = el('div', 'q'); w.dataset.id = it.id;
  w.innerHTML = `<div class="qh">${it.n ? `<span class="qn">${esc(it.n)}</span>` : ''}<div class="qt">` +
    `${it.title ? `<b>${esc(it.title)}</b>` : ''}${esc(it.text)}` +
    `${it.small ? `<div class="qs">${esc(it.small)}</div>` : ''}</div></div>`;
  const two = people().length > 1;
  for (const p of ppl) {
    const k = it.id + '.' + p.key;
    const row = el('div', 'qrow');
    if (two) row.innerHTML = `<span class="who">${esc(pname(p))}</span>`;
    row.appendChild(segButtons(k, [['yes', 'כן'], ['no', 'לא']]));
    w.appendChild(row);
    const f = it.follow;
    if (f && !f.shared && A[k] === f.on) {
      const fw = inputField(f.id + '.' + p.key, f.label + (two ? ' - ' + pname(p) : ''), { num: f.k === 'num', max: f.k === 'num' ? 3 : 90 });
      fw.classList.add('fol'); w.appendChild(fw);
    }
  }
  const f = it.follow;
  if (f && f.shared && ppl.some(p => A[it.id + '.' + p.key] === f.on)) {
    const fw = inputField(f.id, f.label, { max: 90 });
    fw.classList.add('fol'); w.appendChild(fw);
  }
  const note = refNote(it.ref, st.yes_note);
  if (note && ppl.some(p => A[it.id + '.' + p.key] === 'yes'))
    w.insertAdjacentHTML('beforeend', `<div class="note">${esc(note)}</div>`);
  return w;
}

function allNoBox(st) {
  const box = el('div', 'allno');
  const two = people().length > 1;
  for (const p of people()) {
    const b = el('button'); b.type = 'button';
    b.textContent = `"לא" בכל השאלות שעוד לא נענו${two ? ' - ' + pname(p) : ''}`;
    b.addEventListener('click', () => {
      // שני סבבים: שאלה שתלויה בתשובה אחרת (עישנת בשנתיים?) נפתחת רק אחרי הסבב הראשון
      for (let pass = 0; pass < 2; pass++)
        for (const it of st.items) if (it.k === 'qs' && qOn(it, p.key) && !A[it.id + '.' + p.key]) A[it.id + '.' + p.key] = 'no';
      save(); rerender();
    });
    box.appendChild(b);
  }
  box.insertAdjacentHTML('beforeend', '<p class="hint">אחר כך עוברים על הרשימה ומשנים ל"כן" רק את מה שנכון.</p>');
  return box;
}

function renderItem(it, st) {
  if (!itemOn(it)) return null;
  switch (it.k) {
    case 'text': return inputField(it.id, it.label, { num: it.num, max: it.max || 40 });
    case 'id': {
      const w = inputField(it.id, it.label, { num: true, max: 9 });
      w.insertAdjacentHTML('beforeend', '<p class="hint">9 ספרות, כולל ספרת הביקורת</p>');
      return w;
    }
    case 'date': return inputField(it.id, it.label, { ltr: true, max: 10 });
    case 'pick': {
      const w = el('div', 'fld'); w.dataset.id = it.id;
      w.innerHTML = `<span>${esc(it.label)}</span>`;
      w.appendChild(segButtons(it.id, it.opts.map(o => [o.v, o.t])));
      return w;
    }
    case 'qs': return renderQ(it, st);
    case 'lines': {
      const w = inputField(it.id, it.label, { area: true, max: 320 });
      return w;
    }
    case 'decl': {
      const w = el('div');
      w.innerHTML = `<p class="intro">${esc(it.summary)}</p><details><summary>לקריאת ההצהרה המלאה</summary>` +
        it.paras.map(p => `<p>${esc(p)}</p>`).join('') + '</details>';
      return w;
    }
    case 'agree': {
      const w = el('label', 'agree'); w.dataset.id = it.id;
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!A[it.id];
      cb.addEventListener('change', () => { A[it.id] = cb.checked; save(); clearBad(w); });
      w.appendChild(cb);
      w.insertAdjacentHTML('beforeend', `<span>${esc(it.label)}</span>`);
      return w;
    }
    case 'sig': {
      const p = spec.persons.find(x => x.key === it.who);
      const w = el('div', 'padBox'); w.dataset.id = it.id;
      w.innerHTML = `<span>${esc(it.label)}${people().length > 1 && p ? ' - ' + esc(pname(p)) : ''}</span>`;
      const c = el('canvas', 'pad'); w.appendChild(c);
      const row = el('div', 'padRow');
      const clr = el('button'); clr.type = 'button'; clr.textContent = 'ניקוי';
      row.appendChild(clr); w.appendChild(row);
      const pad = makePad(c, it.id, () => clearBad(w));
      clr.addEventListener('click', () => pad.clear());
      return w;
    }
  }
  return null;
}

/* ---------- בדיקת שלב ---------- */
function validate(st) {
  const bad = [];
  const need = 'חסר';
  for (const it of st.items || []) {
    if (!itemOn(it)) continue;
    if (it.k === 'qs') {
      let anyOn = false;
      for (const p of people()) {
        if (!qOn(it, p.key)) continue;
        const k = it.id + '.' + p.key, f = it.follow;
        if (!A[k]) { bad.push([it.id, 'צריך לסמן כן או לא']); continue; }
        if (f && A[k] === f.on) {
          anyOn = true;
          if (!f.shared && !filled(A[f.id + '.' + p.key])) bad.push([f.id + '.' + p.key, need]);
        }
      }
      if (it.follow?.shared && anyOn && !filled(A[it.follow.id])) bad.push([it.follow.id, 'חסר פירוט']);
      continue;
    }
    if (!it.req) continue;
    if (it.k === 'sig') { if (!SIG[it.id]?.length) bad.push([it.id, 'חסרה חתימה']); continue; }
    const v = A[it.id];
    if (!filled(v)) { bad.push([it.id, it.k === 'pick' ? 'צריך לבחור' : it.k === 'agree' ? 'צריך לאשר' : need]); continue; }
    if (it.k === 'id' && !validId(v)) bad.push([it.id, 'מספר הזהות לא תקין - כדאי לבדוק שוב']);
    if (it.k === 'date' && !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(v).trim())) bad.push([it.id, 'בפורמט 11/12/2026']);
    if (it.k === 'lines' && !layoutLines(measurer, v, it.pos.lines, it.fs || 9)) bad.push([it.id, 'ארוך מדי לשורות שבטופס - צריך לקצר']);
  }
  return bad;
}
function markBad(bad) {
  let first = null;
  for (const [id, msg] of bad) {
    const w = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!w || w.classList.contains('bad')) continue;
    w.classList.add('bad');
    w.insertAdjacentHTML('beforeend', `<p class="err">${esc(msg)}</p>`);
    first = first || w;
  }
  first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- בנייה + סיום ---------- */
async function build() {
  const cans = overlays();
  const blobs = await Promise.all(cans.map(c => new Promise(res => c.toBlob(res, 'image/png'))));
  const doc = await PDFDocument.load(pdfBytes);
  for (let i = 0; i < blobs.length; i++) {
    const img = await doc.embedPng(await blobs[i].arrayBuffer());
    const pg = doc.getPage(i);
    const { width, height } = pg.getSize();
    pg.drawImage(img, { x: 0, y: 0, width, height });
  }
  filledBytes = await doc.save();
  overlayUrls.forEach(u => URL.revokeObjectURL(u));
  overlayUrls = blobs.map(b => URL.createObjectURL(b));
  if (filledUrl) URL.revokeObjectURL(filledUrl);
  filledUrl = URL.createObjectURL(new Blob([filledBytes], { type: 'application/pdf' }));
  window.__filled = filledBytes;   // בדיקת E2E (devserver /_save)
}
function fileName() {
  const who = [A.m_first, A.m_last].map(s => (s || '').trim()).filter(Boolean).join(' ');
  return `${spec.file_base}${who ? ' - ' + who : ''}.pdf`.replace(/[\\/:*?"<>|]/g, '');
}
function canShareFiles() {
  try {
    const probe = new File([new Blob(['x'], { type: 'application/pdf' })], 'a.pdf', { type: 'application/pdf' });
    return !!(navigator.canShare && navigator.canShare({ files: [probe] }));
  } catch { return false; }
}
function renderDone(m, card) {
  card.insertAdjacentHTML('beforeend', '<div class="ok" style="margin-top:10px">הטופס מלא וחתום. מעיפים מבט למטה ושולחים.</div>');
  const share = canShareFiles();
  const acts = el('div', 'card');
  acts.innerHTML =
    (share ? '<div class="row"><button id="shareBtn" class="primary">שליחה (וואטסאפ / מייל)</button></div>' : '') +
    `<div class="row"><button id="viewBtn">פתיחת ה-PDF</button><button id="dlBtn"${share ? '' : ' class="primary"'}>שמירה בטלפון</button></div>` +
    `<p class="hint">${share ? 'הכפתור הירוק פותח את רשימת האפליקציות - בוחרים וואטסאפ (או מייל) והקובץ נשלח מצורף.' : 'שומרים את הקובץ ומצרפים אותו לוואטסאפ או למייל.'}</p>`;
  m.appendChild(acts);
  const pv = el('div', 'card');
  pv.innerHTML = '<p class="sub" style="margin-bottom:8px">כך הטופס ייראה:</p><div class="pages">' +
    previews.map((src, i) => `<div class="pg"><img src="${src}" alt="עמוד ${i + 1}"><img class="ov" src="${overlayUrls[i]}" alt=""></div>`).join('') +
    '</div>';
  m.appendChild(pv);
  const file = () => new File([new Blob([filledBytes], { type: 'application/pdf' })], fileName(), { type: 'application/pdf' });
  $('shareBtn')?.addEventListener('click', async () => {
    try { await navigator.share({ files: [file()], title: fileName(), text: spec.share_text || '' }); }
    catch (e) { if (e && e.name !== 'AbortError') alert('השיתוף לא נפתח. אפשר לשמור ולצרף ידנית.'); }
  });
  $('viewBtn').addEventListener('click', () => { const w = window.open(filledUrl, '_blank'); if (!w) location.href = filledUrl; });
  $('dlBtn').addEventListener('click', () => {
    const a = el('a'); a.href = filledUrl; a.download = fileName();
    document.body.appendChild(a); a.click(); a.remove();
  });
}

/* ---------- ניווט ---------- */
function render() {
  const st = steps[cur], total = steps.length - 1;
  pads = [];
  $('stepNo').textContent = st.kind === 'done' ? 'הטופס מוכן' : `שלב ${cur + 1} מתוך ${total}`;
  $('barFill').style.width = (100 * cur / total) + '%';
  const m = $('main');
  m.innerHTML = '';
  const card = el('div', 'card');
  card.innerHTML = `<h1>${esc(st.title)}</h1>${st.sub ? `<p class="sub">${esc(st.sub)}</p>` : ''}${st.intro ? `<p class="intro">${esc(st.intro)}</p>` : ''}`;
  m.appendChild(card);
  if (st.kind === 'intro') {
    if (cur === 0 && spec.subtitle) card.querySelector('h1').insertAdjacentHTML('afterend', `<p class="sub">${esc(spec.subtitle)}</p>`);
    for (const t of st.paras) card.insertAdjacentHTML('beforeend', `<p class="intro">${esc(t)}</p>`);
  } else if (st.kind === 'done') {
    renderDone(m, card);
  } else {
    if (st.allno) card.appendChild(allNoBox(st));
    const isQ = st.items.some(i => i.k === 'qs');
    const body = el('div', isQ ? '' : 'card');
    let pair = null;
    for (const it of st.items) {
      const node = renderItem(it, st);
      if (!node) continue;
      if (it.half) {
        if (!pair) { pair = el('div', 'pair'); body.appendChild(pair); }
        pair.appendChild(node);
        if (pair.children.length === 2) pair = null;
      } else { pair = null; body.appendChild(node); }
    }
    m.appendChild(body);
  }
  show($('backBtn'), cur > 0);
  show($('nextBtn'), st.kind !== 'done');
  $('backBtn').textContent = st.kind === 'done' ? 'חזרה לתיקון' : 'הקודם';
  $('nextBtn').textContent = st.kind === 'intro' ? 'מתחילים' : cur === steps.length - 2 ? 'סיום ובניית הטופס' : 'הבא';
  requestAnimationFrame(() => pads.forEach(p => p.size()));
}
function rerender() { const y = scrollY; render(); scrollTo(0, y); }
function go(n) {
  cur = n;
  try { sessionStorage.setItem(STORE + ':step', String(Math.min(n, steps.length - 2))); } catch { /* */ }
  render();
  scrollTo(0, 0);
}
$('backBtn').addEventListener('click', () => go(Math.max(0, cur - 1)));
$('nextBtn').addEventListener('click', async () => {
  const st = steps[cur];
  if (st.kind !== 'intro') {
    const bad = validate(st);
    if (bad.length) { markBad(bad); return; }
  }
  if (cur === steps.length - 2) {
    const b = $('nextBtn');
    b.disabled = true; b.textContent = 'בונה את הטופס...';
    try { await build(); }
    catch (e) { alert('משהו נתקע בבניית הטופס: ' + e.message); b.disabled = false; render(); return; }
    b.disabled = false;
  }
  go(cur + 1);
});

show($('loading'), false);
show($('app'), true);
render();
