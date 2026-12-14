(function () {
  'use strict';

  function readEmbedded() {
    const s = document.getElementById('embedded-state');
    if (!s) return null;
    try { return JSON.parse(s.textContent); } catch (e) { return null; }
  }
  const embedded = readEmbedded();
  // 导出的单文件网页里没有 data.js，用内嵌快照兜底，"恢复默认"也能回到导出时的样子
  const SEED = window.MUSEUM_SEED || (embedded && embedded.state) || { site: {}, identities: [], exhibits: [] };
  const DB_NAME = 'suige-museum-v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const uid = (p) => (p || 'id') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const r4 = (v) => Math.round(v * 10000) / 10000;

  /* ---------- 存储：IndexedDB，失败时退回内存 ---------- */
  let db = null;
  const mem = new Map();
  function openDB() {
    return new Promise((resolve) => {
      if (!window.indexedDB) return resolve(null);
      let req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = () => { const d = req.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }
  function kvGet(key) {
    if (!db) return Promise.resolve(mem.has(key) ? mem.get(key) : undefined);
    return new Promise((resolve) => {
      try {
        const rq = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => resolve(undefined);
      } catch (e) { resolve(undefined); }
    });
  }
  function kvSet(key, val) {
    if (!db) { mem.set(key, val); return Promise.resolve(); }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch (e) { resolve(); }
    });
  }
  function kvDel(key) {
    if (!db) { mem.delete(key); return Promise.resolve(); }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  }

  /* ---------- 状态 ---------- */
  const profile = (embedded && embedded.profile) || 'default';
  const STATE_KEY = 'state:' + profile;
  let state = null;
  let settings = { maskOthers: true };
  let editMode = false;
  const imgCache = new Map();
  const urlCache = new Map();
  const filter = { identity: 'all', tag: 'all', group: 'all', q: '' };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  function persist() { return kvSet(STATE_KEY, { state, settings, savedAt: Date.now() }); }

  /* ---------- 图片页：一件展品 = 一组可以翻页的图片 ---------- */
  const DEFAULT_FOCUS = [0.03, 0.35, 0.9, 0.5];
  const pageImgKey = (exId, i) => exId + '#' + i;
  // 旧数据（展品级 img / blobKey / focus / masks / haos）自动迁移成单页
  function pagesOf(ex) {
    if (!Array.isArray(ex.pages) || !ex.pages.length) {
      const p = { pid: uid('pg'), focus: ex.focus, masks: ex.masks, haos: ex.haos };
      if (ex.blobKey) p.blobKey = ex.blobKey;
      if (ex.img) p.img = ex.img;
      ex.pages = [p];
    }
    ex.pages.forEach(p => {
      if (!p.pid) p.pid = uid('pg');
      p.focus = Array.isArray(p.focus) && p.focus.length === 4 ? p.focus : DEFAULT_FOCUS.slice();
      p.masks = Array.isArray(p.masks) ? p.masks : [];
      p.haos = (Array.isArray(p.haos) ? p.haos : []).map(h => {
        const o = {
          id: h.id || uid('hao'),
          x: r4(clamp(+h.x || 0, 0, 1)),
          y: r4(clamp(+h.y || 0, 0, 1)),
          stars: h.stars == null ? null : clamp(Math.round(+h.stars) || 0, 0, 5),
        };
        if (h.owner) o.owner = h.owner;   // 云端豪点的标注人，删改时要用
        return o;
      });
    });
    return ex.pages;
  }
  function setPages(ex, pages) {
    ex.pages = pages;
    delete ex.img; delete ex.blobKey; delete ex.focus; delete ex.masks; delete ex.haos;
  }
  function normalizeState() {
    state.identities = state.identities || [];
    state.exhibits = state.exhibits || [];
    state.site = state.site || {};
    state.exhibits.forEach(ex => setPages(ex, pagesOf(ex)));
  }
  function dropPageImage(p) { if (p && p.pid) imgCache.delete(p.pid); }
  function dropExhibitImages(ex) { pagesOf(ex).forEach(dropPageImage); }
  async function imageURL(p) {
    if (p.imgId) {
      if (urlCache.has(p.imgId)) return urlCache.get(p.imgId);
      const blob = await cloudImageBlob(p.imgId);
      const url = blob ? URL.createObjectURL(blob) : '';
      urlCache.set(p.imgId, url);
      return url;
    }
    if (p.blobKey) {
      if (urlCache.has(p.blobKey)) return urlCache.get(p.blobKey);
      const blob = await kvGet('blob:' + p.blobKey);
      const url = blob ? URL.createObjectURL(blob) : '';
      urlCache.set(p.blobKey, url);
      return url;
    }
    return p.img || '';
  }
  // 云端投稿的图片：先看本机缓存，没有再从云端拉，拉到就存进 IndexedDB，之后离线也能看
  const cloudImgPending = new Map();
  function dataURLToBlob(dataUrl) {
    const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: m[1] || 'image/jpeg' });
  }
  function cloudImageBlob(id) {
    if (cloudImgPending.has(id)) return cloudImgPending.get(id);
    const pr = (async () => {
      const cached = await kvGet('cimg:' + id);
      if (cached) return cached;
      if (!cloudReady()) return null;
      const rows = await cloudRest('/exhibit_images?id=' + eqv(id) + '&select=data,mime,w,h');
      const row = rows && rows[0];
      if (!row || !row.data) return null;
      const blob = dataURLToBlob(row.data);
      if (blob) await kvSet('cimg:' + id, blob);
      return blob;
    })();
    cloudImgPending.set(id, pr);
    pr.catch(() => cloudImgPending.delete(id));
    return pr;
  }
  // 投稿前把图片压成 JPEG：长边最多 1400px，够看清又不会把数据库撑爆
  async function compressImage(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const im = await loadImage(url);
      const iw = im.naturalWidth || 1, ih = im.naturalHeight || 1;
      const w = Math.min(iw, 1400);
      const h = Math.max(1, Math.round(w * ih / iw));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(im, 0, 0, w, h);
      return { dataUrl: c.toDataURL('image/jpeg', 0.85), w: w, h: h };
    } finally { URL.revokeObjectURL(url); }
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      if (!url) return reject(new Error('没有图片'));
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片加载失败'));
      im.src = url;
    });
  }
  async function getPageImage(p) {
    if (imgCache.has(p.pid)) return imgCache.get(p.pid);
    const im = await loadImage(await imageURL(p));
    imgCache.set(p.pid, im);
    return im;
  }

  /* 带打码的绘制：把 masks 区域做成马赛克 */
  function drawWithMasks(ctx, im, sx, sy, sw, sh, dx, dy, dw, dh, masks, maskOn) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(im, sx, sy, sw, sh, dx, dy, dw, dh);
    if (!maskOn || !masks || !masks.length) return;
    const W = im.naturalWidth, H = im.naturalHeight;
    const kx = dw / sw, ky = dh / sh;
    for (const r of masks) {
      const x0 = Math.max(sx, r[0] * W), y0 = Math.max(sy, r[1] * H);
      const x1 = Math.min(sx + sw, r[2] * W), y1 = Math.min(sy + sh, r[3] * H);
      if (x1 <= x0 || y1 <= y0) continue;
      const px = dx + (x0 - sx) * kx, py = dy + (y0 - sy) * ky;
      const pw = (x1 - x0) * kx, ph = (y1 - y0) * ky;
      const cell = Math.max(8, Math.round(Math.min(pw, ph) / 5));
      const tw = Math.max(2, Math.round(pw / cell)), th = Math.max(2, Math.round(ph / cell));
      const tmp = document.createElement('canvas');
      tmp.width = tw; tmp.height = th;
      const tctx = tmp.getContext('2d');
      tctx.drawImage(ctx.canvas, px, py, pw, ph, 0, 0, tw, th);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, tw, th, px, py, pw, ph);
      ctx.imageSmoothingEnabled = true;
    }
  }
  function setRect(node, r) {
    if (!node || !r) return;
    node.style.left = (r[0] * 100) + '%';
    node.style.top = (r[1] * 100) + '%';
    node.style.width = ((r[2] - r[0]) * 100) + '%';
    node.style.height = ((r[3] - r[1]) * 100) + '%';
  }

  /* ---------- 渲染 ---------- */
  const splitQuote = (q) => String(q || '').split(/\/|／/).map(s => s.trim()).filter(Boolean);
  const quoteHTML = (q) => splitQuote(q).map(s => '<span>' + esc(s) + '</span>').join('');
  const identityById = (id) => state.identities.find(i => i.id === id) || { id: '', name: '未知身份', short: '未知身份', avatar: '' };
  // 群名去掉末尾的成员数（如"东菀欢迎你(62)"），同一群不同时间的截图算同一个群
  const groupBase = (g) => {
    const s = String(g || '').trim();
    if (!s) return '未知群聊';
    return s.replace(/[(（]\s*\d+\s*[)）]\s*$/, '').trim() || '未知群聊';
  };
  const knownGroups = () => new Set(state.exhibits.map(e => groupBase(e.group)).filter(g => g !== '未知群聊'));

  /* ---------- 云端共享：豪点标注 + 评分（CloudBase PG + 行级权限） ---------- */
  // 没配 cloud-config.js、或者连不上云端时自动退回本机模式，页面照常能用
  const CLOUD_CFG = window.MUSEUM_CLOUD || null;
  const cloud = {
    state: 'off',          // off=没配 connecting=连接中 on=已连上 error=连不上
    msg: '',
    app: null, auth: null, token: '', uid: null,
    haos: new Map(),       // 云端豪点：id -> { id, ex_id, page, x, y, owner_id }
    exhibits: new Map(),   // 云端投稿：id -> { id, payload, owner_id, created_at, updated_at }
    dirtyExhibits: false,  // 拉到新的投稿，要重画展厅
    ratings: new Map(),    // 云端评分：hao_id -> Map(uid -> stars)
    syncedAt: 0,
    busy: false,
  };
  const cloudReady = () => cloud.state === 'on' && !!cloud.token;
  const cloudErr = (e) => (e && (e.message || e.msg || e.error_description)) || String(e || '未知错误');
  const hiddenHaos = () => (settings.hiddenHaos = Array.isArray(settings.hiddenHaos) ? settings.hiddenHaos : []);
  const CLOUD_REST = CLOUD_CFG && CLOUD_CFG.env
    ? 'https://' + CLOUD_CFG.env + '.api.tcloudbasegateway.com/v1/rdb/rest'
    : '';
  // 直接走 PostgREST 风格的接口：SDK 自带的 rdb() 不带用户令牌，只能当匿名访客，写不进带归属的表
  async function cloudRest(path, opts) {
    const o = opts || {};
    const headers = {
      'Content-Type': 'application/json',
      'X-Db-Instance': 'default',
      'apikey': CLOUD_CFG.accessKey,
      'Authorization': 'Bearer ' + cloud.token,
    };
    if (o.prefer) headers.Prefer = o.prefer;
    const res = await fetch(CLOUD_REST + path, {
      method: o.method || 'GET',
      headers: headers,
      body: o.body ? JSON.stringify(o.body) : undefined,
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      const msg = data && (data.message || data.error_description || data.error);
      throw new Error(typeof msg === 'string' ? msg : ('HTTP ' + res.status));
    }
    return data;
  }
  const eqv = (v) => 'eq.' + encodeURIComponent(String(v));
  const isHiddenHao = (id) => hiddenHaos().indexOf(id) >= 0;

  // 把云端豪点并进本机：别人标的也显示，我的评分以云端为准
  function cloudMerge() {
    const byId = new Map(state.exhibits.map(e => [e.id, e]));
    let changed = false;
    cloud.haos.forEach(row => {
      const ex = byId.get(row.ex_id);
      if (!ex) return;                                   // 本机没有这件展品，忽略
      const pages = pagesOf(ex);
      const pi = row.page | 0;
      if (pi < 0 || pi >= pages.length) return;
      let h = pages[pi].haos.find(x => x.id === row.id);
      if (!h) {
        if (isHiddenHao(row.id)) return;
        h = { id: row.id, x: r4(clamp(+row.x || 0, 0, 1)), y: r4(clamp(+row.y || 0, 0, 1)), stars: null };
        pages[pi].haos.push(h);
        changed = true;
      }
      const owner = row.owner_id || h.owner || null;
      if (h.owner !== owner) { h.owner = owner; changed = true; }
      const m = cloud.ratings.get(row.id);
      const mine = m && m.has(cloud.uid) ? m.get(cloud.uid) : null;
      if (h.stars !== mine) { h.stars = mine; changed = true; }
    });
    // 云端已经删掉的豪点，本机也删掉（只清从云端来的，本机新建的留着等上传）
    state.exhibits.forEach(ex => pagesOf(ex).forEach(p => {
      const keep = p.haos.filter(h => !h.owner || cloud.haos.has(h.id));
      if (keep.length !== p.haos.length) { p.haos = keep; changed = true; }
    }));
    if (changed) persist();
    return changed;
  }

  // 把云端投稿并进本机：文字和页以云端为准，图片按 id 懒加载，豪点仍走 haos 表
  function cloudMergeExhibits() {
    const byId = new Map(state.exhibits.map(e => [e.id, e]));
    let changed = false;
    cloud.exhibits.forEach((row, id) => {
      const pl = row.payload || {};
      let ex = byId.get(id);
      if (!ex) {
        ex = { id: id, pages: [] };
        state.exhibits.push(ex);
        byId.set(id, ex);
        changed = true;
      }
      if (!ex.cloud) { ex.cloud = true; changed = true; }
      if (ex.owner !== row.owner_id) { ex.owner = row.owner_id; changed = true; }
      const mine = cloudReady() && row.owner_id === cloud.uid;
      if (ex.mine !== mine) { ex.mine = mine; changed = true; }
      ['title', 'quote', 'note', 'group', 'identity', 'author'].forEach(k => {
        const v = pl[k] == null ? '' : String(pl[k]);
        if (ex[k] !== v) { ex[k] = v; changed = true; }
      });
      const tags = Array.isArray(pl.tags) ? pl.tags.map(String) : [];
      if (JSON.stringify(ex.tags || []) !== JSON.stringify(tags)) { ex.tags = tags; changed = true; }
      // 页按 pid 对齐：本机已缓存的图片和豪点留着，云端新增的页补进来
      const local = Array.isArray(ex.pages) ? ex.pages : [];
      const localByPid = new Map(local.map(p => [p.pid, p]));
      const next = (Array.isArray(pl.pages) ? pl.pages : []).map(cp => {
        const p = localByPid.get(cp.pid) || { pid: cp.pid, haos: [] };
        if ((p.imgId || null) !== (cp.imgId || null)) {
          dropPageImage(p);
          p.imgId = cp.imgId || null;
          delete p.img; delete p.blobKey;
          changed = true;
        }
        const focus = Array.isArray(cp.focus) && cp.focus.length === 4 ? cp.focus.map(r4) : DEFAULT_FOCUS.slice();
        if (JSON.stringify(p.focus || null) !== JSON.stringify(focus)) { p.focus = focus; changed = true; }
        const masks = Array.isArray(cp.masks) ? cp.masks.map(m => m.map(r4)) : [];
        if (JSON.stringify(p.masks || null) !== JSON.stringify(masks)) { p.masks = masks; changed = true; }
        if (!Array.isArray(p.haos)) p.haos = [];
        return p;
      });
      if (next.length !== local.length || next.some((p, i) => p.pid !== local[i].pid)) {
        local.forEach(p => { if (next.indexOf(p) < 0) dropPageImage(p); });
        ex.pages = next;
        changed = true;
      }
    });
    // 云端已经删掉的投稿，本机也跟着删
    const gone = state.exhibits.filter(ex => ex.cloud && !cloud.exhibits.has(ex.id));
    if (gone.length) {
      gone.forEach(dropExhibitImages);
      state.exhibits = state.exhibits.filter(ex => !ex.cloud || cloud.exhibits.has(ex.id));
      changed = true;
    }
    if (changed) { cloud.dirtyExhibits = true; persist(); }
    return changed;
  }

  // 拉到新的投稿后要重画展厅
  async function cloudAfterPull() {
    if (!cloud.dirtyExhibits) return;
    cloud.dirtyExhibits = false;
    await renderAll();
    renderCloudBar();
  }

  async function cloudPull() {
    const [hs, rs, es] = await Promise.all([
      cloudRest('/haos?select=*'),
      cloudRest('/hao_ratings?select=*'),
      cloudRest('/exhibits?select=id,payload,owner_id,created_at,updated_at&order=created_at.asc'),
    ]);
    cloud.haos = new Map((hs || []).map(r => [r.id, r]));
    cloud.exhibits = new Map((es || []).map(r => [r.id, r]));
    cloudMergeExhibits();
    const m = new Map();
    (rs || []).forEach(r => {
      if (!m.has(r.hao_id)) m.set(r.hao_id, new Map());
      m.get(r.hao_id).set(r.uid, clamp(Math.round(+r.stars) || 0, 0, 5));
    });
    cloud.ratings = m;
    cloud.syncedAt = Date.now();
    cloudMerge();
  }

  // 本机有、云端没有的豪点补上去；本机打过分的补一条我的评分
  async function cloudPushLocal() {
    const rows = [], ratings = [];
    state.exhibits.forEach(ex => allHaosOf(ex).forEach(x => {
      const h = x.h;
      if (isHiddenHao(h.id)) return;
      if (!cloud.haos.has(h.id)) rows.push({ id: h.id, ex_id: ex.id, page: x.page, x: h.x, y: h.y });
      if (h.stars != null) {
        const m = cloud.ratings.get(h.id);
        if (!m || !m.has(cloud.uid)) ratings.push({ hao_id: h.id, uid: cloud.uid, stars: h.stars, updated_at: new Date().toISOString() });
      }
    }));
    if (rows.length) await cloudRest('/haos', { method: 'POST', body: rows, prefer: 'return=minimal' });
    if (ratings.length) {
      await cloudRest('/hao_ratings?on_conflict=hao_id,uid', {
        method: 'POST', body: ratings, prefer: 'resolution=merge-duplicates,return=minimal'
      });
    }
  }

  async function cloudSyncExhibit(ex) {
    if (!cloudReady()) return;
    try {
      const rows = allHaosOf(ex)
        .filter(x => !isHiddenHao(x.h.id) && !cloud.haos.has(x.h.id))
        .map(x => ({ id: x.h.id, ex_id: ex.id, page: x.page, x: x.h.x, y: x.h.y }));
      if (rows.length) await cloudRest('/haos', { method: 'POST', body: rows, prefer: 'return=minimal' });
      await cloudPull();
      refreshHaoViews();
    } catch (e) {
      toast('云端同步失败：' + cloudErr(e));
    }
  }

  // 删除一个豪点：记进本机黑名单，免得下次同步又冒出来；云端只能删自己标的
  async function cloudDeleteHao(id) {
    if (!isHiddenHao(id)) hiddenHaos().push(id);
    await persist();
    if (!cloudReady()) return;
    try {
      await cloudRest('/haos?id=' + eqv(id), { method: 'DELETE' });
      cloud.haos.delete(id);
    } catch (e) { /* 别人的豪点删不掉是正常的 */ }
  }

  // 展品整个删掉：把自己标的豪点从云端清掉（别人的由行级权限挡着，删不掉）
  async function cloudDropExhibit(ex) {
    if (!cloudReady()) return;
    for (const x of allHaosOf(ex)) {
      try { await cloudRest('/haos?id=' + eqv(x.h.id), { method: 'DELETE' }); } catch (e) {}
      cloud.haos.delete(x.h.id);
    }
  }

  // 投稿的展品：保存时把改动写回云端（新图上传、换掉的图删掉）；行级权限只放本人
  async function cloudSaveExhibit(ex) {
    const rows = [], delIds = [], pages = [];
    for (const p of pagesOf(ex)) {
      let imgId = p.imgId || null;
      if (p.blobKey) {
        const blob = await kvGet('blob:' + p.blobKey);
        if (blob) {
          const c = await compressImage(blob);
          imgId = uid('img');
          rows.push({ id: imgId, ex_id: ex.id, mime: 'image/jpeg', w: c.w, h: c.h, data: c.dataUrl });
        }
      }
      if (p.imgId && p.imgId !== imgId) delIds.push(p.imgId);
      pages.push({ pid: p.pid, imgId: imgId, focus: p.focus, masks: p.masks });
    }
    const payload = {
      title: ex.title || '', quote: ex.quote || '', note: ex.note || '', group: ex.group || '',
      identity: ex.identity || '', tags: ex.tags || [], author: ex.author || '', pages: pages,
    };
    await cloudRest('/exhibits?id=' + eqv(ex.id), {
      method: 'PATCH', prefer: 'return=minimal',
      body: { payload: payload, updated_at: new Date().toISOString() },
    });
    if (rows.length) await cloudRest('/exhibit_images', { method: 'POST', prefer: 'return=minimal', body: rows });
    for (const id of delIds) {
      try { await cloudRest('/exhibit_images?id=' + eqv(id), { method: 'DELETE' }); } catch (e) {}
      await kvDel('cimg:' + id);
      urlCache.delete(id);
      cloudImgPending.delete(id);
    }
  }

  async function cloudDeleteExhibit(ex) {
    try { await cloudRest('/exhibits?id=' + eqv(ex.id), { method: 'DELETE' }); } catch (e) {}
    for (const p of pagesOf(ex)) {
      if (!p.imgId) continue;
      await kvDel('cimg:' + p.imgId);
      urlCache.delete(p.imgId);
      cloudImgPending.delete(p.imgId);
    }
    cloud.exhibits.delete(ex.id);
  }

  async function cloudRate(ex, x, stars) {
    const h = x.h;
    if (!cloud.haos.has(h.id)) {
      try {
        await cloudRest('/haos', {
          method: 'POST', prefer: 'return=minimal',
          body: [{ id: h.id, ex_id: ex.id, page: x.page, x: h.x, y: h.y }],
        });
      } catch (e) {
        if (!/duplicate|unique|已存在/i.test(cloudErr(e))) throw e;
      }
    }
    if (stars == null) {
      await cloudRest('/hao_ratings?hao_id=' + eqv(h.id) + '&uid=' + eqv(cloud.uid), { method: 'DELETE' });
    } else {
      await cloudRest('/hao_ratings?on_conflict=hao_id,uid', {
        method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
        body: [{ hao_id: h.id, uid: cloud.uid, stars: stars, updated_at: new Date().toISOString() }],
      });
    }
    await cloudPull();
  }

  async function cloudConnect() {
    const SDK = window.CloudBaseSDK;
    if (!CLOUD_CFG || !CLOUD_CFG.env || !CLOUD_CFG.accessKey || !SDK) {
      cloud.state = 'off';
      renderCloudBar();
      return false;
    }
    if (cloud.busy) return false;
    cloud.busy = true;
    cloud.state = 'connecting';
    cloud.msg = '';
    renderCloudBar();
    try {
      // 必须按方法调用：SDK 的 init 依赖 this（摘出来单独调会报 useDefaultAdapter is not a function）
      const root = SDK.default || SDK;
      const app = root.init({ env: CLOUD_CFG.env, accessKey: CLOUD_CFG.accessKey });
      const auth = app.auth();
      let s = await auth.getSession();
      if (!s || s.error || !s.data || !s.data.user) s = await auth.signInAnonymously();
      const user = s && s.data && (s.data.user || (s.data.session && s.data.session.user));
      if (!user || !user.id) throw new Error((s && s.error && cloudErr(s.error)) || '匿名登录失败');
      const tk = await auth.getAccessToken();
      cloud.token = (tk && tk.accessToken) || '';
      if (!cloud.token) throw new Error('没拿到访问令牌');
      cloud.app = app; cloud.auth = auth; cloud.uid = user.id;
      cloud.state = 'on';
      await cloudPull();
      await cloudPushLocal();
      await cloudPull();
      await cloudAfterPull();
      cloud.busy = false;
      renderCloudBar();
      return true;
    } catch (e) {
      cloud.busy = false;
      cloud.state = 'error';
      cloud.msg = cloudErr(e);
      cloud.token = '';
      renderCloudBar();
      return false;
    }
  }

  async function cloudRefresh(silent) {
    if (!cloudReady()) {
      const ok = await cloudConnect();
      refreshHaoViews();
      if (!silent) toast(ok ? '已连上共享评分' : '连不上共享评分，先用本机模式');
      return;
    }
    try {
      await cloudPull();
      await cloudAfterPull();
      refreshHaoViews();
      if (!silent) toast('已同步最新评分');
    } catch (e) {
      if (!silent) toast('同步失败：' + cloudErr(e));
    }
  }

  // 导入备份 / 恢复默认之后，把本机豪点重新和云端对一遍
  async function cloudResync() {
    if (!cloudReady()) return;
    try {
      await cloudPull();
      await cloudPushLocal();
      await cloudPull();
    } catch (e) { /* 同步失败不影响本机使用 */ }
    await cloudAfterPull();
    refreshHaoViews();
  }

  function renderCloudBar() {
    const bar = $('#cloud-bar');
    if (!bar) return;
    let txt, cls;
    if (cloud.state === 'on') {
      let votes = 0;
      cloud.ratings.forEach(m => { votes += m.size; });
      txt = '共享已连上 · 你是访客 ' + String(cloud.uid || '').slice(0, 6) +
        ' · 云端共 ' + cloud.exhibits.size + ' 件投稿、' + cloud.haos.size + ' 个豪点、' + votes + ' 人次打分';
      cls = 'on';
    } else if (cloud.state === 'connecting') {
      txt = '正在连接共享评分…';
      cls = 'wait';
    } else if (cloud.state === 'error') {
      txt = '连不上共享评分（' + cloud.msg + '），先用本机模式';
      cls = 'off';
    } else {
      txt = '本机模式：豪点和评分只存在你自己的浏览器里';
      cls = 'off';
    }
    bar.className = 'cloud-bar ' + cls;
    const st = $('#cloud-status');
    if (st) st.textContent = txt;
    const btn = $('#cloud-refresh');
    if (btn) btn.hidden = cloud.state === 'off';
  }

  function refreshHaoViews() {
    state.exhibits.forEach(ex => {
      const card = $('.ex-card[data-id="' + ex.id + '"]');
      if (card) renderCardHaos(ex, card);
    });
    renderHaoStats();
    renderHero();
    renderCloudBar();
    if (!$('#lightbox').hidden && lb.ex) drawLightbox();
  }

  /* ---------- 豪点：标注 + 0–5 星评分 + 统计 ---------- */
  // 一件展品的全部豪点（带页码），统计与评分都用它
  const allHaosOf = (ex) => {
    const out = [];
    pagesOf(ex).forEach((p, pi) => p.haos.forEach((h, j) => out.push({ ex: ex, page: pi, h: h, idx: j + 1 })));
    return out;
  };
  const starText = (n) => (n == null ? '未评分' : '★'.repeat(n) + '☆'.repeat(5 - n));
  // 一个豪点的打分汇总：连上云端时是所有人的打分，本机模式下就是自己那一次
  function haoAgg(h) {
    const m = cloudReady() ? cloud.ratings.get(h.id) : null;
    if (m && m.size) {
      let sum = 0;
      m.forEach(v => { sum += v; });
      return { n: m.size, avg: sum / m.size, mine: m.has(cloud.uid) ? m.get(cloud.uid) : null };
    }
    return { n: h.stars == null ? 0 : 1, avg: h.stars, mine: h.stars };
  }
  function haoDist(h) {
    const d = [0, 0, 0, 0, 0, 0];
    const m = cloudReady() ? cloud.ratings.get(h.id) : null;
    if (m && m.size) m.forEach(v => { d[clamp(v, 0, 5)]++; });
    else if (h.stars != null) d[clamp(h.stars, 0, 5)]++;
    return d;
  }
  const haoTip = (h) => {
    const a = haoAgg(h);
    return cloudReady()
      ? (a.n ? '平均 ' + a.avg.toFixed(1) + ' 星 · ' + a.n + ' 人打分' : '还没人打分')
      : starText(h.stars);
  };
  function allHaos() {
    const out = [];
    state.exhibits.forEach((ex, i) => allHaosOf(ex).forEach(x => out.push({ ex: ex, h: x.h, no: i + 1, idx: x.idx, page: x.page })));
    return out;
  }
  function haoStats() {
    const list = allHaos();
    const dist = [0, 0, 0, 0, 0, 0];
    let votes = 0, sum = 0, top = null;
    list.forEach(x => {
      const a = haoAgg(x.h);
      x.agg = a;
      if (a.n) { sum += a.avg * a.n; votes += a.n; }
      if (a.avg != null && (top == null || a.avg > top)) top = a.avg;
      haoDist(x.h).forEach((n, i) => { dist[i] += n; });
    });
    const ratedList = list.filter(x => x.agg.n > 0);
    return { total: list.length, rated: ratedList.length, votes: votes, dist: dist, avg: votes ? sum / votes : null, top: top, list: list, ratedList: ratedList };
  }
  function haoRowHTML(ex, x, multi) {
    const h = x.h, a = haoAgg(h), s = a.mine;
    const badge = multi
      ? '<button type="button" class="hao-idx hao-idx-btn" data-act="goto-page" data-id="' + esc(ex.id) + '" data-page="' + x.page + '" title="跳到第 ' + (x.page + 1) + ' 页">' + x.idx + '</button>' +
        '<span class="hao-page">第 ' + (x.page + 1) + ' 页</span>'
      : '<span class="hao-idx">' + x.idx + '</span>';
    let html = '<div class="hao-row">' + badge + '<span class="hao-label">这里是豪点</span><span class="hao-stars">';
    html += '<button type="button" class="hao-zero' + (s === 0 ? ' on' : '') + '" data-act="rate" data-id="' + esc(ex.id) + '" data-hao="' + esc(h.id) + '" data-star="0" title="0 星">0</button>';
    for (let n = 1; n <= 5; n++) {
      html += '<button type="button" class="hao-star' + (s != null && n <= s ? ' on' : '') + '" data-act="rate" data-id="' + esc(ex.id) + '" data-hao="' + esc(h.id) + '" data-star="' + n + '" title="' + n + ' 星">★</button>';
    }
    html += '</span><span class="hao-val">' +
      (cloudReady()
        ? (a.n ? '平均 ' + a.avg.toFixed(1) + ' · ' + a.n + ' 人' + (s == null ? '' : ' · 你 ' + s + ' 星') : '还没人打分')
        : (s == null ? '未评分' : s + ' 星')) + '</span></div>';
    return html;
  }
  function renderCardHaos(ex, card) {
    const pins = $('.hao-pins', card);
    const panel = $('.ex-haos', card);
    if (!pins || !panel) return;
    const pages = pagesOf(ex);
    const cur = pages[cardPage(card, ex)].haos;
    pins.innerHTML = cur.map((h, i) =>
      '<span class="hao-pin" style="left:' + (h.x * 100) + '%;top:' + (h.y * 100) + '%" title="这里是豪点 ' + (i + 1) + ' · ' + haoTip(h) + '">' + (i + 1) + '</span>').join('');
    const all = allHaosOf(ex);
    if (!all.length) { panel.hidden = true; panel.innerHTML = ''; return; }
    panel.hidden = false;
    panel.innerHTML = '<div class="hao-head">这里是豪点 · 共 ' + all.length + ' 处（' +
      (cloudReady() ? '点星星打分，全馆共享，再点一次取消' : '点星星打分，再点一次取消') + '）</div>' +
      all.map(x => haoRowHTML(ex, x, pages.length > 1)).join('');
  }
  async function rateHao(exId, haoId, star) {
    const ex = state.exhibits.find(e => e.id === exId);
    if (!ex) return;
    const found = allHaosOf(ex).find(x => x.h.id === haoId);
    if (!found) return;
    const h = found.h;
    const n = clamp(Math.round(Number(star) || 0), 0, 5);
    const next = (haoAgg(h).mine === n) ? null : n;   // 再点一次同样的星级 = 取消评分
    h.stars = next;
    await persist();
    if (cloudReady()) {
      // 先把本地的云端镜像改掉，界面立刻响应，再真的写云端
      const m = cloud.ratings.get(h.id) || new Map();
      if (next == null) m.delete(cloud.uid); else m.set(cloud.uid, next);
      cloud.ratings.set(h.id, m);
    }
    refreshHaoViews();
    if (cloudReady()) {
      try {
        await cloudRate(ex, found, next);
        refreshHaoViews();
      } catch (e) {
        toast('云端同步失败：' + cloudErr(e) + '（本机已保存）');
      }
    }
  }
  function renderHaoStats() {
    const box = $('#hao-stats');
    if (!box) return;
    const s = haoStats();
    if (!s.total) {
      box.innerHTML = '<p class="empty">还没有豪点。打开右上角「✎ 编辑模式」→ 某件展品的「编辑」→ 工具栏「标记豪点」，在图上点一下就能标上；标完回到展厅给它打星。</p>';
      return;
    }
    const max = Math.max(1, ...s.dist);
    const tiles = [
      ['豪点总数', s.total],
      ['已评分', s.rated],
      ['平均星级', s.avg == null ? '—' : s.avg.toFixed(1)],
      ['最高星', s.top == null ? '—' : s.top.toFixed(1) + ' 星'],
    ];
    const bars = s.dist.map((n, i) =>
      '<div class="hs-bar"><span class="hs-label">' + i + ' 星</span>' +
      '<span class="hs-track"><i style="width:' + (n / max * 100) + '%"></i></span>' +
      '<span class="hs-num">' + n + '</span></div>').join('');
    const top = s.ratedList.slice()
      .sort((a, b) => b.agg.avg - a.agg.avg || b.agg.n - a.agg.n || a.no - b.no || a.idx - b.idx)
      .slice(0, 5)
      .map(x => '<button type="button" class="hs-top" data-act="open" data-id="' + esc(x.ex.id) + '" data-page="' + x.page + '">' +
        '<b>' + x.agg.avg.toFixed(1) + ' 星</b><span>NO.' + String(x.no).padStart(2, '0') + ' · 豪点 ' + x.idx +
        (pagesOf(x.ex).length > 1 ? ' · 第' + (x.page + 1) + '页' : '') +
        (cloudReady() ? ' · ' + x.agg.n + ' 人' : '') + '</span>' +
        '<em>' + esc(x.ex.title || '未命名展品') + '</em></button>').join('');
    box.innerHTML =
      '<div class="hs-tiles">' + tiles.map(t => '<div class="stat"><b>' + t[1] + '</b><span>' + t[0] + '</span></div>').join('') + '</div>' +
      '<div class="hs-card"><h3>星级分布' + (cloudReady() ? ' · 共 ' + s.votes + ' 人次' : '') + '</h3>' + bars + '</div>' +
      '<div class="hs-card"><h3>最高分豪点</h3>' + (top || '<p class="empty">还没有评分的豪点。</p>') + '</div>';
  }

  function renderHero() {
    $('#hero-sub').textContent = state.site.subtitle || '';
    const groups = knownGroups();
    const quotes = state.exhibits.reduce((n, e) => n + splitQuote(e.quote).length, 0);
    const stats = [['展品', state.exhibits.length], ['身份', new Set(state.identities.map(i => i.name)).size], ['群聊', groups.size], ['语录', quotes], ['豪点', haoStats().total]];
    $('#stats').innerHTML = stats.map(([k, v]) => '<div class="stat"><b>' + v + '</b><span>' + k + '</span></div>').join('');
    $('#footer-note').textContent = (state.site.title || '') + ' · ' + (state.site.curator || '') + ' · ' +
      (cloudReady() ? '图片与文字只存在本机；豪点标注和评分全馆共享' : '本页所有图片与文字均保存在本机，不会上传');
  }

  function renderIdentities() {
    const box = $('#identity-grid');
    box.innerHTML = '';
    state.identities.forEach(idn => {
      const used = state.exhibits.filter(e => e.identity === idn.id).length;
      const card = el('div', 'id-card');
      card.innerHTML =
        '<div class="id-avatar">' + (idn.avatar ? '<img src="' + esc(idn.avatar) + '" alt="">' : '') + '</div>' +
        '<div class="id-body">' +
          '<h3>' + esc(idn.name) + '</h3>' +
          '<p class="id-era">' + esc(idn.era || '') + '</p>' +
          '<p class="id-desc">' + esc(idn.desc || '') + '</p>' +
          '<div class="id-foot"><span class="chip">' + used + ' 件展品</span>' +
          '<button class="btn btn-mini" data-act="id-edit" data-id="' + esc(idn.id) + '">编辑</button></div>' +
        '</div>';
      box.appendChild(card);
    });
    const add = el('button', 'id-card id-add', '＋ 新增身份');
    add.type = 'button';
    add.dataset.act = 'id-new';
    box.appendChild(add);
  }

  function filtered() {
    const q = filter.q.trim().toLowerCase();
    return state.exhibits.filter(e => {
      if (filter.identity !== 'all' && e.identity !== filter.identity) return false;
      if (filter.tag !== 'all' && !(e.tags || []).includes(filter.tag)) return false;
      if (filter.group !== 'all' && groupBase(e.group) !== filter.group) return false;
      if (q) {
        const hay = [e.title, e.quote, e.note, e.group, (e.tags || []).join(' ')].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderFilters() {
    const ids = state.identities.filter(i => state.exhibits.some(e => e.identity === i.id));
    const tagCount = {};
    state.exhibits.forEach(e => (e.tags || []).forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; }));
    const tags = Object.keys(tagCount).sort((a, b) => tagCount[b] - tagCount[a]).slice(0, 16);
    const groupCount = {};
    state.exhibits.forEach(e => { const g = groupBase(e.group); groupCount[g] = (groupCount[g] || 0) + 1; });
    const groups = Object.keys(groupCount).sort((a, b) => groupCount[b] - groupCount[a]);
    const chip = (on, attr, val, label) => '<button class="chip-btn' + (on ? ' on' : '') + '" ' + attr + '="' + esc(val) + '">' + label + '</button>';
    $('#filters').innerHTML =
      '<div class="filter-row"><span class="filter-label">身份</span>' +
        chip(filter.identity === 'all', 'data-filter-id', 'all', '全部') +
        ids.map(i => chip(filter.identity === i.id, 'data-filter-id', i.id, esc(i.short || i.name))).join('') +
      '</div>' +
      '<div class="filter-row"><span class="filter-label">标签</span>' +
        chip(filter.tag === 'all', 'data-filter-tag', 'all', '全部') +
        tags.map(t => chip(filter.tag === t, 'data-filter-tag', t, '#' + esc(t))).join('') +
      '</div>' +
      '<div class="filter-row"><span class="filter-label">群聊</span>' +
        chip(filter.group === 'all', 'data-filter-group', 'all', '全部') +
        groups.map(g => chip(filter.group === g, 'data-filter-group', g, esc(g) + ' <i>' + groupCount[g] + '</i>')).join('') +
      '</div>' +
      '<div class="filter-row"><span class="filter-label">搜索</span>' +
        '<input id="filter-q" type="search" placeholder="搜索标题 / 原话 / 展签 / 群名" value="' + esc(filter.q) + '">' +
        '<span class="filter-count" id="filter-count"></span>' +
      '</div>';
    updateCount();
  }
  function updateCount() {
    const c = $('#filter-count');
    if (c) c.textContent = filtered().length + ' / ' + state.exhibits.length + ' 件';
  }

  function buildCard(ex, idx) {
    const idn = identityById(ex.identity);
    const card = el('article', 'ex-card');
    card.dataset.id = ex.id;
    card.dataset.page = '0';
    const pages = pagesOf(ex);
    const tags = (ex.tags || []).map(t => '<span class="chip">#' + esc(t) + '</span>').join('');
    card.innerHTML =
      '<div class="ex-phone" data-act="open" data-id="' + esc(ex.id) + '" title="点击查看原图">' +
        '<div class="phone"><div class="phone-screen"><canvas class="phone-canvas"></canvas><div class="focus-frame"></div><div class="hao-pins"></div></div></div>' +
        '<span class="ex-no">NO.' + String(idx + 1).padStart(2, '0') + '</span>' +
        (pages.length > 1
          ? '<div class="ex-pager"><button type="button" class="pg-btn" data-act="page" data-id="' + esc(ex.id) + '" data-dir="-1" aria-label="上一页">‹</button>' +
            '<span class="pg-num">1/' + pages.length + '</span>' +
            '<button type="button" class="pg-btn" data-act="page" data-id="' + esc(ex.id) + '" data-dir="1" aria-label="下一页">›</button></div>'
          : '') +
      '</div>' +
      '<div class="ex-body">' +
        '<div class="ex-meta">' +
          '<span class="chip chip-id">' + (idn.avatar ? '<img class="chip-avatar" src="' + esc(idn.avatar) + '" alt="">' : '') + esc(idn.short || idn.name) + '</span>' +
          '<span class="chip">' + esc(ex.group || '未知群聊') + '</span>' +
          (ex.cloud ? '<span class="chip chip-cloud">' + (ex.mine ? '我的投稿' : '群友投稿' + (ex.author ? ' · ' + esc(ex.author) : '')) + '</span>' : '') +
        '</div>' +
        '<h3 class="ex-title">' + esc(ex.title || '未命名展品') + '</h3>' +
        '<div class="ex-crop" data-act="open" data-id="' + esc(ex.id) + '" title="点击查看原图"><canvas class="crop-canvas"></canvas></div>' +
        (ex.quote ? '<blockquote class="ex-quote">' + quoteHTML(ex.quote) + '</blockquote>' : '') +
        (ex.note ? '<p class="ex-note">' + esc(ex.note) + '</p>' : '') +
        '<div class="ex-haos" hidden></div>' +
        '<div class="ex-tags">' + tags + '</div>' +
        '<div class="ex-tools">' + (ex.cloud && !ex.mine
          ? '<button class="btn btn-mini" data-act="edit" data-id="' + esc(ex.id) + '">标豪点</button>'
          : '<button class="btn btn-mini" data-act="edit" data-id="' + esc(ex.id) + '">编辑</button>' +
            '<button class="btn btn-mini btn-ghost" data-act="up" data-id="' + esc(ex.id) + '">↑ 上移</button>' +
            '<button class="btn btn-mini btn-ghost" data-act="down" data-id="' + esc(ex.id) + '">↓ 下移</button>' +
            '<button class="btn btn-mini btn-danger" data-act="del" data-id="' + esc(ex.id) + '">删除</button>') +
        '</div>' +
      '</div>';
    renderCardHaos(ex, card);
    return card;
  }

  function drawPhone(p, im, cv) {
    const w = Math.min(im.naturalWidth, 328);
    const h = Math.max(1, Math.round(w * im.naturalHeight / im.naturalWidth));
    cv.width = w; cv.height = h;
    drawWithMasks(cv.getContext('2d'), im, 0, 0, im.naturalWidth, im.naturalHeight, 0, 0, w, h, p.masks, settings.maskOthers);
  }
  const MIN_CROP_ASPECT = 3.2; // 特写最扁不超过 3.2:1，单行发言上下补一点上下文
  function drawCrop(p, im, cv, cssW) {
    const f = p.focus || DEFAULT_FOCUS;
    const W = im.naturalWidth, H = im.naturalHeight;
    const sx = f[0] * W;
    let sy = f[1] * H;
    const sw = Math.max(1, (f[2] - f[0]) * W);
    const sh0 = Math.max(1, (f[3] - f[1]) * H);
    let sh = sh0;
    const need = sw / MIN_CROP_ASPECT;
    if (sh0 < need) {
      sh = Math.min(need, H);
      sy = clamp(sy - (sh - sh0) / 2, 0, Math.max(0, H - sh));
    }
    const scale = Math.min(cssW / sw, 340 / sh);
    const dw = Math.max(1, Math.round(sw * scale)), dh = Math.max(1, Math.round(sh * scale));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
    cv.style.width = dw + 'px'; cv.style.height = dh + 'px';
    drawWithMasks(cv.getContext('2d'), im, sx, sy, sw, sh, 0, 0, cv.width, cv.height, p.masks, settings.maskOthers);
  }
  function cardPage(card, ex) {
    const n = pagesOf(ex).length;
    const pi = parseInt(card && card.dataset ? card.dataset.page : '0', 10);
    return clamp(isNaN(pi) ? 0 : pi, 0, n - 1);
  }
  async function paintCard(ex) {
    const card = $('.ex-card[data-id="' + ex.id + '"]');
    if (!card) return;
    const pi = cardPage(card, ex);
    const p = pagesOf(ex)[pi];
    let im;
    try { im = await getPageImage(p); } catch (e) {
      const box = $('.ex-crop', card);
      if (box) box.innerHTML = '<p style="padding:14px;color:#8d8da6;font-size:12px">图片读取失败</p>';
      return;
    }
    ['.ex-phone', '.ex-crop'].forEach(sel => { const n = $(sel, card); if (n) n.dataset.page = String(pi); });
    drawPhone(p, im, $('.phone-canvas', card));
    setRect($('.focus-frame', card), p.focus);
    const box = $('.ex-crop', card);
    drawCrop(p, im, $('.crop-canvas', card), Math.max(220, box.clientWidth || 360));
    renderCardHaos(ex, card);
  }
  function setCardPage(ex, pi) {
    const card = $('.ex-card[data-id="' + ex.id + '"]');
    if (!card || !ex) return;
    const n = pagesOf(ex).length;
    const next = clamp(pi, 0, n - 1);
    card.dataset.page = String(next);
    const num = $('.pg-num', card);
    if (num) num.textContent = (next + 1) + '/' + n;
    paintCard(ex);
  }
  function flipCard(id, dir) {
    const ex = state.exhibits.find(e => e.id === id);
    const card = $('.ex-card[data-id="' + id + '"]');
    if (!ex || !card) return;
    setCardPage(ex, cardPage(card, ex) + dir);
  }
  function gotoCardPage(id, page) {
    const ex = state.exhibits.find(e => e.id === id);
    if (ex) setCardPage(ex, page);
  }

  function renderHall() {
    const box = $('#hall-grid');
    box.innerHTML = '';
    const list = filtered();
    updateCount();
    if (!list.length) {
      box.innerHTML = '<p class="empty">没有匹配的展品，换个筛选条件试试。</p>';
      return;
    }
    list.forEach(ex => box.appendChild(buildCard(ex, state.exhibits.indexOf(ex))));
    list.forEach(ex => paintCard(ex));
  }

  function renderQuotes() {
    const items = [];
    state.exhibits.forEach(ex => splitQuote(ex.quote).forEach(q => items.push({ q, id: ex.id, no: state.exhibits.indexOf(ex) + 1 })));
    const box = $('#quotes-wall');
    if (!items.length) { box.innerHTML = '<p class="empty">还没有语录。</p>'; return; }
    const rows = [[], [], []];
    items.forEach((it, i) => rows[i % 3].push(it));
    box.innerHTML = rows.filter(r => r.length).map(row => {
      const html = row.map(it => '<button class="mq-item" data-act="open" data-id="' + esc(it.id) + '">' + esc(it.q) + '<small>NO.' + String(it.no).padStart(2, '0') + '</small></button>').join('');
      return '<div class="mq-row">' + html + html + '</div>';
    }).join('');
  }

  function renderEpilogue() {
    const idn = new Set(state.identities.map(i => i.name)).size;
    $('#epilogue-body').innerHTML =
      '<div class="epi-card"><h3>参观须知</h3><ol>' +
        '<li>本馆展品全部来自群聊截图，<b>未做修改</b>，只做了裁切与打码。</li>' +
        '<li>绿色框内为隋哥本人发言，身份经<b>头像与昵称双重比对</b>。</li>' +
        '<li><b>路人打码</b>默认开启，可在右上角关闭；关闭后请勿外传。</li>' +
        '<li>展签文字为策展人吐槽，不代表隋哥本人观点。</li>' +
        '<li>如有不适，请联系策展人撤展。</li>' +
      '</ol></div>' +
      '<div class="epi-card"><h3>馆藏概况</h3>' +
        '<p class="epi-note">当前共 <b>' + state.exhibits.length + '</b> 件展品、<b>' + idn + '</b> 个身份、<b>' +
        knownGroups().size + '</b> 个群聊。</p>' +
        '<p class="epi-note">' + esc(state.site.disclaimer || '') + '</p>' +
        '<p class="epi-note">' + esc(state.site.curator || '') + '</p>' +
        '<div class="hero-cta" style="justify-content:flex-start;margin-top:14px">' +
          '<button class="btn" data-act="random">🎲 再抽一件</button>' +
          '<button class="btn btn-ghost" data-act="upload">＋ 本机·单图</button>' +
          '<button class="btn btn-ghost" data-act="upload-pages">＋ 本机·多图</button>' +
        '</div>' +
      '</div>';
  }

  async function renderAll() {
    renderHero();
    renderIdentities();
    renderFilters();
    renderHall();
    renderQuotes();
    renderHaoStats();
    renderEpilogue();
    $('#btn-mask').textContent = '路人打码：' + (settings.maskOthers ? '开' : '关');
    $('#btn-mask').classList.toggle('on', !!settings.maskOthers);
  }

  /* ---------- 提示 ---------- */
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  /* ---------- 弹层通用 ---------- */
  function openModal(sel) {
    $(sel).hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeModal(sel) {
    $(sel).hidden = true;
    if ($$('.modal:not([hidden])').length === 0) document.body.classList.remove('modal-open');
  }

  /* ---------- 灯箱 ---------- */
  const lb = { ex: null, page: 0, scale: 1, x: 0, y: 0, drag: null, pointers: new Map(), pinch: null };
  function applyLb() {
    $('#lb-wrap').style.transform = 'translate(' + lb.x + 'px,' + lb.y + 'px) scale(' + lb.scale + ')';
    $('#lb-zoom').textContent = Math.round(lb.scale * 100) + '%';
  }
  function clampLb() {
    const stage = $('#lb-stage'), wrap = $('#lb-wrap');
    const cw = wrap.offsetWidth * lb.scale, ch = wrap.offsetHeight * lb.scale;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    lb.x = cw <= sw ? (sw - cw) / 2 : clamp(lb.x, sw - cw - 60, 60);
    lb.y = ch <= sh ? (sh - ch) / 2 : clamp(lb.y, sh - ch - 60, 60);
  }
  function fitLb(centerFocus) {
    const stage = $('#lb-stage'), wrap = $('#lb-wrap');
    const cw = wrap.offsetWidth || 1, ch = wrap.offsetHeight || 1;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    lb.scale = Math.min(sw / cw, 2);
    lb.x = (sw - cw * lb.scale) / 2;
    lb.y = 0;
    if (centerFocus && lb.ex) {
      const f = pagesOf(lb.ex)[lb.page].focus;
      lb.y = sh / 2 - ((f[1] + f[3]) / 2) * ch * lb.scale;
    }
    clampLb();
    applyLb();
  }
  function zoomAt(cx, cy, factor) {
    const ns = clamp(lb.scale * factor, 0.15, 6);
    const k = ns / lb.scale;
    lb.x = cx - (cx - lb.x) * k;
    lb.y = cy - (cy - lb.y) * k;
    lb.scale = ns;
    clampLb();
    applyLb();
  }
  async function drawLightbox() {
    const ex = lb.ex;
    if (!ex) return false;
    const pages = pagesOf(ex);
    lb.page = clamp(lb.page, 0, pages.length - 1);
    const p = pages[lb.page];
    let im;
    try { im = await getPageImage(p); } catch (e) { toast('这张图读取失败'); return false; }
    const cv = $('#lb-canvas');
    const w = Math.min(im.naturalWidth, 1400);
    const h = Math.round(w * im.naturalHeight / im.naturalWidth);
    cv.width = w; cv.height = h;
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    drawWithMasks(cv.getContext('2d'), im, 0, 0, im.naturalWidth, im.naturalHeight, 0, 0, w, h, p.masks, settings.maskOthers);
    setRect($('#lb-focus'), p.focus);
    $('#lb-haos').innerHTML = p.haos.map((h, i) =>
      '<span class="hao-pin" style="left:' + (h.x * 100) + '%;top:' + (h.y * 100) + '%" title="这里是豪点 ' + (i + 1) + ' · ' + haoTip(h) + '">' + (i + 1) + '</span>').join('');
    const idn = identityById(ex.identity);
    const all = allHaosOf(ex);
    $('#lb-no').textContent = 'NO.' + String(state.exhibits.indexOf(ex) + 1).padStart(2, '0');
    $('#lb-title').textContent = ex.title || '未命名展品';
    $('#lb-quote').innerHTML = quoteHTML(ex.quote);
    $('#lb-quote').hidden = !ex.quote;
    $('#lb-note').textContent = ex.note || '';
    $('#lb-meta').innerHTML =
      '<span>身份：' + esc(idn.name) + '</span>' +
      '<span>群聊：' + esc(ex.group || '未知') + '</span>' +
      '<span>标签：' + ((ex.tags || []).map(esc).join('、') || '无') + '</span>' +
      '<span>豪点：' + (all.length ? all.length + ' 处' + (pages.length > 1 ? '（本页 ' + p.haos.length + ' 处）' : '') : '无') + '</span>';
    const bar = $('#lb-pages');
    if (bar) {
      bar.hidden = pages.length < 2;
      $('#lb-page-num').textContent = '第 ' + (lb.page + 1) + ' / ' + pages.length + ' 页';
    }
    const tip = $('#lb-tip');
    if (tip) tip.textContent = pages.length > 1 ? '滚轮缩放 · 拖动平移 · 双击复位 · ←/→ 翻页 · ↑/↓ 换展品' : '滚轮缩放 · 拖动平移 · 双击复位';
    return true;
  }
  async function openLightbox(id, page) {
    const ex = state.exhibits.find(e => e.id === id);
    if (!ex) return;
    lb.ex = ex;
    lb.page = clamp(page == null ? 0 : (page | 0), 0, pagesOf(ex).length - 1);
    if (!(await drawLightbox())) return;
    openModal('#lightbox');
    requestAnimationFrame(() => fitLb(true));
  }
  function stepExhibit(dir) {
    if (!lb.ex) return;
    const list = filtered();
    const i = list.findIndex(e => e.id === lb.ex.id);
    const next = list[(i + dir + list.length) % list.length];
    if (next && next.id !== lb.ex.id) openLightbox(next.id);
  }
  async function stepPage(dir) {
    if (!lb.ex) return;
    const pages = pagesOf(lb.ex);
    const next = lb.page + dir;
    if (next >= 0 && next < pages.length) {
      lb.page = next;
      if (await drawLightbox()) fitLb(true);
      return;
    }
    // 翻到头就接着翻到相邻展品，像翻书一样连起来
    const list = filtered();
    const i = list.findIndex(e => e.id === lb.ex.id);
    if (i < 0 || list.length < 2) return;
    const target = list[(i + dir + list.length) % list.length];
    openLightbox(target.id, dir > 0 ? 0 : pagesOf(target).length - 1);
  }

  /* ---------- 展品编辑 ---------- */
  const ed = { ex: null, draft: null, page: 0, mode: 'focus', drag: null, pan: null, zoom: 1, nw: 1, nh: 1, removedHaos: [] };
  const ED_ZOOM_MIN = 0.2, ED_ZOOM_MAX = 4;
  function edFitZoom() {
    const box = $('#ed-scroll');
    const w = (box.clientWidth || ed.nw) - 32;
    return clamp(w / ed.nw, ED_ZOOM_MIN, ED_ZOOM_MAX);
  }
  function applyEdZoom() {
    const stage = $('#ed-stage');
    stage.style.width = Math.max(1, Math.round(ed.nw * ed.zoom)) + 'px';
    stage.style.height = Math.max(1, Math.round(ed.nh * ed.zoom)) + 'px';
    const label = $('#ed-zoom');
    if (label) label.textContent = Math.round(ed.zoom * 100) + '%';
  }
  function setEdZoom(z) {
    const box = $('#ed-scroll');
    const old = ed.zoom || 1;
    const nz = clamp(z, ED_ZOOM_MIN, ED_ZOOM_MAX);
    if (Math.abs(nz - old) < 0.001) return;
    // 缩放时保持视口中心不动，方便盯着同一条消息
    const cx = (box.scrollLeft + box.clientWidth / 2) / old;
    const cy = (box.scrollTop + box.clientHeight / 2) / old;
    ed.zoom = nz;
    applyEdZoom();
    box.scrollLeft = cx * nz - box.clientWidth / 2;
    box.scrollTop = cy * nz - box.clientHeight / 2;
  }
  async function openEditor(id, page) {
    const ex = state.exhibits.find(e => e.id === id);
    if (!ex) return;
    ed.ex = ex;
    ed.removedHaos = [];   // 草稿里删掉的豪点，保存时同步到云端
    ed.draft = clone(ex);
    setPages(ed.draft, pagesOf(ed.draft));   // 草稿也按页整理
    ed.page = clamp(page == null ? 0 : (page | 0), 0, pagesOf(ed.draft).length - 1);
    ed.mode = 'focus';
    ed.drag = null;
    const sel = $('#ed-identity');
    sel.innerHTML = state.identities.map(i => '<option value="' + esc(i.id) + '">' + esc(i.name) + '</option>').join('') +
      '<option value="">（未指定）</option>';
    sel.value = ex.identity || '';
    const f = $('#ed-form');
    f.title.value = ex.title || '';
    f.quote.value = ex.quote || '';
    f.group.value = ex.group || '';
    f.note.value = ex.note || '';
    f.tags.value = (ex.tags || []).join(', ');
    // 别人的投稿：只能标豪点，文字和图片都改不了
    const ro = !!(ex.cloud && !ex.mine);
    ed.readonly = ro;
    $$('#ed-form input, #ed-form textarea, #ed-form select').forEach(n => { n.disabled = ro; });
    ['#ed-replace', '#ed-page-add', '#ed-page-del', '#ed-delete', '#ed-mode-focus', '#ed-mode-mask'].forEach(sel => { const n = $(sel); if (n) n.hidden = ro; });
    $('#ed-heading').textContent = ro ? '别人的投稿 · 只能标豪点' : '编辑展品';
    setEdMode(ro ? 'hao' : 'focus');
    openModal('#editor');
    // 弹层显示后才能量到编辑区宽度：默认不超过原始尺寸，和以前观感一致
    await setEdPage(ed.page);
  }
  async function setEdPage(pi) {
    const pages = pagesOf(ed.draft);
    ed.page = clamp(pi | 0, 0, pages.length - 1);
    const p = pages[ed.page];
    try {
      const im = await getPageImage(p);
      $('#ed-img').src = im.src;
      ed.nw = im.naturalWidth || 1;
      ed.nh = im.naturalHeight || 1;
    } catch (e) { toast('这一页的图片读取失败'); }
    ed.zoom = Math.min(1, edFitZoom());
    applyEdZoom();
    renderEdRects();
    const multi = pages.length > 1;
    ['#ed-page-prev', '#ed-page-next', '#ed-page-num', '#ed-page-del'].forEach(sel => { const n = $(sel); if (n) n.hidden = !multi; });
    $('#ed-page-num').textContent = (ed.page + 1) + ' / ' + pages.length;
    $('#ed-scroll').scrollTop = 0;
  }
  function setEdMode(mode) {
    ed.mode = mode;
    ed.drag = null;
    ed.pan = null;
    $('#ed-mode-focus').classList.toggle('on', mode === 'focus');
    $('#ed-mode-mask').classList.toggle('on', mode === 'mask');
    $('#ed-mode-pan').classList.toggle('on', mode === 'pan');
    $('#ed-mode-hao').classList.toggle('on', mode === 'hao');
    $('#ed-stage').classList.toggle('pan', mode === 'pan');
    $('#ed-hint').textContent = mode === 'focus'
      ? '在图上拖动，框出隋哥的那条发言（Ctrl + 滚轮缩放）'
      : mode === 'mask'
        ? '在图上拖动，框住需要打码的头像或昵称；点 ✕ 删除'
        : mode === 'hao'
          ? '在图上点一下，标一个「这里是豪点」；点 ✕ 删除'
          : '拖动图片只是滚动，不会画框';
    renderEdRects();
  }
  function dragRect() {
    const d = ed.drag;
    return [Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.max(d.x0, d.x1), Math.max(d.y0, d.y1)];
  }
  function renderEdRects() {
    const p = pagesOf(ed.draft)[ed.page] || pagesOf(ed.draft)[0];
    setRect($('#ed-focus'), p.focus);
    const box = $('#ed-masks');
    box.innerHTML = '';
    (p.masks || []).forEach((r, i) => {
      const d = el('div', 'ed-rect ed-mask');
      setRect(d, r);
      const b = el('button', '', '✕');
      b.type = 'button';
      b.title = '删除这个打码框';
      b.addEventListener('click', (ev) => { ev.stopPropagation(); p.masks.splice(i, 1); renderEdRects(); });
      d.appendChild(b);
      box.appendChild(d);
    });
    const old = $('.ed-draft');
    if (old) old.remove();
    if (ed.drag && ed.mode !== 'hao') {
      const d = el('div', 'ed-rect ed-draft');
      setRect(d, dragRect());
      $('#ed-stage').appendChild(d);
    }
    const hbox = $('#ed-haos');
    hbox.innerHTML = '';
    (p.haos || []).forEach((h, i) => {
      const d = el('div', 'ed-hao');
      d.style.left = (h.x * 100) + '%';
      d.style.top = (h.y * 100) + '%';
      d.title = '这里是豪点 ' + (i + 1) + ' · ' + haoTip(h);
      d.appendChild(el('b', '', String(i + 1)));
      const b = el('button', '', '✕');
      b.type = 'button';
      b.title = '删除这个豪点';
      b.addEventListener('click', (ev) => { ev.stopPropagation(); ed.removedHaos.push(h.id); p.haos.splice(i, 1); renderEdRects(); });
      d.appendChild(b);
      hbox.appendChild(d);
    });
  }
  function edPoint(e) {
    const r = $('#ed-img').getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
  }
  function bindEditor() {
    const stage = $('#ed-stage');
    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ed-mask button') || e.target.closest('.ed-hao')) return;
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      if (ed.mode === 'pan') {
        const box = $('#ed-scroll');
        ed.pan = { x: e.clientX, y: e.clientY, sl: box.scrollLeft, st: box.scrollTop };
        stage.classList.add('dragging');
        return;
      }
      const p = edPoint(e);
      ed.drag = { x0: p[0], y0: p[1], x1: p[0], y1: p[1] };
      renderEdRects();
    });
    stage.addEventListener('pointermove', (e) => {
      if (ed.pan) {
        const box = $('#ed-scroll');
        box.scrollLeft = ed.pan.sl - (e.clientX - ed.pan.x);
        box.scrollTop = ed.pan.st - (e.clientY - ed.pan.y);
        return;
      }
      if (!ed.drag) return;
      const p = edPoint(e);
      ed.drag.x1 = p[0]; ed.drag.y1 = p[1];
      renderEdRects();
    });
    const end = () => {
      if (ed.pan) { ed.pan = null; stage.classList.remove('dragging'); return; }
      if (!ed.drag) return;
      const d = ed.drag;
      const r = dragRect().map(r4);
      ed.drag = null;
      const p = pagesOf(ed.draft)[ed.page];
      if (ed.mode === 'hao') {
        p.haos.push({ id: uid('hao'), x: r4(d.x1), y: r4(d.y1), stars: null });
        renderEdRects();
        return;
      }
      if (r[2] - r[0] > 0.01 && r[3] - r[1] > 0.01) {
        if (ed.mode === 'focus') p.focus = r;
        else p.masks.push(r);
      }
      renderEdRects();
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    $('#ed-mode-focus').addEventListener('click', () => setEdMode('focus'));
    $('#ed-mode-mask').addEventListener('click', () => setEdMode('mask'));
    $('#ed-mode-pan').addEventListener('click', () => setEdMode('pan'));
    $('#ed-mode-hao').addEventListener('click', () => setEdMode('hao'));
    $('#ed-zoom-in').addEventListener('click', () => setEdZoom(ed.zoom * 1.25));
    $('#ed-zoom-out').addEventListener('click', () => setEdZoom(ed.zoom / 1.25));
    $('#ed-zoom-fit').addEventListener('click', () => setEdZoom(edFitZoom()));
    $('#ed-zoom').addEventListener('click', () => setEdZoom(1));
    // Ctrl/⌘ + 滚轮缩放，普通滚轮仍然是上下滚动
    $('#ed-scroll').addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setEdZoom(ed.zoom * (e.deltaY < 0 ? 1.12 : 0.89));
    }, { passive: false });
    $('#ed-cancel').addEventListener('click', () => closeModal('#editor'));
    $('#ed-delete').addEventListener('click', async () => {
      if (!ed.ex) return;
      if (!confirm('确定删除「' + (ed.ex.title || '未命名展品') + '」？')) return;
      await removeExhibit(ed.ex.id);
      closeModal('#editor');
    });
    $('#ed-replace').addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*';
      inp.onchange = async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        const p = pagesOf(ed.draft)[ed.page];
        const key = uid('blob');
        await kvSet('blob:' + key, file);
        dropPageImage(p);
        p.blobKey = key;
        delete p.img;
        const im = await getPageImage(p);
        $('#ed-img').src = im.src;
        ed.nw = im.naturalWidth || 1;
        ed.nh = im.naturalHeight || 1;
        ed.zoom = Math.min(1, edFitZoom());
        applyEdZoom();
        renderEdRects();
        toast('这一页的图片已更换');
      };
      inp.click();
    });
    $('#ed-page-prev').addEventListener('click', () => setEdPage(ed.page - 1));
    $('#ed-page-next').addEventListener('click', () => setEdPage(ed.page + 1));
    $('#ed-page-add').addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
      inp.onchange = async () => {
        const files = Array.from(inp.files || []).filter(f => f.type && f.type.startsWith('image/'));
        if (!files.length) return;
        const pages = pagesOf(ed.draft);
        const first = pages.length;
        for (const file of files) {
          const key = uid('blob');
          await kvSet('blob:' + key, file);
          pages.push({ pid: uid('pg'), blobKey: key, focus: DEFAULT_FOCUS.slice(), masks: [], haos: [] });
        }
        await setEdPage(first);
        toast('已加 ' + files.length + ' 页，这件展品现在共 ' + pages.length + ' 页');
      };
      inp.click();
    });
    $('#ed-page-del').addEventListener('click', async () => {
      const pages = pagesOf(ed.draft);
      if (pages.length < 2) return;
      if (!confirm('删除第 ' + (ed.page + 1) + ' 页？这一页的打码框和豪点会一起删掉。')) return;
      const removed = pages.splice(ed.page, 1)[0];
      (removed.haos || []).forEach(h => ed.removedHaos.push(h.id));
      dropPageImage(removed);
      await setEdPage(Math.min(ed.page, pages.length - 1));
      toast('已删除这一页');
    });
    $('#ed-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ed.ex) return;
      const f = e.target;
      if (ed.readonly) {
        // 别人的投稿：只把豪点改动写回本机，再同步到云端
        pagesOf(ed.ex).forEach((p, i) => { p.haos = pagesOf(ed.draft)[i].haos; });
        await persist();
        closeModal('#editor');
        for (const id of ed.removedHaos) await cloudDeleteHao(id);
        ed.removedHaos = [];
        await renderAll();
        cloudSyncExhibit(ed.ex);
        toast('已保存');
        return;
      }
      ed.ex.title = f.title.value.trim() || '未命名展品';
      ed.ex.quote = f.quote.value.trim();
      ed.ex.identity = f.identity.value;
      ed.ex.group = f.group.value.trim();
      ed.ex.note = f.note.value.trim();
      ed.ex.tags = f.tags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      setPages(ed.ex, pagesOf(ed.draft));
      await persist();
      closeModal('#editor');
      for (const id of ed.removedHaos) await cloudDeleteHao(id);
      ed.removedHaos = [];
      let msg = '已保存';
      if (ed.ex.cloud && cloudReady()) {
        try {
          await cloudSaveExhibit(ed.ex);
          await cloudPull();
          msg = '已保存并同步到全馆';
        } catch (err) {
          msg = '本机已保存，云端同步失败：' + cloudErr(err);
        }
      }
      await renderAll();
      await cloudAfterPull();
      cloudSyncExhibit(ed.ex);
      toast(msg);
    });
  }

  /* ---------- 身份编辑 ---------- */
  const idEd = { id: null, avatar: '' };
  function openIdEditor(id) {
    const idn = id ? state.identities.find(i => i.id === id) : null;
    idEd.id = idn ? idn.id : null;
    idEd.avatar = idn ? (idn.avatar || '') : '';
    const f = $('#id-form');
    f.name.value = idn ? idn.name : '';
    f.short.value = idn ? (idn.short || '') : '';
    f.era.value = idn ? (idn.era || '') : '';
    f.desc.value = idn ? (idn.desc || '') : '';
    $('#id-avatar-preview').src = idEd.avatar || '';
    $('#id-heading').textContent = idn ? '编辑身份' : '新增身份';
    $('#id-delete').hidden = !idn;
    openModal('#id-editor');
  }
  function bindIdEditor() {
    $('#id-avatar-btn').addEventListener('click', () => $('#id-avatar-file').click());
    $('#id-avatar-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const fr = new FileReader();
      fr.onload = () => {
        const im = new Image();
        im.onload = () => {
          const c = document.createElement('canvas');
          c.width = 160; c.height = 160;
          const ctx = c.getContext('2d');
          const side = Math.min(im.naturalWidth, im.naturalHeight);
          ctx.drawImage(im, (im.naturalWidth - side) / 2, (im.naturalHeight - side) / 2, side, side, 0, 0, 160, 160);
          idEd.avatar = c.toDataURL('image/jpeg', 0.9);
          $('#id-avatar-preview').src = idEd.avatar;
        };
        im.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
    $('#id-cancel').addEventListener('click', () => closeModal('#id-editor'));
    $('#id-delete').addEventListener('click', async () => {
      if (!idEd.id) return;
      const idn = state.identities.find(i => i.id === idEd.id);
      if (!confirm('删除身份「' + (idn ? idn.name : '') + '」？相关展品会变为未指定身份。')) return;
      state.identities = state.identities.filter(i => i.id !== idEd.id);
      state.exhibits.forEach(e => { if (e.identity === idEd.id) e.identity = ''; });
      await persist();
      closeModal('#id-editor');
      await renderAll();
      toast('身份已删除');
    });
    $('#id-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const rec = {
        id: idEd.id || uid('idn'),
        name: f.name.value.trim() || '未命名身份',
        short: f.short.value.trim(),
        era: f.era.value.trim(),
        desc: f.desc.value.trim(),
        avatar: idEd.avatar,
      };
      if (idEd.id) {
        const i = state.identities.findIndex(x => x.id === idEd.id);
        if (i >= 0) state.identities[i] = rec;
      } else {
        state.identities.push(rec);
      }
      await persist();
      closeModal('#id-editor');
      await renderAll();
      toast('身份已保存');
    });
  }

  /* ---------- 增删改 ---------- */
  async function removeExhibit(id) {
    const ex = state.exhibits.find(e => e.id === id);
    if (!ex) return;
    if (ex.cloud && !ex.mine) { toast('这是别人的投稿，删不了'); return; }
    dropExhibitImages(ex);
    pagesOf(ex).forEach(p => { if (p.blobKey) kvDel('blob:' + p.blobKey); });
    state.exhibits = state.exhibits.filter(e => e.id !== id);
    await persist();
    await renderAll();
    cloudDropExhibit(ex);
    if (ex.cloud && cloudReady()) {
      try { await cloudDeleteExhibit(ex); renderCloudBar(); toast('已从全馆删除'); }
      catch (e) { toast('本机已删，云端删除失败：' + cloudErr(e)); }
      return;
    }
    toast('已删除');
  }
  async function moveExhibit(id, dir) {
    const i = state.exhibits.findIndex(e => e.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= state.exhibits.length) return;
    const tmp = state.exhibits[i];
    state.exhibits[i] = state.exhibits[j];
    state.exhibits[j] = tmp;
    await persist();
    await renderAll();
  }
  async function addFiles(files, asPages) {
    const list = Array.from(files || []).filter(f => f.type && f.type.startsWith('image/'));
    if (!list.length) { toast('请选择图片文件'); return; }
    const base = (name) => ({
      id: uid('ex'),
      title: (name || '').replace(/\.[^.]+$/, '') || '新展品',
      quote: '', identity: state.identities[0] ? state.identities[0].id : '',
      group: '', note: '', tags: [], pages: [],
    });
    let last = null;
    if (asPages) {
      // 多张图合成一件展品：每张图一页，在展厅里翻页看
      const ex = base(list[0].name);
      for (const file of list) {
        const key = uid('blob');
        await kvSet('blob:' + key, file);
        ex.pages.push({ pid: uid('pg'), blobKey: key, focus: DEFAULT_FOCUS.slice(), masks: [], haos: [] });
      }
      setPages(ex, pagesOf(ex));
      state.exhibits.push(ex);
      last = ex;
    } else {
      for (const file of list) {
        const key = uid('blob');
        await kvSet('blob:' + key, file);
        const ex = base(file.name);
        ex.pages.push({ pid: uid('pg'), blobKey: key, focus: DEFAULT_FOCUS.slice(), masks: [], haos: [] });
        setPages(ex, pagesOf(ex));
        state.exhibits.push(ex);
        last = ex;
      }
    }
    await persist();
    await renderAll();
    toast(asPages
      ? '已合成 1 件展品，共 ' + list.length + ' 页，可以翻页查看'
      : '已加入 ' + list.length + ' 件展品，请框选隋哥的发言并填写展签');
    if (last) openEditor(last.id);
  }

  /* ---------- 导出 / 导入 ---------- */
  function dataURLFromImage(im) {
    const w = Math.min(im.naturalWidth, 1400);
    const h = Math.round(w * im.naturalHeight / im.naturalWidth);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(im, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.86);
  }
  function blobToDataURL(blob) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => resolve('');
      fr.readAsDataURL(blob);
    });
  }
  let assetDataPromise = null;
  function loadAssetData() {
    if (window.MUSEUM_ASSETS) return Promise.resolve(window.MUSEUM_ASSETS);
    if (!assetDataPromise) {
      assetDataPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'assets-data.js';
        s.onload = () => resolve(window.MUSEUM_ASSETS || null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
      });
    }
    return assetDataPromise;
  }
  async function buildPayload() {
    const assets = await loadAssetData();
    const images = {};
    for (const ex of state.exhibits) {
      const pages = pagesOf(ex);
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const key = pageImgKey(ex.id, i);
        if (p.imgId) {
          const blob = await cloudImageBlob(p.imgId);
          if (blob) { images[key] = await blobToDataURL(blob); continue; }
        }
        if (p.blobKey) {
          const blob = await kvGet('blob:' + p.blobKey);
          if (blob) { images[key] = await blobToDataURL(blob); continue; }
        }
        if (p.img && p.img.startsWith('data:')) { images[key] = p.img; continue; }
        if (p.img && assets && assets[p.img]) { images[key] = assets[p.img]; continue; }
        try { images[key] = dataURLFromImage(await getPageImage(p)); } catch (e) {}
      }
      // 第一页同时按旧键存一份，老版本备份也能读
      if (images[pageImgKey(ex.id, 0)]) images[ex.id] = images[pageImgKey(ex.id, 0)];
    }
    // 身份头像也要一起打包，否则导出的单文件里头像会裂
    const avatars = {};
    for (const idn of state.identities) {
      const a = idn.avatar;
      if (!a || a.startsWith('data:')) continue;
      if (assets && assets[a]) { avatars[a] = assets[a]; continue; }
      try { avatars[a] = dataURLFromImage(await loadImage(a)); } catch (e) {}
    }
    return { version: 1, profile, exportedAt: new Date().toISOString(), settings, state, images, avatars };
  }
  function download(text, name, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  async function exportJSON() {
    toast('正在打包图片…');
    const payload = await buildPayload();
    download(JSON.stringify(payload), 'suige-museum-backup.json', 'application/json');
    toast('备份已导出');
  }
  async function importJSON(file) {
    try {
      const payload = JSON.parse(await file.text());
      if (!payload || !payload.state || !Array.isArray(payload.state.exhibits)) throw new Error('格式不对');
      state = payload.state;
      settings = Object.assign(settings, payload.settings || {});
      normalizeState();
      state.exhibits.forEach(ex => {
        pagesOf(ex).forEach((p, i) => {
          const data = payload.images && (payload.images[pageImgKey(ex.id, i)] || (i === 0 ? payload.images[ex.id] : null));
          if (data) { p.img = data; delete p.blobKey; }
        });
      });
      (state.identities || []).forEach(idn => {
        const a = payload.avatars && payload.avatars[idn.avatar];
        if (a) idn.avatar = a;
      });
      imgCache.clear();
      await persist();
      await renderAll();
      cloudResync();
      toast('导入完成，共 ' + state.exhibits.length + ' 件展品');
    } catch (e) {
      toast('导入失败：' + e.message);
    }
  }
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('加载失败：' + src));
      document.head.appendChild(s);
    });
  }
  let sourcePromise = null;
  function loadSource() {
    if (sourcePromise) return sourcePromise;
    sourcePromise = (async () => {
      try {
        const [css, js] = await Promise.all([
          fetch('styles.css', { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('css'); return r.text(); }),
          fetch('app.js', { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('js'); return r.text(); }),
        ]);
        return { css, js };
      } catch (e) {
        // file:// 下 fetch 读不到本地文件，改用 source-data.js 里打包的源码
        try {
          if (!window.MUSEUM_SOURCE) await loadScript('source-data.js');
          return window.MUSEUM_SOURCE || null;
        } catch (e2) { return null; }
      }
    })();
    return sourcePromise;
  }
  async function exportHTML() {
    toast('正在生成单文件网页…');
    const src = await loadSource();
    if (!src) { toast('导出失败：读不到样式或脚本源码'); return; }
    const payload = await buildPayload();
    // 快照里直接用内嵌图片，导出文件不依赖 assets/ 目录
    const snapshot = clone(payload.state);
    snapshot.exhibits.forEach(ex => {
      pagesOf(ex).forEach((p, i) => {
        const data = payload.images[pageImgKey(ex.id, i)];
        if (data) { p.img = data; delete p.blobKey; }
      });
    });
    snapshot.identities.forEach(idn => {
      const a = payload.avatars && payload.avatars[idn.avatar];
      if (a) idn.avatar = a;
    });
    const embeddedPayload = {
      version: 1, profile: uid('profile'), exportedAt: payload.exportedAt,
      settings: payload.settings, state: snapshot,
    };
    const node = document.documentElement.cloneNode(true);
    node.querySelectorAll('[data-dynamic]').forEach(n => { n.innerHTML = ''; });
    const body = node.querySelector('body');
    body.classList.remove('modal-open', 'edit');
    node.querySelectorAll('.modal').forEach(n => { n.hidden = true; });
    node.querySelectorAll('script[src],link[rel="stylesheet"]').forEach(n => n.remove());
    // 导出瞬间的提示条和预览图不要带进去
    const toastNode = node.querySelector('#toast');
    if (toastNode) { toastNode.hidden = true; toastNode.textContent = ''; }
    ['#ed-img', '#id-avatar-preview'].forEach(sel => { const n = node.querySelector(sel); if (n) n.removeAttribute('src'); });
    const old = node.querySelector('#embedded-state');
    if (old) old.remove();
    const head = node.querySelector('head');
    const style = document.createElement('style');
    style.textContent = src.css;
    head.appendChild(style);
    const s = document.createElement('script');
    s.id = 'embedded-state';
    s.type = 'application/json';
    s.textContent = JSON.stringify(embeddedPayload).replace(/</g, '\\u003c');
    head.appendChild(s);
    const app = document.createElement('script');
    app.textContent = src.js.replace(/<\/script/gi, '<\\/script');
    body.appendChild(app);
    download('<!doctype html>\n' + node.outerHTML, '隋哥纪念馆.html', 'text/html');
    toast('单文件网页已导出，可直接发给别人');
  }
  async function resetAll() {
    if (!confirm('恢复默认展品会清空你上传和修改的内容，确定吗？')) return;
    await kvDel(STATE_KEY);
    state = clone(SEED);
    normalizeState();
    imgCache.clear();
    await persist();
    await renderAll();
    cloudResync();
    toast('已恢复默认展品');
  }

  /* ---------- 投稿：把一件展品发布到全馆 ---------- */
  const sb = { files: [] };
  function renderSubmitFiles() {
    const box = $('#sb-files-list');
    if (!box) return;
    box.innerHTML = sb.files.length
      ? sb.files.map((f, i) => '<span class="chip">' + (i + 1) + '. ' + esc(f.name) + '</span>').join('')
      : '<span class="sb-empty">还没选图片</span>';
  }
  function openSubmit() {
    if (!cloudReady()) { toast('还没连上云端，稍等一秒再试'); return; }
    const f = $('#sb-form');
    f.reset();
    sb.files = [];
    renderSubmitFiles();
    $('#sb-identity').innerHTML = state.identities.map(i => '<option value="' + esc(i.id) + '">' + esc(i.name) + '</option>').join('') +
      '<option value="">（未指定）</option>';
    $('#sb-identity').value = state.identities[0] ? state.identities[0].id : '';
    const go = $('#sb-go');
    go.disabled = false;
    go.textContent = '发布到全馆';
    openModal('#submit');
  }
  async function submitExhibit() {
    const f = $('#sb-form');
    const files = sb.files;
    if (!files.length) { toast('先选至少一张图片'); return; }
    const go = $('#sb-go');
    go.disabled = true;
    try {
      const exId = uid('ex');
      const rows = [], pages = [];
      for (let i = 0; i < files.length; i++) {
        go.textContent = '上传中 ' + (i + 1) + '/' + files.length + '…';
        const c = await compressImage(files[i]);
        const imgId = uid('img');
        rows.push({ id: imgId, ex_id: exId, mime: 'image/jpeg', w: c.w, h: c.h, data: c.dataUrl });
        pages.push({ pid: uid('pg'), imgId: imgId, focus: DEFAULT_FOCUS.slice(), masks: [] });
      }
      const payload = {
        title: f.title.value.trim() || '未命名展品',
        quote: f.quote.value.trim(),
        note: f.note.value.trim(),
        group: f.group.value.trim(),
        identity: f.identity.value,
        tags: f.tags.value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        author: f.author.value.trim(),
        pages: pages,
      };
      go.textContent = '发布中…';
      // 图片表有外键，先建展品再传图
      await cloudRest('/exhibits', { method: 'POST', prefer: 'return=minimal', body: [{ id: exId, payload: payload }] });
      for (const row of rows) {
        await cloudRest('/exhibit_images', { method: 'POST', prefer: 'return=minimal', body: [row] });
      }
      await cloudPull();
      closeModal('#submit');
      await renderAll();
      await cloudAfterPull();
      toast('投稿成功，全馆都能看到了');
    } catch (e) {
      toast('投稿失败：' + cloudErr(e));
      go.disabled = false;
      go.textContent = '发布到全馆';
    }
  }

  /* ---------- 事件 ---------- */
  function bindUI() {
    $('#btn-mask').addEventListener('click', async () => {
      settings.maskOthers = !settings.maskOthers;
      await persist();
      await renderAll();
      if (!$('#lightbox').hidden && lb.ex) openLightbox(lb.ex.id);
      toast(settings.maskOthers ? '路人打码已开启' : '路人打码已关闭，注意保护群友隐私');
    });
    $('#btn-upload').addEventListener('click', () => $('#file-upload').click());
    $('#file-upload').addEventListener('change', (e) => { addFiles(e.target.files, false); e.target.value = ''; });
    $('#btn-upload-pages').addEventListener('click', () => $('#file-upload-pages').click());
    $('#file-upload-pages').addEventListener('change', (e) => { addFiles(e.target.files, true); e.target.value = ''; });
    $('#file-import').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importJSON(f);
      e.target.value = '';
    });
    $('#btn-edit').addEventListener('click', () => {
      editMode = !editMode;
      document.body.classList.toggle('edit', editMode);
      $('#btn-edit').classList.toggle('on', editMode);
      $('#btn-edit').textContent = editMode ? '✓ 退出编辑' : '✎ 编辑模式';
      toast(editMode ? '编辑模式：每件展品下方出现编辑按钮' : '已退出编辑模式');
    });
    $('#btn-random').addEventListener('click', () => {
      const list = state.exhibits;
      if (!list.length) return;
      openLightbox(list[Math.floor(Math.random() * list.length)].id);
    });
    const more = $('#btn-more'), panel = $('#more-menu');
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      panel.hidden = !panel.hidden;
      more.setAttribute('aria-expanded', String(!panel.hidden));
    });
    document.addEventListener('click', (e) => {
      if (!panel.hidden && !panel.contains(e.target)) panel.hidden = true;
    });

    document.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-act],[data-filter-id],[data-filter-tag],[data-filter-group]');
      if (!t) return;
      const id = t.dataset.id;
      if (t.dataset.filterId) { filter.identity = t.dataset.filterId; renderFilters(); renderHall(); return; }
      if (t.dataset.filterTag) { filter.tag = t.dataset.filterTag; renderFilters(); renderHall(); return; }
      if (t.dataset.filterGroup) { filter.group = t.dataset.filterGroup; renderFilters(); renderHall(); return; }
      switch (t.dataset.act) {
        case 'open': openLightbox(id, t.dataset.page); break;
        case 'page': flipCard(id, Number(t.dataset.dir) || 0); break;
        case 'goto-page': gotoCardPage(id, Number(t.dataset.page) || 0); break;
        case 'rate': rateHao(id, t.dataset.hao, t.dataset.star); break;
        case 'edit': openEditor(id); break;
        case 'up': moveExhibit(id, -1); break;
        case 'down': moveExhibit(id, 1); break;
        case 'del': {
          const ex = state.exhibits.find(x => x.id === id);
          if (ex && confirm('确定删除「' + (ex.title || '未命名展品') + '」？')) removeExhibit(id);
          break;
        }
        case 'id-edit': openIdEditor(id); break;
        case 'id-new': openIdEditor(null); break;
        case 'random': {
          const list = state.exhibits;
          if (list.length) openLightbox(list[Math.floor(Math.random() * list.length)].id);
          break;
        }
        case 'upload': $('#file-upload').click(); break;
        case 'upload-pages': $('#file-upload-pages').click(); break;
        case 'submit': openSubmit(); break;
        case 'export-json': panel.hidden = true; exportJSON(); break;
        case 'import-json': panel.hidden = true; $('#file-import').click(); break;
        case 'export-html': panel.hidden = true; exportHTML(); break;
        case 'reset': panel.hidden = true; resetAll(); break;
      }
    });

    document.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'filter-q') {
        filter.q = e.target.value;
        renderHall();
      }
    });

    /* 灯箱交互 */
    $('#lb-close').addEventListener('click', () => closeModal('#lightbox'));
    $('#lb-prev').addEventListener('click', () => stepExhibit(-1));
    $('#lb-next').addEventListener('click', () => stepExhibit(1));
    $('#lb-page-prev').addEventListener('click', () => stepPage(-1));
    $('#lb-page-next').addEventListener('click', () => stepPage(1));
    $('#lb-zoom-in').addEventListener('click', () => { const s = $('#lb-stage'); zoomAt(s.clientWidth / 2, s.clientHeight / 2, 1.25); });
    $('#lb-zoom-out').addEventListener('click', () => { const s = $('#lb-stage'); zoomAt(s.clientWidth / 2, s.clientHeight / 2, 0.8); });
    $('#lb-reset').addEventListener('click', () => fitLb(true));
    const stage = $('#lb-stage');
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 0.89);
    }, { passive: false });
    stage.addEventListener('dblclick', () => fitLb(true));
    stage.addEventListener('pointerdown', (e) => {
      lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      if (lb.pointers.size === 1) { lb.drag = { x: e.clientX, y: e.clientY, ox: lb.x, oy: lb.y }; stage.classList.add('dragging'); }
      if (lb.pointers.size === 2) {
        const p = Array.from(lb.pointers.values());
        lb.pinch = { d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), s: lb.scale };
        lb.drag = null;
      }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!lb.pointers.has(e.pointerId)) return;
      lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (lb.pointers.size === 2 && lb.pinch) {
        const p = Array.from(lb.pointers.values());
        const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        const r = stage.getBoundingClientRect();
        const cx = (p[0].x + p[1].x) / 2 - r.left, cy = (p[0].y + p[1].y) / 2 - r.top;
        zoomAt(cx, cy, (d / lb.pinch.d) * (lb.pinch.s / lb.scale));
      } else if (lb.drag) {
        lb.x = lb.drag.ox + (e.clientX - lb.drag.x);
        lb.y = lb.drag.oy + (e.clientY - lb.drag.y);
        clampLb(); applyLb();
      }
    });
    const endPtr = (e) => {
      lb.pointers.delete(e.pointerId);
      if (lb.pointers.size < 2) lb.pinch = null;
      if (lb.pointers.size === 0) { lb.drag = null; stage.classList.remove('dragging'); }
    };
    stage.addEventListener('pointerup', endPtr);
    stage.addEventListener('pointercancel', endPtr);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ['#lightbox', '#editor', '#id-editor', '#submit'].forEach(sel => { if (!$(sel).hidden) closeModal(sel); });
        return;
      }
      if (!$('#lightbox').hidden) {
        if (e.key === 'ArrowLeft') stepPage(-1);
        if (e.key === 'ArrowRight') stepPage(1);
        if (e.key === 'ArrowUp') stepExhibit(-1);
        if (e.key === 'ArrowDown') stepExhibit(1);
      }
    });

    /* 拖放上传 */
    const dz = $('#dropzone');
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragDepth++; dz.hidden = false;
    });
    window.addEventListener('dragover', (e) => { e.preventDefault(); });
    window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dz.hidden = true; });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0; dz.hidden = true;
      if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });

    let rz = null;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(() => { renderHall(); if (!$('#lightbox').hidden) fitLb(false); }, 220);
    });

    const sbBtn = $('#btn-submit');
    if (sbBtn) sbBtn.addEventListener('click', openSubmit);
    const sbFiles = $('#sb-files');
    if (sbFiles) sbFiles.addEventListener('change', (e) => {
      sb.files = Array.from(e.target.files || []).filter(f => f.type && f.type.startsWith('image/'));
      renderSubmitFiles();
    });
    ['#sb-close', '#sb-cancel'].forEach(sel => {
      const n = $(sel);
      if (n) n.addEventListener('click', () => closeModal('#submit'));
    });
    const sbForm = $('#sb-form');
    if (sbForm) sbForm.addEventListener('submit', (e) => { e.preventDefault(); submitExhibit(); });

    const refreshBtn = $('#cloud-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => cloudRefresh(false));
    // 切回页面时顺手拉一次别人的新打分
    document.addEventListener('visibilitychange', () => { if (!document.hidden) cloudRefresh(true); });

    bindEditor();
    bindIdEditor();
  }

  /* ---------- 启动 ---------- */
  async function init() {
    db = await openDB();
    const saved = await kvGet(STATE_KEY);
    if (saved && saved.state && Array.isArray(saved.state.exhibits)) {
      state = saved.state;
      settings = Object.assign(settings, saved.settings || {});
    } else if (embedded && embedded.state) {
      state = embedded.state;
      settings = Object.assign(settings, embedded.settings || {});
    } else {
      state = clone(SEED);
    }
    normalizeState();
    await persist();   // 把迁移后的分页结构落盘，下次打开不用再迁
    bindUI();
    await renderAll();
    renderCloudBar();
    cloudConnect().then(() => refreshHaoViews());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
