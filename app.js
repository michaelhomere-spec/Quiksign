/* PDF Quick Sign — open/share a PDF, place your saved signature and text, export PDF or JPEG. */
(() => {
  'use strict';

  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const SIG_KEY = 'qs.signature';
  const SHARE_CACHE = 'quicksign-shared';
  const BASELINE = 0.8465; // baseline position (fraction of font size) for line-height:1 Helvetica/Arial
  const $ = (id) => document.getElementById(id);

  // ---------- state ----------
  let pdfBytes = null;      // original file bytes (Uint8Array)
  let fileName = 'document.pdf';
  let pages = [];           // { el, layer, w, h }  w/h = page size in PDF points, as displayed
  let items = [];           // { id, page, type, x, y, w, h, src, ratio, text, fs, el }
  let selected = null;
  let nextId = 1;
  let exportFiles = [];

  // ---------- small helpers ----------
  const show = (id) => {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
    window.scrollTo(0, 0);
  };
  const toast = (msg, ms = 2500) => {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
  };
  const busy = (msg) => { $('busyMsg').textContent = msg || 'Working…'; $('busy').hidden = !msg; };
  // Saved signatures live only in this phone's browser storage: [{ id, name, src }]
  const SIGS_KEY = 'qs.signatures';
  function getSigs() {
    try {
      const raw = localStorage.getItem(SIGS_KEY);
      if (raw) return JSON.parse(raw);
      const old = localStorage.getItem(SIG_KEY); // from the first version (one signature)
      if (old) {
        const list = [{ id: 's' + Date.now(), name: 'My signature', src: old }];
        localStorage.setItem(SIGS_KEY, JSON.stringify(list));
        localStorage.removeItem(SIG_KEY);
        return list;
      }
    } catch (e) { /* storage unavailable */ }
    return [];
  }
  const saveSigs = (list) => { try { localStorage.setItem(SIGS_KEY, JSON.stringify(list)); return true; } catch (e) { return false; } };
  const baseName = () => fileName.replace(/\.pdf$/i, '') || 'document';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const today = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; };

  function sigCard(s, withActions) {
    const card = document.createElement(withActions ? 'div' : 'button');
    card.className = 'sig-card';
    const n = document.createElement('div'); n.className = 'name'; n.textContent = s.name;
    const im = document.createElement('img'); im.src = s.src; im.alt = s.name;
    card.append(n, im);
    if (withActions) {
      const acts = document.createElement('div'); acts.className = 'acts';
      const mk = (label, fn, cls) => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = fn; acts.append(b); };
      mk('Redraw', () => openPad(s.id, 'sigList'));
      mk('Rename', () => {
        const t = prompt('Name:', s.name); if (!t || !t.trim()) return;
        const list = getSigs(); const x = list.find((y) => y.id === s.id); if (x) { x.name = t.trim(); saveSigs(list); refreshSigLists(); }
      });
      mk('Delete', () => {
        if (!confirm(`Delete "${s.name}"?`)) return;
        saveSigs(getSigs().filter((y) => y.id !== s.id)); refreshSigLists();
      }, 'danger');
      card.append(acts);
    }
    return card;
  }

  function refreshSigLists() {
    const sigs = getSigs();
    const home = $('homeSigs'); home.innerHTML = '';
    sigs.forEach((s) => { const c = sigCard(s, false); c.onclick = () => show('sigList'); home.append(c); });
    const items = $('sigItems'); items.innerHTML = '';
    if (!sigs.length) { const p = document.createElement('p'); p.className = 'muted center'; p.textContent = 'No signatures yet.'; items.append(p); }
    sigs.forEach((s) => items.append(sigCard(s, true)));
    $('sigListBtn').textContent = sigs.length ? `My signatures (${sigs.length})` : 'My signatures';
  }

  // ---------- home ----------
  let editorScroll = 0;
  $('openBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) openPdf(new Uint8Array(await f.arrayBuffer()), f.name);
  };
  $('sigListBtn').onclick = () => { refreshSigLists(); show('sigList'); };
  $('listBack').onclick = () => { refreshSigLists(); show('home'); };
  $('addSigBtn').onclick = () => openPad(null, 'sigList');

  // ---------- signature pad ----------
  const pad = $('pad');
  let padCtx = null, drawing = false, padDirty = false;

  function setupPad() {
    const dpr = window.devicePixelRatio || 1;
    pad.width = pad.clientWidth * dpr;
    pad.height = pad.clientHeight * dpr;
    padCtx = pad.getContext('2d');
    padCtx.lineCap = 'round'; padCtx.lineJoin = 'round';
    padCtx.lineWidth = 3 * dpr; padCtx.strokeStyle = '#111';
    padCtx.clearRect(0, 0, pad.width, pad.height);
    padDirty = false;
  }
  const padPt = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
  pad.addEventListener('pointerdown', (e) => { drawing = true; pad.setPointerCapture(e.pointerId); const [x, y] = padPt(e); padCtx.beginPath(); padCtx.moveTo(x, y); padCtx.lineTo(x + 0.1, y + 0.1); padCtx.stroke(); padDirty = true; });
  pad.addEventListener('pointermove', (e) => { if (!drawing) return; const [x, y] = padPt(e); padCtx.lineTo(x, y); padCtx.stroke(); });
  const endDraw = () => { drawing = false; };
  pad.addEventListener('pointerup', endDraw); pad.addEventListener('pointercancel', endDraw);

  let padEditId = null, padReturn = 'sigList';
  function openPad(editId, returnTo) {
    padEditId = editId; padReturn = returnTo;
    const s = editId ? getSigs().find((x) => x.id === editId) : null;
    $('padTitle').textContent = s ? 'Redraw signature' : 'New signature';
    $('sigName').value = s ? s.name : '';
    if (returnTo === 'editor') editorScroll = window.scrollY;
    show('sigScreen'); setupPad();
  }
  function leavePad() {
    refreshSigLists();
    show(padReturn);
    if (padReturn === 'editor') window.scrollTo(0, editorScroll);
  }

  $('padClear').onclick = setupPad;
  $('sigBack').onclick = leavePad;
  $('padUpload').onclick = () => $('sigFile').click();
  $('sigFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const img = await loadImg(URL.createObjectURL(f));
    setupPad();
    const s = Math.min(pad.width / img.width, pad.height / img.height);
    const w = img.width * s, h = img.height * s;
    padCtx.drawImage(img, (pad.width - w) / 2, (pad.height - h) / 2, w, h);
    // turn a light paper background transparent
    const d = padCtx.getImageData(0, 0, pad.width, pad.height);
    for (let i = 0; i < d.data.length; i += 4) {
      const lum = 0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2];
      if (lum > 200) d.data[i + 3] = 0;
    }
    padCtx.putImageData(d, 0, 0);
    padDirty = true;
  };
  $('padSave').onclick = () => {
    if (!padDirty) { toast('Draw your signature first'); return; }
    const url = trimCanvas(pad);
    if (!url) { toast('Signature is empty'); return; }
    const list = getSigs();
    let name = $('sigName').value.trim();
    let saved;
    if (padEditId && (saved = list.find((x) => x.id === padEditId))) {
      saved.src = url; if (name) saved.name = name;
    } else {
      saved = { id: 's' + Date.now(), name: name || `Signature ${list.length + 1}`, src: url };
      list.push(saved);
    }
    if (!saveSigs(list)) { toast('Could not save on this device'); return; }
    toast('Signature saved');
    leavePad();
    if (padReturn === 'editor') placeSig(saved.src);
  };

  function trimCanvas(c) {
    const ctx = c.getContext('2d');
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return null;
    const pad2 = 6; x0 = Math.max(0, x0 - pad2); y0 = Math.max(0, y0 - pad2);
    x1 = Math.min(width - 1, x1 + pad2); y1 = Math.min(height - 1, y1 + pad2);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  // ---------- open & render PDF ----------
  async function openPdf(bytes, name) {
    busy('Opening PDF…');
    try {
      pdfBytes = bytes; fileName = name || 'document.pdf';
      items = []; selected = null; pages = [];
      $('docName').textContent = fileName;
      const container = $('pages'); container.innerHTML = '';
      show('editor');
      const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      const dpr = window.devicePixelRatio || 1;
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const vp1 = page.getViewport({ scale: 1 });
        const el = document.createElement('div'); el.className = 'page';
        const canvas = document.createElement('canvas');
        const layer = document.createElement('div'); layer.className = 'layer';
        el.append(canvas, layer); container.append(el);
        const cssW = el.clientWidth || 360;
        let scale = (cssW / vp1.width) * dpr;
        const maxPx = 5e6; if (vp1.width * vp1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (vp1.width * vp1.height));
        const vp = page.getViewport({ scale });
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        pages.push({ el, layer, w: vp1.width, h: vp1.height, pdfPage: page });
      }
    } catch (err) {
      console.error(err);
      toast('Could not open this PDF'); show('home');
    } finally { busy(''); }
  }

  async function loadShared() {
    if (!new URLSearchParams(location.search).has('shared')) return;
    history.replaceState(null, '', location.pathname);
    try {
      const cache = await caches.open(SHARE_CACHE);
      const key = new URL('shared.pdf', location.href).href;
      const res = await cache.match(key);
      if (!res) { toast('Shared file not found'); return; }
      const name = decodeURIComponent(res.headers.get('x-file-name') || 'document.pdf');
      const bytes = new Uint8Array(await res.arrayBuffer());
      await cache.delete(key);
      openPdf(bytes, name);
    } catch (err) { console.error(err); toast('Could not read shared file'); }
  }

  // ---------- items on pages ----------
  function visiblePageIndex() {
    const mid = window.innerHeight / 2;
    let best = 0, bestDist = Infinity;
    pages.forEach((p, i) => {
      const r = p.el.getBoundingClientRect();
      const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }

  function centerSpot(pi, w, h) {
    const r = pages[pi].el.getBoundingClientRect();
    const cy = clamp((window.innerHeight / 2 - r.top) / r.height, 0, 1);
    return { x: clamp(0.5 - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)) };
  }

  $('addSig').onclick = () => {
    if (!pages.length) return;
    const sigs = getSigs();
    if (!sigs.length) { toast('Draw a signature first'); openPad(null, 'editor'); return; }
    if (sigs.length === 1) { placeSig(sigs[0].src); return; }
    const list = $('pickerList'); list.innerHTML = '';
    sigs.forEach((s) => { const c = sigCard(s, false); c.onclick = () => { $('picker').hidden = true; placeSig(s.src); }; list.append(c); });
    $('picker').hidden = false;
  };
  $('pickerClose').onclick = () => { $('picker').hidden = true; };
  $('pickerNew').onclick = () => { $('picker').hidden = true; openPad(null, 'editor'); };

  async function placeSig(src) {
    if (!pages.length) return;
    const img = await loadImg(src);
    const pi = visiblePageIndex(), pg = pages[pi];
    const ratio = img.height / img.width;
    const w = 0.3, h = (w * pg.w * ratio) / pg.h;
    addItem({ page: pi, type: 'sig', w, h, src, ratio, ...centerSpot(pi, w, h) });
  };

  function addTextItem(text) {
    if (!pages.length || !text) return;
    const pi = visiblePageIndex();
    const fs = 0.022;
    addItem({ page: pi, type: 'text', text, fs, ...centerSpot(pi, 0.25, 0.03) });
  }
  $('addText').onclick = () => { const t = prompt('Text to add:'); if (t && t.trim()) addTextItem(t); };
  $('addDate').onclick = () => addTextItem(today());

  function addItem(props) {
    const it = { id: nextId++, ...props };
    const el = document.createElement('div');
    el.className = 'item ' + it.type;
    if (it.type === 'sig') { const im = document.createElement('img'); im.src = it.src; im.alt = ''; el.append(im); }
    else { el.append(document.createElement('span')); }
    const del = document.createElement('div'); del.className = 'h del'; del.textContent = '×';
    const rs = document.createElement('div'); rs.className = 'h rs'; rs.textContent = '⤡';
    el.append(del, rs);
    if (it.type === 'text') { const ed = document.createElement('div'); ed.className = 'h ed'; ed.textContent = '✎'; el.append(ed); ed.addEventListener('pointerdown', (e) => { e.stopPropagation(); editText(it); }); }
    it.el = el;
    pages[it.page].layer.append(el);
    items.push(it);
    layoutItem(it);
    bindDrag(it, del, rs);
    select(it);
  }

  function layoutItem(it) {
    const s = it.el.style, pg = pages[it.page];
    s.left = it.x * 100 + '%'; s.top = it.y * 100 + '%';
    if (it.type === 'sig') { s.width = it.w * 100 + '%'; s.height = it.h * 100 + '%'; }
    else {
      it.el.querySelector('span').textContent = it.text;
      s.fontSize = it.fs * pg.el.clientWidth + 'px';
    }
  }

  function editText(it) {
    const t = prompt('Edit text:', it.text);
    if (t === null) return;
    if (!t.trim()) { removeItem(it); return; }
    it.text = t; layoutItem(it);
  }

  function removeItem(it) {
    it.el.remove(); items = items.filter((x) => x !== it);
    if (selected === it) selected = null;
  }

  function select(it) {
    if (selected && selected !== it) selected.el.classList.remove('selected');
    selected = it;
    if (it) it.el.classList.add('selected');
  }

  function bindDrag(it, del, rs) {
    del.addEventListener('pointerdown', (e) => { e.stopPropagation(); removeItem(it); });

    // move
    it.el.addEventListener('pointerdown', (e) => {
      if (e.target === del || e.target === rs || e.target.classList.contains('ed')) return;
      e.preventDefault();
      const wasSelected = selected === it;
      select(it);
      const r = pages[it.page].el.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY, ox = it.x, oy = it.y;
      let moved = false;
      it.el.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = (ev.clientX - sx) / r.width, dy = (ev.clientY - sy) / r.height;
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
        const ir = it.el.getBoundingClientRect();
        it.x = clamp(ox + dx, 0, Math.max(0, 1 - ir.width / r.width));
        it.y = clamp(oy + dy, 0, Math.max(0, 1 - ir.height / r.height));
        layoutItem(it);
      };
      const up = () => {
        it.el.removeEventListener('pointermove', move);
        it.el.removeEventListener('pointerup', up);
        it.el.removeEventListener('pointercancel', up);
        if (!moved && wasSelected && it.type === 'text') editText(it);
      };
      it.el.addEventListener('pointermove', move);
      it.el.addEventListener('pointerup', up);
      it.el.addEventListener('pointercancel', up);
    });

    // resize
    rs.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      const pg = pages[it.page], r = pg.el.getBoundingClientRect();
      const sx = e.clientX, ow = it.w, ofs = it.fs, startW = it.el.getBoundingClientRect().width;
      rs.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = ev.clientX - sx;
        if (it.type === 'sig') {
          it.w = clamp(ow + dx / r.width, 0.05, 1 - it.x);
          it.h = (it.w * pg.w * it.ratio) / pg.h;
        } else {
          const k = Math.max(0.2, (startW + dx) / startW);
          it.fs = clamp(ofs * k, 0.006, 0.2);
        }
        layoutItem(it);
      };
      const up = () => { rs.removeEventListener('pointermove', move); rs.removeEventListener('pointerup', up); rs.removeEventListener('pointercancel', up); };
      rs.addEventListener('pointermove', move); rs.addEventListener('pointerup', up); rs.addEventListener('pointercancel', up);
    });
  }

  $('pages').addEventListener('pointerdown', (e) => { if (!e.target.closest('.item')) select(null); });
  window.addEventListener('resize', () => items.forEach(layoutItem));

  // Item geometry in displayed PDF points (y down from top-left of the page as shown).
  function geom(it) {
    const pg = pages[it.page];
    const L = it.x * pg.w, T = it.y * pg.h;
    if (it.type === 'sig') return { L, T, W: it.w * pg.w, H: it.h * pg.h };
    return { L, T, size: it.fs * pg.w, lines: it.text.split('\n') };
  }

  $('edBack').onclick = () => {
    if (items.length && !confirm('Close without exporting? Your changes will be lost.')) return;
    pdfBytes = null; pages = []; items = []; $('pages').innerHTML = '';
    show('home'); refreshSigLists();
  };

  // ---------- export PDF ----------
  const safeText = (s) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

  // Map a point on the displayed page (points, y down) into the PDF's own coordinates.
  function toPdf(px, py, box, rot) {
    const { x: x0, y: y0, width: W, height: H } = box;
    switch (rot) {
      case 90: return { x: x0 + py, y: y0 + px };
      case 180: return { x: x0 + W - px, y: y0 + py };
      case 270: return { x: x0 + W - py, y: y0 + H - px };
      default: return { x: x0 + px, y: y0 + H - py };
    }
  }

  async function buildPdf() {
    const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const imgCache = new Map();
    const docPages = doc.getPages();
    for (const it of items) {
      const page = docPages[it.page];
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const box = page.getCropBox();
      const g = geom(it);
      if (it.type === 'sig') {
        if (!imgCache.has(it.src)) imgCache.set(it.src, await doc.embedPng(it.src));
        const p = toPdf(g.L, g.T + g.H, box, rot);
        page.drawImage(imgCache.get(it.src), { x: p.x, y: p.y, width: g.W, height: g.H, rotate: degrees(rot) });
      } else {
        g.lines.forEach((line, i) => {
          if (!line) return;
          const p = toPdf(g.L, g.T + g.size * (BASELINE + i), box, rot);
          page.drawText(safeText(line), { x: p.x, y: p.y, size: g.size, font, color: rgb(0, 0, 0), rotate: degrees(rot) });
        });
      }
    }
    return doc.save();
  }

  $('expPdf').onclick = async () => {
    if (!pdfBytes) return;
    select(null); busy('Creating PDF…');
    try {
      const out = await buildPdf();
      openSheet([new File([out], baseName() + '-signed.pdf', { type: 'application/pdf' })], 'PDF ready');
    } catch (err) { console.error(err); toast('PDF export failed: ' + (err.message || err)); }
    finally { busy(''); }
  };

  // ---------- export JPEG ----------
  $('expJpg').onclick = async () => {
    if (!pages.length) return;
    select(null); busy('Creating images…');
    try {
      const files = [];
      const S = 2; // ~144 dpi
      const imgCache = new Map();
      for (let i = 0; i < pages.length; i++) {
        busy(`Creating image ${i + 1} of ${pages.length}…`);
        const pg = pages[i];
        const vp = pg.pdfPage.getViewport({ scale: S });
        const c = document.createElement('canvas');
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await pg.pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
        for (const it of items.filter((x) => x.page === i)) {
          const g = geom(it);
          if (it.type === 'sig') {
            if (!imgCache.has(it.src)) imgCache.set(it.src, await loadImg(it.src));
            ctx.drawImage(imgCache.get(it.src), g.L * S, g.T * S, g.W * S, g.H * S);
          } else {
            ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
            ctx.font = `${g.size * S}px Helvetica, Arial, sans-serif`;
            g.lines.forEach((line, k) => ctx.fillText(line, g.L * S, (g.T + g.size * (BASELINE + k)) * S));
          }
        }
        const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
        const suffix = pages.length > 1 ? `-p${i + 1}` : '';
        files.push(new File([blob], `${baseName()}-signed${suffix}.jpg`, { type: 'image/jpeg' }));
      }
      openSheet(files, files.length > 1 ? `${files.length} JPEGs ready` : 'JPEG ready');
    } catch (err) { console.error(err); toast('JPEG export failed'); }
    finally { busy(''); }
  };

  // ---------- share / save sheet ----------
  function openSheet(files, msg) {
    exportFiles = files;
    $('sheetMsg').textContent = msg;
    $('sheetShare').hidden = !(navigator.canShare && navigator.canShare({ files }));
    $('sheet').hidden = false;
  }
  $('sheetClose').onclick = () => { $('sheet').hidden = true; };
  $('sheetShare').onclick = async () => {
    try { await navigator.share({ files: exportFiles }); }
    catch (err) { if (err.name !== 'AbortError') toast('Share failed — try Save'); }
  };
  $('sheetSave').onclick = () => {
    exportFiles.forEach((f, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f); a.download = f.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }, i * 400));
    toast('Saved to Downloads');
  };

  // ---------- start ----------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  refreshSigLists();
  loadShared();
})();
