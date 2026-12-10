'use strict';
// ---- IndexedDB ----
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('cinema-handasa', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('meta', { keyPath: 'id' }); d.createObjectStore('blobs'); };
    r.onsuccess = () => { db = r.result; res(); };
    r.onerror = () => rej(r.error);
  });
  const tx = (s, m, f) => new Promise((res, rej) => { const t = db.transaction(s, m); const o = f(t); t.oncomplete = () => res(o.result); t.onerror = () => rej(t.error); });
  return {
    open,
    all: () => tx('meta', 'readonly', t => t.objectStore('meta').getAll()),
    putMeta: m => tx('meta', 'readwrite', t => t.objectStore('meta').put(m)),
    putBlob: (id, b) => tx('blobs', 'readwrite', t => t.objectStore('blobs').put(b, id)),
    getBlob: id => tx('blobs', 'readonly', t => t.objectStore('blobs').get(id)),
    del: id => new Promise((res, rej) => { const t = db.transaction(['meta', 'blobs'], 'readwrite'); t.objectStore('meta').delete(id); t.objectStore('blobs').delete(id); t.oncomplete = res; t.onerror = () => rej(t.error); }),
  };
})();

const $ = s => document.querySelector(s);
const fmt = s => { s = Math.floor(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const mb = n => (n / 1048576).toFixed(1) + ' MB';
let items = [], filter = 'الكل';

async function refresh() {
  items = (await DB.all()).sort((a, b) => b.added - a.added);
  const pls = ['الكل', ...new Set(items.map(i => i.playlist))].filter((v, i, a) => a.indexOf(v) === i);
  const sel = $('#plFilter'); sel.innerHTML = '';
  pls.forEach(p => { const o = document.createElement('option'); o.textContent = p; sel.appendChild(o); });
  sel.value = pls.includes(filter) ? filter : 'الكل'; filter = sel.value;
  const list = $('#list'); list.innerHTML = '';
  const shown = items.filter(i => filter === 'الكل' || i.playlist === filter);
  $('#empty').hidden = items.length > 0;
  for (const it of shown) {
    const d = document.createElement('div'); d.className = 'item'; d.dataset.id = it.id;
    const pct = it.duration ? Math.round(100 * it.resume / it.duration) : 0;
    d.innerHTML = `<div class="t"><div></div><div class="m">${mb(it.size)} · ${it.playlist}${pct ? ' · ' + pct + '%' : ''}</div></div><button data-a="play">▶</button><button data-a="pl">📁</button><button data-a="del">🗑</button>`;
    d.querySelector('.t div').textContent = it.title;
    list.appendChild(d);
  }
  if (navigator.storage?.estimate) { const e = await navigator.storage.estimate(); $('#storage').textContent = `المساحة المستخدمة: ${mb(e.usage || 0)}${e.quota ? ' من ' + mb(e.quota) : ''}`; }
}

async function addBlob(blob, title) {
  const id = crypto.randomUUID();
  await DB.putBlob(id, blob);
  await DB.putMeta({ id, title, size: blob.size, type: blob.type, added: Date.now(), resume: 0, duration: 0, playlist: 'عام' });
  await refresh();
}

$('#file').addEventListener('change', async e => {
  for (const f of e.target.files) await addBlob(f, f.name.replace(/\.[^.]+$/, ''));
  e.target.value = '';
});
$('#plFilter').addEventListener('change', e => { filter = e.target.value; refresh(); });
$('#list').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.closest('.item').dataset.id; const it = items.find(i => i.id === id);
  if (b.dataset.a === 'play') openPlayer(it);
  if (b.dataset.a === 'del' && confirm('حذف؟')) { await DB.del(id); refresh(); }
  if (b.dataset.a === 'pl') { const n = prompt('اسم القائمة', it.playlist); if (n) { it.playlist = n.trim(); await DB.putMeta(it); refresh(); } }
});

