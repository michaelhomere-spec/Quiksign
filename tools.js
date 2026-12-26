/* Quick Sign tools (2026-12-08): scanning, photos to PDF, the Tools menu, page tools,
   ID card copy, reading text (OCR), watermark, page numbers, smaller PDFs, passwords and
   the QR reader. Everything runs on the phone; nothing is uploaded. Uses window.QS (app.js).

   Libraries (in vendor/, licences beside them): Tesseract.js 7 + its engine and English,
   Spanish and Portuguese data (Apache-2.0), qpdf compiled to WebAssembly (ISC; qpdf itself
   is Apache-2.0). The camera scanner in the Android app is Google's ML Kit document scanner. */
(() => {
  'use strict';
  const QS = window.QS;
  const { $, el, btn, toast, busy } = QS;
  const APP_PACKAGE = 'com.sotrel.quicksign';
  // When the app is not installed, Chrome opens this page instead of the Play Store.
  const SCAN_FALLBACK = new URL('./?scan=photos', location.href).href;
  const SCAN_INTENT = `intent://scan#Intent;scheme=quicksign;package=${APP_PACKAGE};S.browser_fallback_url=${encodeURIComponent(SCAN_FALLBACK)};end`;

  // ---------- helpers ----------
  const scripts = new Map();
  const loadScript = (src) => {
    if (!scripts.has(src)) {
      scripts.set(src, new Promise((res, rej) => {
        const s = document.createElement('script'); s.src = src; s.onload = res;
        s.onerror = () => { scripts.delete(src); rej(new Error('Could not load ' + src.split('/').pop() + '. Check your connection and try again.')); };
        document.head.append(s);
      }));
    }
    return scripts.get(src);
  };
  const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  const norm = (a) => ((a % 360) + 360) % 360;
  const dateName = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`; };
  let uidN = 1; const uid = () => 'e' + uidN++;

  function sheet(title, nodes) {
    $('toolTitle').textContent = title;
    const body = $('toolBody'); body.innerHTML = '';
    body.append(...nodes.filter(Boolean));
    $('toolSheet').hidden = false;
    $('toolSheet').querySelector('.sheet-card').scrollTop = 0;
  }
  const closeSheet = () => { $('toolSheet').hidden = true; };
  // A row of choices where one is picked. opts: [[value, label]]
  function chips(opts, value, onPick, cls = '') {
    const row = el('div', 'chips ' + cls);
    opts.forEach(([v, label]) => {
      const b = el('button', 'chip' + (v === value ? ' on' : ''), label);
      b.onclick = () => { row.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); onPick(v); };
      row.append(b);
    });
    return row;
  }
  const label = (t) => el('div', 'opt-label', t);
  const note = (t) => el('p', 'muted small', t);
  function stopButton(onStop) {
    const b = $('busyStop');
    b.hidden = !onStop; b.onclick = onStop ? () => { b.hidden = true; onStop(); } : null;
  }

  // ---------- Tools menu ----------
  function toolGroup(title, list) {
    const wrap = el('div', 'tool-group');
    wrap.append(el('h3', null, title));
    const g = el('div', 'tool-grid');
    for (const [ic, text, fn] of list) {
      const b = el('button', 'tool');
      b.append(el('span', 'tool-ic', ic), el('span', 'tool-label', text));
      b.onclick = () => { closeSheet(); fn(); };
      g.append(b);
    }
    wrap.append(g);
    return wrap;
  }
  async function openTools() {
    if (!QS.state().pages.length) return;
    const nodes = [
      toolGroup('Mark up', [
        ['🖍', 'Highlight', () => QS.placeMark('highlight')],
        ['▭', 'Box', () => QS.placeMark('rect')],
        ['◯', 'Circle', () => QS.placeMark('ellipse')],
        ['➜', 'Arrow', () => QS.placeMark('arrow')],
        ['🔖', 'Stamp', openStamps],
        ['⬛', 'Redact', () => { QS.placeMark('redact'); toast('Black box: the words under it are removed when you export', 4000); }],
        ['▦', 'Blur', () => { QS.placeMark('blur'); toast('Blur: that part is pixelated when you export', 4000); }]
      ]),
      toolGroup('Signing', [
        ['👥', 'Signers & order', () => QS.hooks.openSigners && QS.hooks.openSigners()],
        ['📋', 'Save as template', () => QS.hooks.saveTemplate && QS.hooks.saveTemplate()]
      ]),
      toolGroup('Pages', [
        ['✨', 'Scan look', openLook],
        ['📑', 'Organize pages', () => openOrganize(false)],
        ['＋', 'Add PDF or photos', () => openOrganize(true)],
        ['🪪', 'ID card copy', openIdCard]
      ]),
      toolGroup('Text', [
        ['🔍', 'Make searchable', () => openOcr()],
        ['📋', 'Copy text', openCopyText]
      ]),
      toolGroup('On every page', [
        ['💧', 'Watermark', openWatermark],
        ['#', 'Page numbers', openPageNumbers]
      ])
    ];
    let u = null;
    try { u = await QS.undoInfo(); } catch (e) { /* ignore */ }
    if (u) nodes.push(btn(`↶ Undo: ${u.label}`, async () => {
      closeSheet(); busy('Undoing…');
      try { await QS.undoLast(); toast('Undone'); } catch (e) { toast('Could not undo: ' + e.message, 5000); } finally { busy(''); }
    }, 'undo-btn'));
    nodes.push(btn('Close', closeSheet, 'ghost wide'));
    sheet('Tools', nodes);
  }
  QS.hooks.openTools = openTools;

  // ---------- stamps ----------
  const STAMPS = [['APPROVED', '#16a34a'], ['PAID', '#16a34a'], ['RECEIVED', '#1d4ed8'], ['COPY', '#1d4ed8'], ['VOID', '#dc2626'], ['CONFIDENTIAL', '#dc2626']];
  function openStamps() {
    let withDate = false;
    const dateRow = el('label', 'check');
    const cb = el('input'); cb.type = 'checkbox'; cb.onchange = () => { withDate = cb.checked; };
    dateRow.append(cb, document.createTextNode(" Add today's date"));
    const place = (word, color) => { closeSheet(); QS.placeStamp(withDate ? `${word} ${QS.today()}` : word, color); };
    const grid = el('div', 'stamp-grid');
    for (const [w, c] of STAMPS) {
      const b = el('button', 'stamp-pick', w); b.style.setProperty('--c', c);
      b.onclick = () => place(w, c);
      grid.append(b);
    }
    const own = el('input'); own.type = 'text'; own.placeholder = 'Your own words'; own.className = 'opt-input'; own.maxLength = 40;
    const ownBtn = btn('Add', () => { const v = own.value.trim(); if (!v) { toast('Type the words first'); return; } place(v, '#dc2626'); });
    const ownRow = el('div', 'inline'); ownRow.append(own, ownBtn);
    sheet('Stamp', [grid, dateRow, label('Or your own'), ownRow, btn('Cancel', closeSheet, 'ghost wide')]);
  }

  // ---------- pages: organize, add, extract, split ----------
  let org = null; // { entries: [{id, src, index, rot, half}], sources: Map(src -> {bytes, doc}), sel: Set, dirty, thumbs: Map }
  function openOrganize(addNow) {
    const st = QS.state();
    if (!st.docId) { toast('This document is not saved on this phone, so its pages can\'t be changed'); return; }
    QS.exitDraw(); QS.select(null);
    org = {
      entries: st.pages.map((pg, i) => ({ id: uid(), src: 'cur', index: i, rot: 0, half: null })),
      sources: new Map(), sel: new Set(), dirty: false, thumbs: new Map(), nextSrc: 1, renderToken: 0
    };
    QS.show('organize');
    if (addNow) $('orgAddInput').click(); // must happen in the tap itself
    renderOrg();
  }

  async function pdfjsPage(src, index) {
    if (src === 'cur') return QS.state().pages[index].pdfPage;
    const s = org.sources.get(src);
    if (!s.pdfjs) s.pdfjs = await pdfjsLib.getDocument({ data: s.bytes.slice() }).promise;
    return s.pdfjs.getPage(index + 1);
  }
  async function thumbFor(e) {
    const key = `${e.src}:${e.index}:${e.rot}:${e.half || ''}`;
    if (org.thumbs.has(key)) return org.thumbs.get(key);
    const page = await pdfjsPage(e.src, e.index);
    const rotation = norm(page.rotate + e.rot);
    const v1 = page.getViewport({ scale: 1, rotation });
    const S = (e.half ? 440 : 240) / Math.max(v1.width, v1.height);
    const vp = page.getViewport({ scale: S, rotation });
    const c = el('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    let out = c;
    if (e.half) {
      out = el('canvas'); out.width = Math.ceil(c.width / 2); out.height = c.height;
      out.getContext('2d').drawImage(c, e.half === 'L' ? 0 : c.width - out.width, 0, out.width, c.height, 0, 0, out.width, c.height);
    }
    const url = out.toDataURL('image/jpeg', 0.82);
    org.thumbs.set(key, url);
    return url;
  }

  function renderOrg() {
    if (!org) return;
    const token = ++org.renderToken;
    const grid = $('orgGrid'); grid.innerHTML = '';
    const imgs = [];
    org.entries.forEach((e, i) => {
      const cell = el('div', 'org-cell' + (org.sel.has(e.id) ? ' sel' : ''));
      const pick = el('button', 'org-page'); pick.setAttribute('aria-label', `Page ${i + 1}. Tap to select.`);
      const im = el('img'); im.alt = ''; pick.append(im);
      pick.append(el('span', 'org-num', String(i + 1)));
      if (org.sel.has(e.id)) pick.append(el('span', 'org-check', '✓'));
      pick.onclick = () => { if (org.sel.has(e.id)) org.sel.delete(e.id); else org.sel.add(e.id); renderOrg(); };
      const acts = el('div', 'org-btns');
      const mk = (t, aria, fn, dis) => { const b = btn(t, fn); b.setAttribute('aria-label', aria); b.disabled = !!dis; acts.append(b); };
      mk('‹', 'Move earlier', () => { [org.entries[i - 1], org.entries[i]] = [org.entries[i], org.entries[i - 1]]; org.dirty = true; renderOrg(); }, i === 0);
      mk('↻', 'Rotate', () => { e.rot = norm(e.rot + 90); org.dirty = true; renderOrg(); });
      mk('›', 'Move later', () => { [org.entries[i + 1], org.entries[i]] = [org.entries[i], org.entries[i + 1]]; org.dirty = true; renderOrg(); }, i === org.entries.length - 1);
      mk('🗑', 'Delete page', () => {
        if (org.entries.length === 1) { toast('A document needs at least one page'); return; }
        org.entries.splice(i, 1); org.sel.delete(e.id); org.dirty = true; renderOrg();
      });
      cell.append(pick, acts);
      grid.append(cell);
      imgs.push([im, e]);
    });
    const n = org.sel.size;
    $('orgHint').textContent = n ? `${n} selected. "Split in half" and "Save selected as new" use the selected pages.` : 'Tap a page to select it. Use the arrows to move it.';
    $('orgApply').textContent = org.dirty ? 'Save' : 'Done';
    (async () => {
      for (const [im, e] of imgs) {
        if (!org || token !== org.renderToken) return;
        try { im.src = await thumbFor(e); } catch (err) { console.error(err); }
      }
    })();
  }

  $('orgAdd').onclick = () => $('orgAddInput').click();
  $('orgAddInput').onchange = async (ev) => {
    const files = [...ev.target.files]; ev.target.value = '';
    if (!files.length || !org) return;
    busy('Adding…');
    let added = 0;
    try {
      for (const f of files) {
        let bytes;
        try {
          if (isPdfFile(f)) {
            bytes = new Uint8Array(await f.arrayBuffer());
            try { await pdfjsLib.getDocument({ data: bytes.slice() }).promise; }
            catch (err) {
              if (err && err.name === 'PasswordException') { busy(''); bytes = await QS.hooks.unlock(bytes, f.name); busy('Adding…'); if (!bytes) continue; }
              else throw err;
            }
          } else bytes = await canvasesToPdf([await fileToCanvas(f, 2400)]);
        } catch (err) { console.error(err); toast(`Could not read "${f.name}"`, 4000); continue; }
        const src = 'a' + org.nextSrc++;
        const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        org.sources.set(src, { bytes, pdfjs: doc });
        for (let i = 0; i < doc.numPages; i++) org.entries.push({ id: uid(), src, index: i, rot: 0, half: null });
        added += doc.numPages;
      }
    } finally { busy(''); }
    if (added) { org.dirty = true; toast(`Added ${added} page${added === 1 ? '' : 's'} at the end`); renderOrg(); }
  };
  $('orgRotateAll').onclick = () => { if (!org) return; org.entries.forEach((e) => { e.rot = norm(e.rot + 90); }); org.dirty = true; renderOrg(); };
  $('orgSplit').onclick = () => {
    if (!org) return;
    const targets = org.entries.filter((e) => !e.half && (!org.sel.size || org.sel.has(e.id)));
    if (!targets.length) { toast('Those pages are already split'); return; }
    if (!org.sel.size && !confirm(`Split all ${targets.length} pages down the middle into left and right pages? (For a two-page book spread. Select pages first to split only those.)`)) return;
    const out = [];
    for (const e of org.entries) {
      if (targets.includes(e)) {
        out.push({ ...e, id: uid(), half: 'L' }, { ...e, id: uid(), half: 'R' });
        org.sel.delete(e.id);
      } else out.push(e);
    }
    org.entries = out; org.dirty = true; renderOrg();
  };
  $('orgExtract').onclick = async () => {
    if (!org) return;
    const chosen = org.entries.filter((e) => org.sel.has(e.id));
    if (!chosen.length) { toast('Tap the pages to save first'); return; }
    busy('Saving the pages…');
    try {
      const { bytes } = await buildFromEntries(chosen, { carry: false });
      const nums = org.entries.map((e, i) => (org.sel.has(e.id) ? i + 1 : 0)).filter(Boolean);
      const name = `${QS.baseName()} (page${nums.length > 1 ? 's' : ''} ${shortRange(nums)}).pdf`;
      await QS.saveNewDoc(bytes, name);
      org.sel.clear(); renderOrg();
      toast(`Saved as a new document: "${name}". It's in Recent.`, 4500);
    } catch (err) { console.error(err); toast('Could not save those pages: ' + err.message, 5000); }
    finally { busy(''); }
  };
  const shortRange = (nums) => nums.reduce((acc, n, i) => {
    if (i && n === nums[i - 1] + 1) { acc[acc.length - 1][1] = n; } else acc.push([n, n]);
    return acc;
  }, []).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');

  // Build a PDF from page entries. carry: keep signatures and marks movable on pages that
  // are only moved; pages that are rotated or split (or all, for a separate copy) get their
  // marks drawn into the page, because a mark can't turn with the page.
  async function buildFromEntries(entries, { carry }) {
    const { PDFDocument, degrees } = PDFLib;
    const st = QS.state();
    const ser = QS.serialItems();
    const marked = (i) => ser.some((it) => it.page === i) || st.inks.some((k) => k.page === i);
    const fixIn = new Set(entries.filter((e) => e.src === 'cur' && marked(e.index) && (!carry || e.rot || e.half)).map((e) => e.index));
    const curBytes = fixIn.size ? await QS.buildPdf({ onlyPages: fixIn }) : st.pdfBytes;
    const docs = new Map();
    const getDoc = async (src) => {
      if (!docs.has(src)) docs.set(src, await PDFDocument.load(src === 'cur' ? curBytes : org.sources.get(src).bytes, { ignoreEncryption: true }));
      return docs.get(src);
    };
    const out = await PDFDocument.create();
    const items = [], inks = [], carried = new Set();
    for (const e of entries) {
      const [p] = await out.copyPages(await getDoc(e.src), [e.index]);
      out.addPage(p);
      const ni = out.getPageCount() - 1;
      const tot = norm(p.getRotation().angle + e.rot);
      if (e.rot) p.setRotation(degrees(tot));
      if (e.half) {
        const box = p.getCropBox();
        const dw = tot % 180 ? box.height : box.width, dh = tot % 180 ? box.width : box.height;
        const x0 = e.half === 'L' ? 0 : dw / 2;
        const a = QS.toPdf(x0, 0, box, tot), b = QS.toPdf(x0 + dw / 2, dh, box, tot);
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
        p.setMediaBox(x, y, w, h); p.setCropBox(x, y, w, h);
      }
      if (carry && e.src === 'cur' && !fixIn.has(e.index) && !carried.has(e.index)) {
        carried.add(e.index);
        ser.filter((it) => it.page === e.index).forEach((it) => items.push({ ...it, page: ni }));
        st.inks.filter((k) => k.page === e.index).forEach((k) => inks.push({ ...k, page: ni }));
      }
    }
    return { bytes: await out.save(), items, inks, fixed: fixIn.size };
  }

  async function saveOrg() {
    if (!org) return;
    if (!org.dirty) { leaveOrg(false); return; }
    busy('Saving the pages…');
    try {
      const { bytes, items, inks, fixed } = await buildFromEntries(org.entries, { carry: true });
      org = null;
      await QS.replaceDocument(bytes, items, inks, 'Page changes');
      toast(fixed ? 'Pages saved. Marks on rotated or split pages are now part of the page.' : 'Pages saved', 4000);
    } catch (err) { console.error(err); toast('Could not save the pages: ' + err.message, 5000); }
    finally { busy(''); }
  }
  function leaveOrg(ask) {
    if (ask && org && org.dirty && !confirm('Leave without saving the page changes?')) return false;
    org = null;
    QS.show('editor');
    return true;
  }
  $('orgApply').onclick = saveOrg;
  $('orgBack').onclick = () => leaveOrg(true);

  // ---------- photos and scanning ----------
  async function fileToCanvas(file, maxSide) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = el('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    return c;
  }
  // Pictures to PDF: each on its own page, 8.5 inches wide, as tall as the picture.
  async function canvasesToPdf(canvases) {
    const doc = await PDFLib.PDFDocument.create();
    for (const c of canvases) {
      const img = await doc.embedJpg(await QS.canvasBytes(c, 'image/jpeg', 0.85));
      let W = 612, H = 612 * c.height / c.width;
      if (H > 14000) { W *= 14000 / H; H = 14000; }
      doc.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
    }
    return doc.save();
  }

  // Filters. 'clean' evens out shadows and uneven light (each pixel divided by the
  // paper's brightness around it) so paper turns white; gray and bw build on it.
  function applyFilter(src, kind) {
    if (kind === 'original') return src;
    const W = src.width, H = src.height;
    const c = el('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    const img = ctx.getImageData(0, 0, W, H), d = img.data;
    // paper brightness: shrink, take the brightest nearby (drops the writing), blur back up
    const sw = Math.max(8, Math.round(W / 24)), sh = Math.max(8, Math.round(H / 24));
    const small = el('canvas'); small.width = sw; small.height = sh;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(src, 0, 0, sw, sh);
    let bg = sctx.getImageData(0, 0, sw, sh);
    for (let pass = 0; pass < 2; pass++) {
      const s = bg.data, o = new Uint8ClampedArray(s.length);
      for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let ch = 0; ch < 3; ch++) {
        let m = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(sw - 1, Math.max(0, x + dx)), yy = Math.min(sh - 1, Math.max(0, y + dy));
          m = Math.max(m, s[(yy * sw + xx) * 4 + ch]);
        }
        o[(y * sw + x) * 4 + ch] = m; o[(y * sw + x) * 4 + 3] = 255;
      }
      bg = new ImageData(o, sw, sh);
    }
    sctx.putImageData(bg, 0, 0);
    const big = el('canvas'); big.width = W; big.height = H;
    const bctx = big.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingQuality = 'high';
    bctx.filter = 'blur(2px)';
    bctx.drawImage(small, 0, 0, W, H);
    const b = bctx.getImageData(0, 0, W, H).data;
    const gray = kind === 'gray' || kind === 'bw';
    const lum = new Uint8ClampedArray(W * H);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      for (let ch = 0; ch < 3; ch++) {
        const v = d[i + ch] / Math.max(40, b[i + ch]) * 255;
        d[i + ch] = Math.min(255, Math.max(0, (v - 20) * 1.12)); // a little contrast, white paper
      }
      const r0 = d[i], g0 = d[i + 1], b0 = d[i + 2];
      if (gray) {
        const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        d[i] = d[i + 1] = d[i + 2] = l; lum[p] = l;
        // Black & white: a light, strongly colored patch is a highlighter or a colored box,
        // which turns to paper (as CamScanner does), not a black block. Pen ink, even blue or
        // red, is darker than this and stays ink.
        if (kind === 'bw') {
          const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0);
          if (l > 120 && mx - mn > 50) lum[p] = 255;
        }
      }
    }
    if (kind === 'bw') {
      // ink vs paper, judged against the area around each pixel (handles faint writing)
      const ii = new Uint32Array((W + 1) * (H + 1));
      for (let y = 1; y <= H; y++) {
        let row = 0;
        for (let x = 1; x <= W; x++) { row += lum[(y - 1) * W + x - 1]; ii[y * (W + 1) + x] = ii[(y - 1) * (W + 1) + x] + row; }
      }
      const r = Math.max(8, Math.round(W / 24));
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
        const n = (x1 - x0) * (y1 - y0);
        const sum = ii[y1 * (W + 1) + x1] - ii[y0 * (W + 1) + x1] - ii[y1 * (W + 1) + x0] + ii[y0 * (W + 1) + x0];
        const v = lum[y * W + x] * n < sum * 0.9 ? 0 : 255; // 0.9 keeps faint lines and hatching (tried on his scan, 2026-12-08)
        const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = v;
      }
      clearEdgeBlobs(d, W, H);
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  // After black & white: a dark mass touching the edge of the picture is what the crop left
  // of the table, a hand or a finger, not the page. It turns to paper. Lines touching the
  // edge (a form's frame) stay: only parts thicker on average than a line are cleared.
  function clearEdgeBlobs(d, W, H) {
    const N = W * H;
    const seen = new Uint8Array(N);
    const stack = new Int32Array(N);
    const comp = new Int32Array(N);
    const thick = Math.max(6, Math.round(Math.min(W, H) / 120));
    const ink = (p) => d[p * 4] === 0;
    const flood = (start) => {
      let sp = 0, n = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
      stack[sp++] = start; seen[start] = 1;
      while (sp) {
        const p = stack[--sp]; comp[n++] = p;
        const x = p % W, y = (p - x) / W;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && !seen[p - 1] && ink(p - 1)) { seen[p - 1] = 1; stack[sp++] = p - 1; }
        if (x < W - 1 && !seen[p + 1] && ink(p + 1)) { seen[p + 1] = 1; stack[sp++] = p + 1; }
        if (y > 0 && !seen[p - W] && ink(p - W)) { seen[p - W] = 1; stack[sp++] = p - W; }
        if (y < H - 1 && !seen[p + W] && ink(p + W)) { seen[p + W] = 1; stack[sp++] = p + W; }
      }
      if (n / Math.max(x1 - x0 + 1, y1 - y0 + 1) > thick) {
        for (let k = 0; k < n; k++) { const o = comp[k] * 4; d[o] = d[o + 1] = d[o + 2] = 255; }
      }
    };
    // Start from a band along the edges (2%), not only the outermost pixels: the shadow of a
    // curled edge is often split from the edge by a hairline of paper.
    const band = Math.max(2, Math.round(Math.min(W, H) * 0.02));
    for (let y = 0; y < H; y++) {
      const inBand = y < band || y >= H - band;
      for (let x = 0; x < W; x++) {
        if (!inBand && x >= band && x < W - band) { x = W - band - 1; continue; }
        const q = y * W + x;
        if (!seen[q] && ink(q)) flood(q);
      }
    }
  }

  // ---------- a scan's look (2026-12-08) ----------
  // His ask, with CamScanner beside our scan: "auto crops and Auto filters to make a nice
  // clean black and white picture". A scan from the app's scanner arrives through
  // QS.hooks.scanArrived (app.js, ?scanned= on the launch) and gets the last look he picked,
  // black & white to start. The scan as it came is kept with the document (scanOriginal), so
  // another look always starts from it; Undo goes back one step. Tools → Scan look works on
  // any document (from its own pages when there is no original).
  const LOOK_KEY = 'qs.scanLook';
  const LOOKS = [['bw', 'Black & white'], ['clean', 'Clean color'], ['gray', 'Gray'], ['original', 'As scanned']];
  const getLook = () => { try { return localStorage.getItem(LOOK_KEY) || 'bw'; } catch (e) { return 'bw'; } };
  const lookName = (k) => (LOOKS.find((l) => l[0] === k) || LOOKS[0])[1];
  async function renderBytes(bytes, maxSide = 2200) {
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const out = [];
    try {
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const v1 = page.getViewport({ scale: 1 });
        const v = page.getViewport({ scale: Math.min(4, maxSide / Math.max(v1.width, v1.height)) });
        const c = el('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: v }).promise;
        out.push({ canvas: c, w: v1.width, h: v1.height });
      }
    } finally { try { doc.destroy(); } catch (e) { /* ignore */ } }
    return out;
  }
  async function lookPdf(bytes, look) {
    busy('Cleaning up the scan…');
    const pages = await renderBytes(bytes);
    const doc = await PDFLib.PDFDocument.create();
    for (const [i, pg] of pages.entries()) {
      busy(pages.length > 1 ? `Cleaning up page ${i + 1} of ${pages.length}…` : 'Cleaning up the scan…');
      await new Promise((r) => setTimeout(r, 0));
      const c = applyFilter(pg.canvas, look);
      const img = await doc.embedJpg(await QS.canvasBytes(c, 'image/jpeg', look === 'bw' ? 0.8 : 0.85));
      doc.addPage([pg.w, pg.h]).drawImage(img, { x: 0, y: 0, width: pg.w, height: pg.h });
    }
    return doc.save();
  }
  async function scanOriginal() {
    const rec = await QS.getRecord().catch(() => null);
    return rec && rec.scanOriginal ? new Uint8Array(await rec.scanOriginal.arrayBuffer()) : null;
  }
  async function setLook(look) {
    const st = QS.state();
    if (!st.docId) { toast('This document is not saved on this phone'); return false; }
    try {
      const original = await scanOriginal();
      const src = original || st.pdfBytes.slice();
      const bytes = look === 'original' ? src : await lookPdf(src, look);
      busy('Saving…');
      await QS.replaceDocument(bytes, QS.serialItems(), st.inks, 'Scan look: ' + lookName(look));
      try { localStorage.setItem(LOOK_KEY, look); } catch (e) { /* ignore */ }
      return true;
    } catch (e) { console.error(e); toast('Could not change the look: ' + e.message, 5000); return false; }
    finally { busy(''); }
  }
  async function openLook() {
    const has = !!(await scanOriginal());
    let pick = getLook();
    sheet('Scan look', [
      note(has ? 'How the scan looks. Each choice starts from the scan as it came, so you can switch any time.'
        : 'Makes the pages look like a clean scan: white paper, dark writing.'),
      chips(has ? LOOKS : LOOKS.filter((l) => l[0] !== 'original'), pick, (v) => { pick = v; }, 'wrap'),
      btn('Apply', async () => { closeSheet(); if (await setLook(pick)) toast(`Look: ${lookName(pick)}`, 2500); }, 'primary big'),
      btn('Cancel', closeSheet, 'ghost wide')
    ]);
  }
  QS.hooks.scanArrived = async () => {
    const st = QS.state();
    if (!st.docId || !st.pdfBytes) return;
    try { await QS.patchRecord({ scanOriginal: new Blob([st.pdfBytes.slice()], { type: 'application/pdf' }) }); } catch (e) { /* the look still works on the pages */ }
    const look = getLook();
    if (look !== 'original' && !(await setLook(look))) return;
    toast(look === 'original' ? 'Your scan is open' : `Scan cleaned up: ${lookName(look)}`, 7000, { label: 'Change look', fn: openLook });
  };
  QS.hooks.noScan = (why) => {
    toast('Your scan did not come through' + (why ? ': ' + why : '') + '. Please scan again.', 15000, { label: 'Scan again', fn: () => $('scanBtn').click() });
  };

  let photos = [];          // [{ canvas, thumb }]
  let photoFilter = 'clean';
  let photoNote = '';
  async function addPhotoFiles(files) {
    if (!files.length) return;
    busy('Reading the photos…');
    try {
      for (const f of files) {
        try {
          const canvas = await fileToCanvas(f, 2400);
          const t = el('canvas'); const s = 160 / Math.max(canvas.width, canvas.height);
          t.width = Math.round(canvas.width * s); t.height = Math.round(canvas.height * s);
          t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
          photos.push({ canvas, thumb: t.toDataURL('image/jpeg', 0.8) });
        } catch (err) { console.error(err); toast(`Could not read "${f.name}". Use JPEG or PNG photos.`, 4500); }
      }
    } finally { busy(''); }
    renderPhotos();
  }
  $('photoInput').onchange = (ev) => { const f = [...ev.target.files]; ev.target.value = ''; addPhotoFiles(f); };
  $('cameraInput').onchange = (ev) => { const f = [...ev.target.files]; ev.target.value = ''; addPhotoFiles(f); };

  function renderPhotos() {
    const strip = el('div', 'photo-strip');
    if (!photos.length) strip.append(el('p', 'muted small', 'No pages yet. Take a photo or add some.'));
    photos.forEach((p, i) => {
      const cell = el('div', 'photo-cell');
      const im = el('img'); im.src = p.thumb; im.alt = `Page ${i + 1}`;
      const x = btn('×', () => { photos.splice(i, 1); renderPhotos(); }, 'photo-x'); x.setAttribute('aria-label', `Remove page ${i + 1}`);
      cell.append(im, el('span', 'photo-num', String(i + 1)), x);
      strip.append(cell);
    });
    const add = el('div', 'two');
    add.append(btn('📷 Take photo', () => $('cameraInput').click()), btn('🖼 Add photos', () => $('photoInput').click()));
    const make = btn(photos.length ? `Make PDF (${photos.length} page${photos.length === 1 ? '' : 's'})` : 'Make PDF', makePhotoPdf, 'primary big');
    make.disabled = !photos.length;
    sheet('Photos to PDF', [
      photoNote ? note(photoNote) : null,
      strip, add,
      label('Look'),
      chips([['clean', 'Clean'], ['original', 'Original'], ['gray', 'Gray'], ['bw', 'Black & white']], photoFilter, (v) => { photoFilter = v; }),
      note('Clean evens out shadows and makes the paper white.'),
      make,
      btn('Cancel', () => { photos = []; closeSheet(); }, 'ghost wide')
    ]);
  }
  async function makePhotoPdf() {
    if (!photos.length) return;
    busy('Making the PDF…');
    try {
      const pages = [];
      for (let i = 0; i < photos.length; i++) { busy(`Cleaning up page ${i + 1} of ${photos.length}…`); pages.push(applyFilter(photos[i].canvas, photoFilter)); }
      busy('Making the PDF…');
      const bytes = await canvasesToPdf(pages);
      photos = []; closeSheet();
      busy('');
      await QS.openPdf(bytes, `Scan ${dateName()}.pdf`);
    } catch (err) { console.error(err); toast('Could not make the PDF: ' + err.message, 5000); }
    finally { busy(''); }
  }
  function openPhotos(o = {}) {
    photos = []; photoNote = o.note || '';
    renderPhotos();
    if (o.pick === 'camera') $('cameraInput').click();
    else if (o.pick === 'gallery') $('photoInput').click();
  }
  $('photosBtn').onclick = () => openPhotos({ pick: 'gallery' });

  // Scan (2026-12-08, fixed the same day after his "I didn't see that"): on ANY Android phone
  // the button asks Android for Google's document scanner in the Quick Sign app (edges,
  // cropping, straightening, shadows, stains and fingers), and the finished PDF comes back
  // like "Open with". It used to ask only when the page could tell it was inside the app
  // (document.referrer from Chrome), and anything else (the old Chrome-installed icon, a
  // referrer Chrome did not send) got plain camera photos with no edge finding. Now the
  // check does not matter: if the app is installed Android opens the scanner from anywhere;
  // if it is not, Chrome opens ?scan=photos (SCAN_FALLBACK) and the page offers photos and
  // says why. Not Android (a computer, an iPhone): camera photos, and Clean evens the light.
  const onAndroid = () => /Android/i.test(navigator.userAgent || '');
  QS.hooks.navigate = (url) => { location.href = url; };
  if (onAndroid()) $('scanSub').textContent = 'Finds the edges, flattens the page, removes shadows';
  $('scanBtn').onclick = () => {
    if (!onAndroid()) {
      openPhotos({ pick: 'camera', note: 'Tip: the Quick Sign Android app scans with automatic edges and removes shadows and fingers.' });
      return;
    }
    // The scanner covers the page (hidden), or our own see-through screen takes the focus
    // first while Google's scanner loads (blur). Either means it opened.
    let left = false;
    const onLeave = () => { left = true; };
    const onHide = () => { if (document.hidden) left = true; };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('blur', onLeave);
    window.addEventListener('pagehide', onLeave);
    QS.report('scan-pressed', {});
    QS.hooks.navigate(SCAN_INTENT);
    setTimeout(() => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('pagehide', onLeave);
      if (!left) QS.report('scan-did-not-open', {});
      if (!left) openPhotos({ note: 'The scanner did not open. Install the latest Quick Sign app to use it. You can take photos instead.' });
    }, 4000);
  };
  // Chrome came back here because the Quick Sign app is not installed.
  if (new URLSearchParams(location.search).get('scan') === 'photos') {
    history.replaceState(null, '', location.pathname);
    openPhotos({ note: "The scanner that finds the edges and removes shadows is in the Quick Sign Android app, which is not installed here. You can take photos instead: Clean evens out the light." });
  }

  // ---------- ID card copy ----------
  function openIdCard() {
    const n = QS.state().pages.length;
    let front = 0, back = n > 1 ? 1 : -1;
    const opts = [...Array(n)].map((_, i) => [i, `Page ${i + 1}`]);
    sheet('ID card copy', [
      note('Puts the front and back of an ID, license or insurance card on one page at the real card size, ready to print or send. Scan the front and the back first.'),
      label('Front'), chips(opts, front, (v) => { front = v; }, 'wrap'),
      label('Back'), chips([[-1, 'None'], ...opts], back, (v) => { back = v; }, 'wrap'),
      btn('Make the copy', () => { closeSheet(); makeIdCard(front, back); }, 'primary big'),
      btn('Cancel', closeSheet, 'ghost wide')
    ]);
  }
  async function makeIdCard(fi, bi) {
    busy('Making the ID copy…');
    try {
      const st = QS.state();
      const doc = await PDFLib.PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const CARD_L = 243, CARD_S = 153; // 3.375 x 2.125 inches, the size of a credit card / ID
      let top = 792 - 90;
      for (const i of [fi, bi].filter((x) => x >= 0)) {
        const pg = st.pages[i];
        const S = Math.min(4, 1600 / Math.max(pg.w, pg.h));
        const c = await QS.composePage(i, S, { extras: false });
        const img = await doc.embedJpg(await QS.canvasBytes(c, 'image/jpeg', 0.92));
        const portrait = c.height > c.width;
        const bw = portrait ? CARD_S : CARD_L, bh = portrait ? CARD_L : CARD_S;
        const k = Math.min(bw / c.width, bh / c.height), w = c.width * k, h = c.height * k;
        page.drawImage(img, { x: (612 - w) / 2, y: top - h, width: w, height: h });
        // a thin cut line around each card
        page.drawRectangle({ x: (612 - w) / 2, y: top - h, width: w, height: h, borderColor: PDFLib.rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
        top -= h + 36;
      }
      const bytes = await doc.save();
      busy('');
      await QS.openPdf(bytes, `${QS.baseName()} ID copy.pdf`);
      toast('Printed at 100% size, the card is its real size', 4000);
    } catch (err) { console.error(err); toast('Could not make the ID copy: ' + err.message, 5000); }
    finally { busy(''); }
  }

  // ---------- reading text (OCR) ----------
  const OCR_LANGS = [['eng', 'English'], ['spa', 'Español'], ['por', 'Português']];
  let tess = null; // { lang, worker, progress }
  async function ocrWorker(lang, onProgress) {
    await loadScript('vendor/tesseract/tesseract.min.js');
    if (tess && tess.lang === lang) { tess.progress = onProgress; return tess.worker; }
    if (tess) { try { await tess.worker.terminate(); } catch (e) { /* ignore */ } tess = null; }
    const base = new URL('vendor/tesseract/', location.href).href;
    const t = { lang, progress: onProgress, worker: null };
    t.worker = await Tesseract.createWorker(lang, 1 /* LSTM only */, {
      workerPath: base + 'worker.min.js',
      corePath: base + 'tesseract-core-simd-lstm.wasm.js',
      langPath: base + 'lang',
      gzip: true,
      logger: (m) => t.progress && t.progress(m)
    });
    tess = t;
    return t.worker;
  }
  async function pageText(i) {
    const tc = await QS.state().pages[i].pdfPage.getTextContent();
    let s = '';
    for (const it of tc.items) { s += it.str; s += it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : ''); }
    return s.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  const hasText = (s) => s.replace(/\s/g, '').length >= 20;

  // Invisible words placed where Tesseract saw them, so the page can be searched and copied.
  function addInvisibleText(doc, font, pi, data, S) {
    const { pushGraphicsState, popGraphicsState, setTextRenderingMode, TextRenderingMode, setCharacterSqueeze, degrees } = PDFLib;
    const page = doc.getPage(pi);
    const rot = norm(page.getRotation().angle), box = page.getCropBox();
    page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
    let words = 0;
    for (const block of data.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) {
      const lb = line.bbox, lh = (lb.y1 - lb.y0) / S;
      if (!(lh > 0)) continue;
      const size = Math.max(2, lh * 0.78), baseY = lb.y1 / S - lh * 0.16;
      for (const w of line.words || []) {
        const t = QS.safeText(String(w.text || '').trim());
        if (!t) continue;
        const x0 = w.bbox.x0 / S, ww = (w.bbox.x1 - w.bbox.x0) / S, nat = font.widthOfTextAtSize(t, size);
        if (!(ww > 0) || !(nat > 0)) continue;
        page.pushOperators(setCharacterSqueeze(Math.max(10, Math.min(500, ww / nat * 100))));
        const p = QS.toPdf(x0, baseY, box, rot);
        page.drawText(t + ' ', { x: p.x, y: p.y, size, font, rotate: degrees(rot) });
        words++;
      }
    }
    page.pushOperators(setCharacterSqueeze(100), popGraphicsState());
    return words;
  }

  // Reads every page that has no text yet. Returns how many pages were read.
  async function readPages(lang) {
    const st = QS.state();
    if (!st.docId) { toast('This document is not saved on this phone'); return 0; }
    busy('Checking the pages…');
    const todo = [];
    try { for (let i = 0; i < st.pages.length; i++) if (!hasText(await pageText(i))) todo.push(i); }
    catch (err) { busy(''); toast('Could not check the pages: ' + err.message, 5000); return 0; }
    if (!todo.length) { busy(''); toast('Every page already has text you can search and copy', 3500); return 0; }
    let stop = false;
    stopButton(() => { stop = true; busy('Stopping…'); });
    try {
      let step = '';
      const worker = await ocrWorker(lang, (m) => {
        if (m.status === 'loading language traineddata' || m.status === 'loading tesseract core') busy(`Getting the reader ready (once)… ${Math.round((m.progress || 0) * 100)}%`);
        else if (m.status === 'recognizing text' && step) busy(`${step} ${Math.round((m.progress || 0) * 100)}%`);
      });
      const rec = await QS.getRecord();
      const prior = rec && rec.ocr ? rec.ocr.pages || [] : [];
      const texts = [...prior];
      const { PDFDocument, StandardFonts } = PDFLib;
      const doc = await PDFDocument.load(st.pdfBytes, { ignoreEncryption: true });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      let done = 0, words = 0;
      for (const [n, i] of todo.entries()) {
        if (stop) break;
        step = `Reading page ${i + 1}${todo.length > 1 ? ` (${n + 1} of ${todo.length})` : ''}…`;
        busy(step);
        const pg = st.pages[i];
        const S = Math.min(4.2, Math.sqrt(8e6 / (pg.w * pg.h)));
        const c = await QS.composePage(i, S, { marks: false, extras: false });
        // Even out shadows first: the reader decides ink vs paper for the whole page at
        // once, so a shadow across part of a photo hides the words in it.
        const clean = applyFilter(c, 'gray');
        const { data } = await worker.recognize(clean, {}, { blocks: true, text: true });
        c.width = c.height = 0; clean.width = clean.height = 0;
        words += addInvisibleText(doc, font, i, data, S);
        texts[i] = (data.text || '').trim();
        done++;
      }
      stopButton(null);
      if (!done) { toast('Stopped'); return 0; }
      busy('Saving…');
      const bytes = await doc.save();
      await QS.replaceDocument(bytes, QS.serialItems(), st.inks, 'Made searchable', { ocr: { lang, pages: texts } });
      toast(words ? `Read ${done} page${done === 1 ? '' : 's'}${stop ? ' (stopped early)' : ''}. You can search and copy the text now.` : 'No words were found on those pages.', 4500);
      return done;
    } catch (err) {
      console.error(err); toast('Could not read the pages: ' + err.message, 6000); return 0;
    } finally { stopButton(null); busy(''); }
  }

  function openOcr(after) {
    let lang = localStorage.getItem('qs.ocrLang') || 'eng';
    sheet('Make searchable', [
      note('Reads the words on scanned pages so you can search them and copy them. It all happens on this phone. The first time, it downloads its reader (about 7 MB) once.'),
      label('Language of the document'),
      chips(OCR_LANGS, lang, (v) => { lang = v; try { localStorage.setItem('qs.ocrLang', v); } catch (e) { /* ignore */ } }),
      btn('Read the pages', async () => { closeSheet(); const n = await readPages(lang); if (after && n) after(); }, 'primary big'),
      btn('Cancel', closeSheet, 'ghost wide')
    ]);
  }

  async function openCopyText() {
    const st = QS.state();
    busy('Getting the text…');
    let parts = [], missing = 0;
    try {
      const rec = await QS.getRecord();
      const ocr = rec && rec.ocr ? rec.ocr.pages || [] : [];
      for (let i = 0; i < st.pages.length; i++) {
        let s = await pageText(i);
        if (!hasText(s) && ocr[i]) s = ocr[i];
        if (!hasText(s)) missing++;
        parts.push(s);
      }
    } catch (err) { toast('Could not get the text: ' + err.message, 5000); return; }
    finally { busy(''); }
    const multi = st.pages.length > 1;
    const text = parts.map((s, i) => (multi ? `--- Page ${i + 1} ---\n` : '') + (s || '(no words on this page)')).join('\n\n');
    const box = el('textarea', 'text-out'); box.readOnly = true; box.value = text;
    const copy = btn('Copy', async () => {
      try { await navigator.clipboard.writeText(text); toast('Copied'); }
      catch (e) { box.select(); document.execCommand && document.execCommand('copy'); toast('Copied'); }
    }, 'primary');
    const share = btn('Share as text', async () => {
      const f = new File([text], QS.baseName() + '.txt', { type: 'text/plain' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (e) { /* cancelled */ } }
      else { QS.openSheet([f], 'Text ready'); }
    });
    const row = el('div', 'two'); row.append(copy, share);
    sheet('Copy text', [
      missing ? note(`${missing} page${missing === 1 ? ' is a picture' : 's are pictures'} with no words to copy yet.`) : null,
      missing ? btn('Read them first', () => { closeSheet(); openOcr(openCopyText); }, 'big') : null,
      box, row,
      btn('Close', closeSheet, 'ghost wide')
    ]);
  }

  // ---------- watermark & page numbers ----------
  function openWatermark() {
    const had = QS.state().settings.wm;
    const wm = { text: 'COPY', color: 'gray', opacity: 0.25, size: 'm', diagonal: true, ...(had || {}) };
    const apply = () => { if (wm.text.trim()) QS.setSettings({ wm: { ...wm, text: wm.text.trim().slice(0, 40) } }); };
    const inp = el('input'); inp.type = 'text'; inp.className = 'opt-input'; inp.value = wm.text; inp.maxLength = 40;
    inp.oninput = () => { wm.text = inp.value; apply(); };
    apply();
    sheet('Watermark', [
      note('Shows on every page now, and goes into the PDF and JPEG when you export. Change or remove it any time.'),
      label('Words'), inp,
      label('Color'), chips([['gray', 'Gray'], ['red', 'Red'], ['blue', 'Blue']], wm.color, (v) => { wm.color = v; apply(); }),
      label('Strength'), chips([[0.15, 'Light'], [0.25, 'Medium'], [0.4, 'Strong']], wm.opacity, (v) => { wm.opacity = v; apply(); }),
      label('Size'), chips([['s', 'Small'], ['m', 'Medium'], ['l', 'Large']], wm.size, (v) => { wm.size = v; apply(); }),
      label('Direction'), chips([[true, 'Across'], [false, 'Straight']], wm.diagonal, (v) => { wm.diagonal = v; apply(); }),
      btn('Done', closeSheet, 'primary big'),
      btn('Remove watermark', () => { QS.setSettings({ wm: null }); closeSheet(); toast('Watermark removed'); }, 'ghost wide danger-btn')
    ]);
  }
  function openPageNumbers() {
    const pn = { pos: 'bc', fmt: 'nof', start: 1, ...(QS.state().settings.pn || {}) };
    const apply = () => QS.setSettings({ pn: { ...pn } });
    apply();
    const start = el('input'); start.type = 'number'; start.min = '1'; start.value = pn.start; start.className = 'opt-input narrow';
    start.oninput = () => { const v = parseInt(start.value, 10); if (v >= 1 && v < 10000) { pn.start = v; apply(); } };
    sheet('Page numbers', [
      note('Shows on every page now, and goes into the PDF and JPEG when you export.'),
      label('Where'), chips([['bc', 'Bottom middle'], ['br', 'Bottom right'], ['tr', 'Top right']], pn.pos, (v) => { pn.pos = v; apply(); }),
      label('Style'), chips([['n', '1'], ['nof', '1 of 5'], ['page', 'Page 1 of 5']], pn.fmt, (v) => { pn.fmt = v; apply(); }),
      label('First number'), start,
      btn('Done', closeSheet, 'primary big'),
      btn('Remove page numbers', () => { QS.setSettings({ pn: null }); closeSheet(); toast('Page numbers removed'); }, 'ghost wide danger-btn')
    ]);
  }

  // ---------- qpdf: passwords and tidying the file ----------
  async function runQpdf(input, args) {
    await loadScript('vendor/qpdf/qpdf.js');
    const factory = window.Module;
    if (typeof factory !== 'function') throw new Error('The PDF tool did not load');
    const errs = [];
    // This qpdf build ignores print/printErr and binds console.log/error when it starts, so
    // its messages ("invalid password") are caught by swapping the console around it.
    const keep = { log: console.log, error: console.error };
    console.log = () => {};
    console.error = (...a) => errs.push(a.join(' '));
    let code;
    try {
      const q = await factory({ locateFile: () => new URL('vendor/qpdf/qpdf.wasm', location.href).href, noInitialRun: true });
      q.FS.writeFile('/in.pdf', input);
      try { code = q.callMain(['/in.pdf', ...args, '/out.pdf']); }
      catch (e) { code = typeof e === 'object' && e && 'status' in e ? e.status : -1; if (code === -1) errs.push(String(e && e.message || e)); }
      if (code === 0 || code === 3) return q.FS.readFile('/out.pdf');
    } finally { console.log = keep.log; console.error = keep.error; }
    // qpdf exits 0 when all is well and 3 when it finished with warnings; anything else failed
    throw new Error(errs.join(' ').replace(/this\.program:\s*/g, '').replace(/\s+/g, ' ').trim() || `qpdf stopped (${code})`);
  }

  function askPassword(title, message, { confirmIt = false, action = 'OK' } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; closeSheet(); resolve(v); };
      const pw = el('input'); pw.type = 'password'; pw.className = 'opt-input'; pw.autocomplete = 'new-password'; pw.placeholder = 'Password';
      const pw2 = el('input'); pw2.type = 'password'; pw2.className = 'opt-input'; pw2.autocomplete = 'new-password'; pw2.placeholder = 'Type it again';
      const showRow = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox';
      cb.onchange = () => { pw.type = pw2.type = cb.checked ? 'text' : 'password'; };
      showRow.append(cb, document.createTextNode(' Show password'));
      const ok = btn(action, () => {
        if (!pw.value) { toast('Type a password'); return; }
        if (confirmIt && pw.value !== pw2.value) { toast('The two passwords are different'); return; }
        finish(pw.value);
      }, 'primary big');
      sheet(title, [note(message), pw, confirmIt ? pw2 : null, showRow, ok, btn('Cancel', () => finish(null), 'ghost wide')]);
      // Back button or tapping outside closes the sheet: treat as cancel
      const watch = setInterval(() => { if ($('toolSheet').hidden) { clearInterval(watch); finish(null); } }, 300);
      setTimeout(() => pw.focus(), 50);
    });
  }

  // A locked PDF being opened: ask for its password and unlock a copy.
  QS.hooks.unlock = async (bytes, name) => {
    let msg = `"${name || 'This PDF'}" is locked. Type its password to open it. Quick Sign keeps an unlocked copy on this phone.`;
    for (let tries = 0; tries < 3; tries++) {
      const pw = await askPassword('Locked PDF', msg, { action: 'Unlock' });
      if (pw == null) return null;
      busy('Unlocking…');
      try { const out = await runQpdf(bytes, ['--password=' + pw, '--decrypt']); busy(''); return out; }
      catch (err) {
        busy('');
        if (!/password/i.test(err.message)) { toast('Could not unlock it: ' + err.message, 5000); return null; }
        msg = 'That password is not right. Try again.';
      }
    }
    toast('Wrong password');
    return null;
  };

  // Smaller PDF: photos inside are saved at about 150 dpi (sharp enough to read and print),
  // then the file is tidied. Words, signatures and drawings stay as they are.
  async function compressPdf(bytes) {
    const { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFNumber, PDFRef } = PDFLib;
    const N = (s) => PDFName.of(s);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const ctx = doc.context;
    const MAX = 1700, Q = 0.72;
    let changed = 0;
    const skip = new Set(['/Length', '/Filter', '/DecodeParms', '/Width', '/Height', '/ColorSpace', '/BitsPerComponent']);
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      const d = obj.dict;
      if (d.get(N('Subtype')) !== N('Image')) continue;
      let f = d.get(N('Filter'));
      if (f instanceof PDFArray) f = f.size() === 1 ? f.get(0) : null;
      if (f !== N('DCTDecode') || d.get(N('Decode')) || d.get(N('ImageMask'))) continue;
      let cs = d.get(N('ColorSpace'));
      if (cs instanceof PDFRef) cs = ctx.lookup(cs);
      let ok = cs === N('DeviceRGB') || cs === N('DeviceGray');
      if (!ok && cs instanceof PDFArray && cs.get(0) === N('ICCBased')) {
        const icc = ctx.lookup(cs.get(1));
        const n = icc && icc.dict && icc.dict.get(N('N'));
        ok = !!n && (n.asNumber() === 1 || n.asNumber() === 3);
      }
      if (!ok) continue;
      const w = d.get(N('Width')).asNumber(), h = d.get(N('Height')).asNumber();
      let bmp;
      try { bmp = await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' })); } catch (e) { continue; }
      const s = Math.min(1, MAX / Math.max(w, h));
      const c = el('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close && bmp.close();
      const out = await QS.canvasBytes(c, 'image/jpeg', Q);
      const cw = c.width, ch = c.height; c.width = c.height = 0;
      if (out.length >= obj.contents.length * 0.9) continue;
      const nd = ctx.obj({});
      for (const [k, v] of d.entries()) if (!skip.has(k.asString())) nd.set(k, v);
      nd.set(N('Width'), PDFNumber.of(cw)); nd.set(N('Height'), PDFNumber.of(ch));
      nd.set(N('ColorSpace'), N('DeviceRGB')); nd.set(N('BitsPerComponent'), PDFNumber.of(8)); nd.set(N('Filter'), N('DCTDecode'));
      ctx.assign(ref, PDFRawStream.of(nd, out));
      changed++;
    }
    let best = changed ? await doc.save({ useObjectStreams: true }) : bytes;
    try {
      const tidy = await runQpdf(best, ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9']);
      if (tidy.length < best.length) best = tidy;
    } catch (err) { console.warn('qpdf tidy skipped:', err); }
    return best;
  }

  QS.hooks.pdfOptions = true;
  $('sheetSmaller').onclick = async () => {
    const f = QS.getExportFiles()[0];
    if (!f) return;
    busy('Making it smaller…');
    try {
      const out = await compressPdf(new Uint8Array(await f.arrayBuffer()));
      if (out.length >= f.size * 0.97) { toast('This PDF is already about as small as it gets', 4000); return; }
      const nf = new File([out], f.name, { type: 'application/pdf' });
      QS.openSheet([nf], `Smaller: ${QS.fmtSize(f.size)} → ${QS.fmtSize(nf.size)}`);
    } catch (err) { console.error(err); toast('Could not make it smaller: ' + err.message, 5000); }
    finally { busy(''); }
  };
  $('sheetLock').onclick = async () => {
    const f = QS.getExportFiles()[0];
    if (!f) return;
    $('sheet').hidden = true;
    const pw = await askPassword('Add a password', 'Anyone opening this PDF will need the password. Write it down: it can\'t be recovered.', { confirmIt: true, action: 'Lock the PDF' });
    if (pw == null) { $('sheet').hidden = false; return; }
    busy('Locking…');
    try {
      const owner = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      const out = await runQpdf(new Uint8Array(await f.arrayBuffer()), ['--encrypt', pw, owner, '256', '--']);
      QS.openSheet([new File([out], f.name, { type: 'application/pdf' })], 'Locked with a password');
    } catch (err) { console.error(err); toast('Could not lock it: ' + err.message, 5000); $('sheet').hidden = false; }
    finally { busy(''); }
  };

  // ---------- QR code reader ----------
  let qrStream = null, qrTimer = null, qrValue = '';
  const stopCam = () => {
    clearTimeout(qrTimer); qrTimer = null;
    if (qrStream) qrStream.getTracks().forEach((t) => t.stop());
    qrStream = null;
    $('qrVideo').srcObject = null;
  };
  function closeQr(fromBack) {
    stopCam();
    if ($('qr').hidden) return;
    $('qr').hidden = true;
    if (!fromBack && history.state && QS.currentScreen() === 'home') history.back();
  }
  function showQr(val) {
    stopCam();
    qrValue = val;
    $('qrText').textContent = val;
    $('qrOpen').hidden = !/^https?:\/\//i.test(val);
    $('qrHint').hidden = true; $('qrResult').hidden = false;
    if (navigator.vibrate) navigator.vibrate(40);
  }
  async function startQr() {
    $('qrResult').hidden = true; $('qrHint').hidden = false;
    $('qrHint').textContent = 'Point the camera at a QR code';
    let det;
    try { det = new BarcodeDetector({ formats: ['qr_code'] }); }
    catch (e) { closeQr(); toast("This browser can't read QR codes. Use Chrome on Android.", 5000); return; }
    try { qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
    catch (e) { closeQr(); toast('The camera is not available: ' + (e.message || e.name), 5000); return; }
    if ($('qr').hidden) { stopCam(); return; }
    const v = $('qrVideo'); v.srcObject = qrStream;
    try { await v.play(); } catch (e) { /* autoplay muted video should play */ }
    const tick = async () => {
      if (!qrStream) return;
      try { const codes = await det.detect(v); if (codes && codes.length) { showQr(codes[0].rawValue); return; } } catch (e) { /* next frame */ }
      qrTimer = setTimeout(tick, 250);
    };
    tick();
  }
  $('qrBtn').onclick = () => {
    if (!('BarcodeDetector' in window)) { toast("This browser can't read QR codes. Use Chrome on Android.", 5000); return; }
    if (!history.state) history.pushState({ qs: 1 }, '');
    $('qr').hidden = false;
    startQr();
  };
  $('qrClose').onclick = () => closeQr(false);
  $('qrAgain').onclick = startQr;
  $('qrOpen').onclick = () => { if (/^https?:\/\//i.test(qrValue)) window.open(qrValue, '_blank', 'noopener'); };
  $('qrCopy').onclick = async () => { try { await navigator.clipboard.writeText(qrValue); toast('Copied'); } catch (e) { toast('Could not copy'); } };
  $('qrShare').onclick = async () => { try { await navigator.share({ text: qrValue }); } catch (e) { /* cancelled */ } };

  // ---------- phone Back button ----------
  QS.hooks.back = () => {
    if (!$('qr').hidden) { closeQr(true); return true; }
    if (!$('toolSheet').hidden) { $('toolSheet').hidden = true; return true; }
    if (QS.currentScreen() === 'organize') { if (!leaveOrg(true)) { /* stayed: app.js restores the history entry */ } return true; }
    return false;
  };
})();