// ---- downloads (direct links, with progress; needs CORS) ----
$('#dlBtn').onclick = () => $('#dlg').showModal();
$('#dlForm').addEventListener('submit', e => {
  const go = e.submitter?.value === 'go';
  const url = $('#dlUrl').value.trim(), name = $('#dlName').value.trim();
  $('#dlg').close();
  if (go && /^https?:\/\//.test(url)) download(url, name || decodeURIComponent(url.split('/').pop().split('?')[0]).replace(/\.[^.]+$/, '') || 'فيديو');
  $('#dlUrl').value = ''; $('#dlName').value = '';
});
async function download(url, title) {
  const job = document.createElement('div'); job.className = 'item';
  job.innerHTML = '<div class="t"><div></div><div class="prog"><i></i></div></div>';
  job.querySelector('.t div').textContent = '⬇ ' + title; $('#jobs').appendChild(job);
  const bar = job.querySelector('i');
  try {
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    const total = +r.headers.get('content-length') || 0; const rd = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; if (total) bar.style.width = (100 * got / total) + '%'; }
    await addBlob(new Blob(chunks, { type: r.headers.get('content-type') || 'video/mp4' }), title);
    job.remove();
  } catch (err) { job.querySelector('.t div').textContent = '❌ ' + title + ' — ' + err.message + ' (غالبًا CORS؛ ضيف الملف يدويًا)'; }
}

// ---- player ----
let cur, media, objUrl, sleepT, audioMode = false;
async function openPlayer(it) {
  cur = it; $('#player').hidden = false; $('#title').textContent = it.title;
  const blob = await DB.getBlob(it.id); objUrl = URL.createObjectURL(blob);
  mountMedia(it.resume || 0, true);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: it.title, artist: 'سينما الهندسة' });
    const a = (n, f) => { try { navigator.mediaSession.setActionHandler(n, f); } catch {} };
    a('play', () => media.play()); a('pause', () => media.pause());
    a('seekbackward', () => skip(-15)); a('seekforward', () => skip(15));
    a('seekto', d => { media.currentTime = d.seekTime; });
  }
}
function mountMedia(at, autoplay) {
  const keep = media && !media.paused;
  if (media) { media.pause(); media.remove(); }
  media = document.createElement(audioMode ? 'audio' : 'video');
  media.setAttribute('playsinline', ''); media.preload = 'metadata'; if (!audioMode) media.controls = false;
  media.src = objUrl;
  const st = $('#stage'); st.innerHTML = '';
  if (audioMode) { st.innerHTML = '<div class="audio">🎧</div>'; st.appendChild(media); media.style.display = 'none'; } else st.appendChild(media);
  media.addEventListener('loadedmetadata', () => { if (at > 5) media.currentTime = at; media.playbackRate = +$('#speed').value; if (cur.duration !== media.duration) { cur.duration = media.duration; DB.putMeta(cur); } $('#dur').textContent = fmt(media.duration); if (autoplay || keep) media.play().catch(() => {}); });
  media.addEventListener('timeupdate', () => { $('#cur').textContent = fmt(media.currentTime); $('#seek').value = media.duration ? 1000 * media.currentTime / media.duration : 0; if (Math.floor(media.currentTime) % 5 === 0) save(); });
  media.addEventListener('play', () => $('#play').textContent = '⏸');
  media.addEventListener('pause', () => { $('#play').textContent = '▶'; save(); });
  media.addEventListener('ended', () => { cur.resume = 0; DB.putMeta(cur); });
}
function save() { if (cur && media && media.currentTime) { cur.resume = (media.duration && media.currentTime > media.duration - 3) ? 0 : media.currentTime; DB.putMeta(cur); } }
function skip(d) { media.currentTime = Math.max(0, media.currentTime + d); }
$('#play').onclick = () => media.paused ? media.play() : media.pause();
$('#back').onclick = () => skip(-15); $('#fwd').onclick = () => skip(15);
$('#seek').oninput = e => { if (media.duration) media.currentTime = media.duration * e.target.value / 1000; };
$('#speed').onchange = e => { media.playbackRate = +e.target.value; };
$('#sleep').onchange = e => { clearTimeout(sleepT); const m = +e.target.value; if (m) sleepT = setTimeout(() => media.pause(), m * 60000); };
$('#audioOnly').onchange = e => { audioMode = e.target.checked; const t = media.currentTime; mountMedia(t, false); };
$('#close').onclick = () => { save(); media.pause(); media.remove(); media = null; URL.revokeObjectURL(objUrl); clearTimeout(sleepT); $('#sleep').value = 0; $('#player').hidden = true; refresh(); };

(async () => {
  await DB.open(); await refresh();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
