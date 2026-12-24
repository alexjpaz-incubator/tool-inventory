// Tool Inventory front end: a small single-page app with no build step.

import { api, downscale, esc, toast } from './util.js';
import { icon } from './icons.js';
import { TOOL_ICONS, toolIcon, toolSvg } from './tool-icons.js';
import { GROUPS, KINDS, badges, ask, chipPicker, colorOf, editName, label, lists, loadLists } from './tags.js';
import { pickItems, thumb, viewLabels } from './labels.js';
import { openCamera } from './camera.js';
import { queuePhoto, setupPhotoQueue } from './photo-queue.js';
import * as capture from './capture.js';

const app = document.getElementById('app');
const offlineBanner = document.getElementById('offline-banner');
const spinner = '<div class="spinner" role="status" aria-label="Loading"></div>';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const place = (x) => [x.house, x.room].filter(Boolean).join(' · ');
const whereIs = (tool) => [tool.bag_name, place(tool)].filter(Boolean).join(' · ') || 'No place yet';

const asBag = (b) => ({ ...b, isBag: true });
async function inventory() {
  const { tools, bags } = await api('/api/inventory');
  return { tools, bags: bags.map(asBag) };
}

// ---------- activity ----------

// The latest few lines of an activity log, with a button for the rest. The same line several
// times in a row, such as after adding five photos, shows once with a count.
const RECENT = 5;
const LOG_ICONS = { added: 'plus', name: 'pencil', place: 'map-marker', tags: 'palette', notes: 'note-text', tool: 'toolbox', photo: 'camera' };

function drawActivity(el, activity) {
  const lines = [];
  for (const a of activity) {
    const last = lines.at(-1);
    if (last?.text === a.text && new Date(last.created_at) - new Date(a.created_at) < 3600_000) last.n++;
    else lines.push({ ...a, n: 1 });
  }
  const show = (all) => {
    el.dataset.all = all;
    el.innerHTML = `<ul class="list">${(all ? lines : lines.slice(0, RECENT)).map((a) => `
      <li>${icon(LOG_ICONS[a.kind] ?? 'pencil', 20)}
        <div class="grow"><div class="log-text">${esc(a.text)}${a.n > 1 ? ` <span class="muted">×${a.n}</span>` : ''}</div>
        <time class="sub" datetime="${esc(a.created_at)}">${new Date(a.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</time></div>
      </li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>
      ${!all && lines.length > RECENT ? `<button type="button" class="link-btn">Show all ${lines.length}</button>` : ''}`;
    el.querySelector('button')?.addEventListener('click', () => show(true));
  };
  show(el.dataset.all === 'true');
}

// ---------- home: tools or bags, in one house or everywhere ----------

const cover = (x, holder) => (x.cover ? `<img class="cover" src="/photos/${esc(x.cover)}" alt="" loading="lazy">` : `<div class="cover placeholder">${holder}</div>`);

const toolCard = (t) => `<a class="card" href="/t/${esc(t.id)}" data-link>
  ${cover(t, toolSvg(t, 64))}
  <div class="body">
    <div class="title">${t.cover ? `<span class="kind">${toolSvg(t, 20)}</span>` : ''}${esc(t.name)}</div>
    ${t.bag_name ? `<div class="in-bag">${icon('toolbox', 18)}<span>${esc(t.bag_name)}</span></div>` : ''}
    <div class="tags">${badges(t) || (t.bag_name ? '' : '<span class="meta">No place yet</span>')}</div>
  </div></a>`;

const SHOW_ICONS = 6;
function bagCard(b, tools) {
  const inside = tools.filter((t) => t.bag_id === b.id);
  return `<a class="card" href="/b/${esc(b.id)}" data-link>
    ${cover(b, icon('toolbox', 64))}
    <div class="body">
      <div class="title">${esc(b.name)}</div>
      <div class="tags">${badges(b) || '<span class="meta">No place yet</span>'}</div>
      <div class="inside">${inside.slice(0, SHOW_ICONS).map((t) => toolSvg(t, 20)).join('')}<span class="meta">${inside.length ? plural(inside.length, 'tool') : 'Empty'}</span></div>
    </div></a>`;
}

let refreshHome = () => {}; // draws the lists again, if they are showing
let house = localStorage.house ?? ''; // the house to look in; '' for all
let filter = null; // { kind: 'room' | 'tag' | 'loose', name }

async function viewHome(show) {
  document.title = 'Tool Inventory';
  app.innerHTML = `
    <div class="search-row">
      <input class="search" type="search" id="q" placeholder="Search, e.g. drill" value="${esc(new URLSearchParams(location.search).get('q') || '')}" autocomplete="off" aria-label="Search">
      <button type="button" class="btn" id="filter-btn" aria-expanded="false" aria-controls="filters">${icon('filter-variant', 22)}Filter</button>
    </div>
    <div id="filters" hidden></div>
    <nav class="switch" aria-label="Show"><a href="/" data-link ${show === 'tools' ? 'aria-current="page"' : ''}>Tools</a><a href="/bags" data-link ${show === 'bags' ? 'aria-current="page"' : ''}>Bags</a></nav>
    <div id="houses" class="chips" role="group" aria-label="House"></div>
    <div id="results">${spinner}</div>`;
  const $ = (id) => document.getElementById(id);
  const input = $('q');
  let data = null;

  const matches = (x, words, extra = []) => {
    const text = [x.name, x.id, x.house, x.room, x.bag_name, x.notes, ...(x.tags ?? []), x.isBag ? '' : TOOL_ICONS[toolIcon(x)].label, ...extra].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const passes = (x) => (!house || x.house.toLowerCase() === house.toLowerCase())
    && (!filter || (filter.kind === 'room' ? x.room === filter.name : filter.kind === 'tag' ? x.tags?.includes(filter.name) : !x.isBag && !x.bag_id));

  function draw() {
    if (!data) return;
    const names = [...new Map([...lists.house, ...data.tools.map((t) => t.house), ...data.bags.map((b) => b.house)].filter(Boolean).map((n) => [n.toLowerCase(), n])).values()];
    if (house && !names.some((n) => n.toLowerCase() === house.toLowerCase())) house = ''; // renamed or removed
    const items = data[show];
    $('houses').innerHTML = [['', names.length === 2 ? 'Both houses' : 'Everywhere'], ...names.map((n) => [n, n])].map(([value, text]) => {
      const n = value ? items.filter((x) => x.house.toLowerCase() === value.toLowerCase()).length : items.length;
      return `<button type="button" class="chip ${value ? `c-${colorOf('house', value)}` : ''}" data-house="${esc(value)}" aria-pressed="${value.toLowerCase() === house.toLowerCase()}">${value ? label('house', text) : text}<span class="count">${n}</span></button>`;
    }).join('');
    drawFilters(items);

    const term = input.value.trim();
    history.replaceState(null, '', location.pathname + (term ? `?q=${encodeURIComponent(term)}` : ''));
    const words = term.toLowerCase().split(/\s+/).filter(Boolean);
    const tools = data.tools.filter((t) => passes(t) && matches(t, words));
    const bags = data.bags.filter((b) => passes(b) && matches(b, words));
    const gallery = (html) => `<div class="gallery">${html.join('')}</div>`;
    const list = { tools: tools.map(toolCard), bags: bags.map((b) => bagCard(b, data.tools)) };
    // A search also says what it found under the other tab.
    const other = show === 'tools' ? 'bags' : 'tools';
    const found = [
      list[show].length ? gallery(list[show]) : '',
      words.length && list[other].length ? `<h2>${other === 'bags' ? 'Bags' : 'Tools'}</h2>${gallery(list[other])}` : '',
    ].join('');
    $('results').innerHTML = (show === 'bags' && !words.length ? `<div class="row" style="margin-top:12px"><a class="btn" href="/bags/new" data-link>${icon('plus', 20)}New bag</a></div>` : '') + (found || (items.length
      ? '<p class="muted center">Nothing matches.</p>'
      : `<div class="panel center" style="margin-top:16px"><h2>No ${show} yet</h2><p class="muted">${show === 'tools'
        ? 'Tap the camera button to photograph your first tool. It gets a name, an icon and a code, and next time a photo will find it again.'
        : 'Add the bags and boxes your tools live in, then put tools in them.'}</p></div>`));
  }

  function drawFilters(items) {
    const count = (kind, get) => {
      const counts = new Map();
      for (const x of items) for (const name of get(x)) counts.set(name, (counts.get(name) ?? 0) + 1);
      return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20).map(([name, n]) => chip(kind, name, n, label(kind, name)));
    };
    const chip = (kind, name, n, html) => `<button type="button" class="tag c-${kind === 'loose' ? 'gray' : colorOf(kind, name)}" data-kind="${kind}" data-name="${esc(name)}"
      aria-pressed="${filter?.kind === kind && filter.name === name}">${html}<span class="count">${n}</span></button>`;
    const loose = items.filter((x) => !x.isBag && !x.bag_id).length;
    const rows = [count('room', (x) => (x.room ? [x.room] : [])), [...(loose ? [chip('loose', '', loose, 'Not in a bag')] : []), ...count('tag', (x) => x.tags ?? [])]].filter((r) => r.length);
    $('filters').innerHTML = rows.map((r) => `<div class="tags filters">${r.join('')}</div>`).join('') || '<p class="muted">Rooms and tags show up here.</p>';
    $('filter-btn').innerHTML = `${icon(filter ? 'close' : 'filter-variant', 22)}${filter ? esc(filter.name || 'Not in a bag') : 'Filter'}`;
    $('filter-btn').classList.toggle('on', !!filter);
  }

  const openFilters = (open) => {
    $('filters').hidden = !open;
    $('filter-btn').setAttribute('aria-expanded', open);
  };
  $('filter-btn').addEventListener('click', () => {
    if (filter) { filter = null; draw(); } else openFilters($('filters').hidden);
  });
  $('filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    filter = { kind: b.dataset.kind, name: b.dataset.name };
    openFilters(false);
    draw();
  });
  $('houses').addEventListener('click', (e) => {
    const b = e.target.closest('[data-house]');
    if (!b) return;
    localStorage.house = house = b.dataset.house;
    draw();
  });
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(draw, 120); });

  const results = $('results');
  const load = async () => {
    await saving;
    try { [data] = await Promise.all([inventory(), loadLists()]); }
    catch (e) { if (results.isConnected) results.innerHTML = `<p class="muted center">${esc(e.message)}</p>`; return; }
    if (results.isConnected) draw();
  };
  refreshHome = () => { if (results.isConnected) load(); };
  await load();
}

const picker = (el, kind, value, onChange) => chipPicker(el, kind, value, onChange, (err) => toast(err.message));

// Every house, room and tag, to rename or recolor.
async function viewNames() {
  document.title = 'Houses, rooms and tags · Tool Inventory';
  app.innerHTML = spinner;
  let data;
  const load = async () => { [data] = await Promise.all([inventory(), loadLists(true)]); };
  try { await load(); }
  catch (e) { app.innerHTML = `<p class="center">${esc(e.message)}</p>`; return; }
  app.innerHTML = '<h1>Houses, rooms and tags</h1><p class="muted">Tap a house or room to rename it, or anything to change its color.</p><div id="all-names"></div>';
  const el = document.getElementById('all-names');
  const draw = () => {
    const all = [...data.tools, ...data.bags];
    el.innerHTML = [...KINDS, 'tag'].map((kind) => {
      const used = all.flatMap((x) => (kind === 'tag' ? x.tags ?? [] : [x[kind]])).filter(Boolean);
      const names = [...new Map([...used, ...(lists[kind] ?? [])].map((n) => [n.toLowerCase(), n])).values()].sort((a, b) => a.localeCompare(b));
      return names.length ? `<h2>${GROUPS[kind]?.title ?? 'Tag'}s</h2><div class="chips">${names.map((n) =>
        `<button type="button" class="chip c-${colorOf(kind, n)}" data-kind="${kind}" data-name="${esc(n)}">${label(kind, n)}</button>`).join('')}</div>` : '';
    }).join('');
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-name]');
    if (!b) return;
    try { if (await editName(b.dataset.kind, b.dataset.name) !== null) { await load(); draw(); } }
    catch (err) { toast(err.message); }
  });
  draw();
}

// ---------- one-tap photo: find the matching tool, or create an entry, in the background ----------

// Shown once on the tool page that a photo led to, so a wrong guess is easy to undo.
// { code, kind: 'match' | 'new', blob, suggestion, similar, checked }
let notice = null;

function openPhotoResult(job) {
  const { tool, isNew, blobs, suggestion, similar, checked } = job;
  notice = { code: tool.id, kind: isNew ? 'new' : 'match', blob: blobs[0], suggestion, similar, checked };
  navigate(`/t/${tool.id}`);
}

function noticeHtml(tool) {
  if (notice?.code !== tool.id) return '';
  if (notice.kind === 'match') {
    return `<div class="notice" id="notice"><p>This looks like the tool in your photo.</p>
      <div class="row"><button type="button" class="btn" data-notice="add">Add photo</button><button type="button" class="btn" data-notice="split">Not this tool</button></div></div>`;
  }
  return `<div class="notice" id="notice"><p>${notice.checked ? 'New tool added.' : "New tool added. I couldn't check whether you already have it."}</p>
    <div class="row"><button type="button" class="btn" data-notice="merge">Already have it?</button></div></div>`;
}

function setupNotice(tool) {
  document.getElementById('notice')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-notice]');
    if (!btn) return;
    const { blob, suggestion, similar } = notice;
    btn.disabled = true;
    try {
      if (btn.dataset.notice === 'add') {
        await capture.uploadPhoto(tool.id, blob);
        notice = null;
        toast('Photo added');
        await viewTool(tool.id);
      } else if (btn.dataset.notice === 'split') {
        // An automatic match comes without a name, so ask for one now.
        const created = await capture.createTool(suggestion ?? (await capture.identify([blob])).suggestion);
        await capture.uploadPhoto(created.id, blob);
        notice = { code: created.id, kind: 'new', checked: true, similar: [tool, ...similar] };
        navigate(`/t/${created.id}`, true);
      } else {
        const into = await pickTool(tool.id, similar);
        if (into) {
          await api(`/api/tools/${tool.id}/merge`, { method: 'POST', json: { into } });
          notice = null;
          toast('Photo moved to the existing tool');
          navigate(`/t/${into}`, true);
        }
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });
}

// Choose one from a list. Resolves to its code, or null. extra: more buttons under the list, as HTML.
function pickOne(title, items, extra = '') {
  return ask(`<form method="dialog" class="pick-one"><h2>${esc(title)}</h2>
    ${items.length > 6 ? '<input type="search" placeholder="Show only, e.g. garage" autocomplete="off" aria-label="Show only" style="margin-bottom:12px">' : ''}
    ${items.length ? `<ul class="list">${items.map((x) => `<li data-text="${esc([x.name, x.id, x.bag_name, x.house, x.room, ...(x.tags ?? [])].join(' ').toLowerCase())}"><button class="match" value="${esc(x.id)}">${thumb(x)}
      <span class="grow"><strong>${esc(x.name)}</strong><span class="sub">${esc(x.isBag ? place(x) || 'No place yet' : whereIs(x))}</span></span></button></li>`).join('')}</ul>` : '<p class="muted">Nothing to choose from yet.</p>'}
    <div class="row" style="margin-top:12px">${extra}<button class="btn" value="">Cancel</button></div></form>`, {
    setup: (dlg) => {
      const only = dlg.querySelector('input');
      only?.addEventListener('input', () => {
        const term = only.value.trim().toLowerCase();
        for (const li of dlg.querySelectorAll('[data-text]')) li.hidden = !li.dataset.text.includes(term);
      });
      only?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // would choose the first one
    },
    read: (dlg) => dlg.returnValue || null,
  });
}

// Asks which existing tool this is; similar tools come first.
async function pickTool(exclude, similar = []) {
  const { tools } = await inventory();
  const first = similar.map((s) => tools.find((t) => t.id === s.id)).filter(Boolean);
  return pickOne('Which tool is it?', [...new Set([...first, ...tools])].filter((t) => t.id !== exclude));
}

function setupCamera() {
  const camera = document.getElementById('camera-input');
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-take-photo]')) return;
    let shot;
    try { shot = await openCamera(); }
    catch { camera.click(); return; } // no live camera, or it is blocked: use the phone's camera app
    if (shot?.path) navigate(shot.path);
    else if (shot?.match) {
      notice = { code: shot.match.id, kind: 'match', blob: shot.photo, similar: [], checked: true };
      toast(`Found ${shot.match.name}`);
      navigate(`/t/${shot.match.id}`);
    } else if (shot) queuePhoto(shot.photo);
  });
  camera.addEventListener('change', () => {
    const file = camera.files[0];
    camera.value = ''; // so the same file can be picked again
    if (file) queuePhoto(file);
  });
}

// ---------- bulk add ----------

// Applied to every new tool; kept while the app is open. bag is { id, name } or null.
const bulk = { bag: null, house: '', room: '', tags: '' };

const currentExtra = () => ({ ...(bulk.bag ? { bag_id: bulk.bag.id } : { house: bulk.house, room: bulk.room }), tags: bulk.tags.split(',') });

function jobRow(j) {
  const status = {
    waiting: 'Waiting…',
    working: '<span class="spinner small"></span> Checking…',
    failed: `Failed: ${esc(j.error)}`,
    new: j.checked === false ? "New tool. Couldn't check for a match." : 'New tool',
    added: 'Added to this tool',
  }[j.status];
  const done = j.status === 'new' || j.status === 'added';
  return `<li class="match" data-job="${j.id}">
    <img src="${j.url}" alt="">
    <div class="grow">
      ${done ? `<a href="/t/${esc(j.tool.id)}" data-link><strong>${esc(j.tool.name)}</strong></a>` : ''}
      <div class="sub">${status}${done ? ` · ${esc(whereIs(j.tool))}` : ''}</div>
      ${j.status === 'new' ? '<button type="button" class="link-btn" data-act="merge">Already have it?</button>' : ''}
      ${j.status === 'added' ? '<button type="button" class="link-btn" data-act="split">Not this tool</button>' : ''}
      ${j.status === 'failed' ? '<button type="button" class="link-btn" data-act="retry">Try again</button>' : ''}
    </div></li>`;
}

// ?bag=CODE starts with that bag.
async function viewImport() {
  document.title = 'Bulk add · Tool Inventory';
  app.innerHTML = spinner;
  const code = new URLSearchParams(location.search).get('bag');
  if (code) {
    try { ({ bag: bulk.bag } = await api(`/api/bags/${code}`)); }
    catch (e) { toast(e.message); }
  }
  app.innerHTML = `
    <h1>Bulk add</h1>
    <div class="panel">
      <h2>Where the new tools go</h2><div id="x-place"></div>
      <label for="x-tags">Extra tags for new tools</label>
      <input id="x-tags" name="tags" value="${esc(bulk.tags)}" placeholder="Optional, separated by commas" autocapitalize="none">
    </div>
    <div class="panel" style="margin-top:12px">
      <h2 style="margin-top:12px">Take pictures</h2>
      <p class="muted">Take a few pictures of each tool, then tap Next tool.</p>
      <button type="button" class="btn btn-primary" id="start-camera">Start camera</button>
      <h2>Upload photos</h2>
      <p class="muted">Pick any number of photos, each of one tool. Photos of the same tool are put together.</p>
      <button type="button" class="btn btn-primary" id="start-upload">Choose photos</button>
    </div>
    <div id="jobs"></div>`;
  setupPlace(document.getElementById('x-place'), bulk, (change) => Object.assign(bulk, change));
  document.getElementById('x-tags').addEventListener('input', (e) => { bulk.tags = e.target.value; });
  document.getElementById('start-camera').addEventListener('click', openBulkCamera);
  document.getElementById('start-upload').addEventListener('click', () => document.getElementById('batch-input').click());
  const el = document.getElementById('jobs');
  el.addEventListener('click', async (e) => {
    if (e.target.closest('#clear-jobs')) return capture.clearFinished();
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const job = capture.jobs.find((j) => String(j.id) === btn.closest('[data-job]').dataset.job);
    btn.disabled = true;
    try {
      if (btn.dataset.act === 'retry') capture.retryJob(job);
      else if (btn.dataset.act === 'split') await capture.splitJob(job);
      else {
        const into = await pickTool(job.tool.id, job.similar);
        if (into) await capture.mergeJob(job, into);
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });
  renderJobs();
}

function renderJobs() {
  const el = document.getElementById('jobs');
  if (!el) return;
  const jobs = capture.jobs.filter((j) => !j.single);
  if (!jobs.length) { el.innerHTML = ''; return; }
  const left = capture.pendingJobs();
  const fresh = [...new Set(jobs.filter((j) => j.status === 'new').map((j) => j.tool.id))];
  el.innerHTML = `<h2>${left ? `Working: ${jobs.length - left} of ${jobs.length} done` : 'Finished'}</h2>
    <p class="muted">${left ? 'Keep the app open until this finishes.' : 'Check the matches below and fix any that are wrong.'}</p>
    <ul class="list">${jobs.map(jobRow).join('')}</ul>
    ${left ? '' : `<div class="row" style="margin-top:12px">${fresh.length ? `<a class="btn btn-primary" href="/labels?codes=${fresh.join(',')}" data-link>${icon('label', 20)}Print their labels</a>` : ''}<button type="button" class="btn" id="clear-jobs">Clear list</button></div>`}`;
}

function setupBulk() {
  capture.onJobsChange(renderJobs);
  const input = document.getElementById('batch-input');
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    for (const f of files) capture.addJob([f], currentExtra());
  });
  window.addEventListener('beforeunload', (e) => { if (capture.hasUnsaved()) e.preventDefault(); });
}

async function openBulkCamera() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } } });
  } catch { toast('Camera not available. Upload photos instead.'); return; }
  const dlg = document.getElementById('bulk-camera');
  const video = document.getElementById('bulk-video');
  const shotsEl = document.getElementById('bulk-shots');
  const status = document.getElementById('bulk-status');
  const next = document.getElementById('bulk-next');
  let shots = [];
  let tools = 0;
  let taking = Promise.resolve(); // finishes when the last picture is ready

  const show = () => {
    shotsEl.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    shotsEl.innerHTML = shots.map((b) => `<img src="${URL.createObjectURL(b)}" alt="">`).join('');
    status.textContent = `Tool ${tools + 1}: ${shots.length} picture${shots.length === 1 ? '' : 's'}`;
    next.disabled = !shots.length;
  };
  const finishTool = async () => {
    await taking;
    if (!shots.length) return;
    capture.addJob(shots, currentExtra());
    shots = [];
    tools++;
    show();
  };
  const shoot = () => {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    taking = taking.then(() => new Promise((resolve) => canvas.toBlob((b) => { if (b) shots.push(b); show(); resolve(); }, 'image/jpeg', 0.9)));
  };

  const events = new AbortController();
  const on = (id, fn) => document.getElementById(id).addEventListener('click', fn, { signal: events.signal });
  on('bulk-shutter', shoot);
  on('bulk-next', finishTool);
  on('bulk-done', () => dlg.close());
  dlg.addEventListener('close', async () => {
    events.abort();
    stream.getTracks().forEach((t) => t.stop());
    await finishTool(); // Done, or the back button, also saves the current tool
  }, { once: true });

  video.srcObject = stream;
  show();
  dlg.showModal();
  await video.play().catch(() => {});
}

// ---------- pieces of the tool and bag pages ----------

// Changes save by themselves. One save at a time, so the last change wins;
// views wait for it before they load, so they never show the old value.
let saving = Promise.resolve();

// of: tools or bags
function save(of, code, json, { onSaved, onError } = {}) {
  saving = saving.then(() => api(`/api/${of}/${code}`, { method: 'PUT', json }))
    .then(({ tool, bag }) => {
      const el = document.getElementById(`activity-${code}`);
      if (el) drawActivity(el, (tool ?? bag).activity);
      onSaved?.(tool ?? bag);
    })
    .catch((err) => { toast(`Not saved: ${err.message}`); onError?.(); });
}

// The name as a heading; tapping it turns it into a text field. Enter or tapping
// elsewhere saves, Escape cancels, and an empty name keeps the old one.
function setupName(of, item, onSaved) {
  const h1 = document.getElementById('name');
  const show = () => {
    h1.innerHTML = `<button type="button" class="name-btn" title="Edit name">${esc(item.name)} <span class="muted" aria-hidden="true">✎</span></button>`;
    h1.firstChild.addEventListener('click', () => edit(item.name).focus());
    document.title = `${item.name} · Tool Inventory`;
  };
  const edit = (value) => {
    h1.innerHTML = `<input value="${esc(value)}" maxlength="200" autocomplete="off" enterkeyhint="done" aria-label="Name">`;
    const input = h1.firstChild;
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') input.value = item.name;
      if (e.key === 'Escape' || e.key === 'Enter') input.blur();
    });
    input.addEventListener('blur', () => {
      const name = input.value.trim();
      const old = item.name;
      if (name && name !== old) {
        item.name = name;
        save(of, item.id, { name }, { onSaved, onError: () => {
          if (item.name !== name) return; // changed again since
          item.name = old;
          if (h1.isConnected) edit(name); // keep what was typed, to try again
        } });
      }
      show();
    });
    return input;
  };
  show();
}

const photosHtml = (x) => `<div class="photos">${x.photos.map((p) => `<figure><a href="/photos/${esc(p.key)}" target="_blank" rel="noopener"><img src="/photos/${esc(p.key)}" alt="Photo of ${esc(x.name)}" loading="lazy"></a><button class="del" data-del-photo="${esc(p.key)}" aria-label="Delete photo">✕</button></figure>`).join('')}</div>
  <div class="row" style="margin-top:8px"><label class="btn" style="margin:0">${icon('camera', 20)}Add photos<input type="file" id="photo-input" accept="image/*" multiple hidden></label><span id="upload-status" class="muted"></span></div>`;

function setupPhotos(of, code, reload) {
  document.querySelector('.photos').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-photo]');
    if (!btn || !confirm('Delete this photo?')) return;
    try { await api(`/api/photos/${btn.dataset.delPhoto}`, { method: 'DELETE' }); await reload(); }
    catch (err) { toast(err.message); }
  });
  document.getElementById('photo-input').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    const status = document.getElementById('upload-status');
    let done = 0;
    for (const f of files) {
      status.textContent = `Uploading ${done + 1} of ${files.length}…`;
      try { await capture.uploadPhoto(code, await downscale(f), of); done++; }
      catch (err) { toast(err.message); }
    }
    status.textContent = '';
    if (done) await reload();
  });
}

const labelHtml = (of, x) => `<h2>Label</h2>
  <div class="panel label-row"><img src="/api/${of}/${esc(x.id)}/qr.svg" alt="QR code">
    <div><div class="code big">${esc(x.id)}</div><p class="muted">Scan it with any phone camera, or type the code into the search box.</p>
    <a class="btn" href="/labels?codes=${esc(x.id)}" data-link>${icon('printer', 20)}${x.labeled ? 'Print again' : 'Print label'}</a></div></div>`;

function setupDelete(of, x, question) {
  document.getElementById('delete').addEventListener('click', async () => {
    if (!confirm(question)) return;
    try {
      await api(`/api/${of}/${x.id}`, { method: 'DELETE' });
      toast(`Deleted ${x.name}`);
      navigate(of === 'bags' ? '/bags' : '/', true);
    } catch (err) { toast(err.message); }
  });
}

// Where a tool is: in a bag, which has a house and room, or in a house and room of its own.
// at: { bag: { id, name, house, room } or null, house, room }. onChange gets { bag, house, room }, or just the part that changed.
function setupPlace(el, at, onChange) {
  let { bag, house: inHouse, room } = at;
  const draw = () => {
    el.innerHTML = bag
      ? `<div class="panel where"><a class="match" href="/b/${esc(bag.id)}" data-link>${thumb(asBag(bag))}<span class="grow"><strong>${esc(bag.name)}</strong><span class="tags">${badges(bag)}</span></span>${icon('chevron-right', 24)}</a>
          <div class="row"><button type="button" class="btn" data-act="bag">Change bag</button><button type="button" class="btn" data-act="out">Take out</button></div></div>`
      : `<button type="button" class="btn btn-primary" data-act="bag">${icon('toolbox', 20)}Put in a bag</button>
        ${KINDS.map((k) => `<h3>${GROUPS[k].title}</h3><div data-kind="${k}"></div>`).join('')}`;
    if (bag) return;
    picker(el.querySelector('[data-kind=house]'), 'house', inHouse, (v) => { inHouse = v; onChange({ house: v }); });
    picker(el.querySelector('[data-kind=room]'), 'room', room, (v) => { room = v; onChange({ room: v }); });
  };
  const put = (to) => {
    if (bag) ({ house: inHouse, room } = bag); // taken out, it is still where the bag is
    bag = to;
    draw();
    onChange({ bag, house: inHouse, room });
  };
  el.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    try {
      if (act === 'out') put(null);
      if (act === 'bag') {
        const { bags } = await inventory();
        const code = await pickOne('Which bag?', bags.filter((b) => b.id !== bag?.id), `<button class="btn" value="new">${icon('plus', 20)}New bag</button><span class="spacer"></span>`);
        const to = code === 'new' ? await askNewBag() : bags.find((b) => b.id === code);
        if (to) put(to);
      }
    } catch (err) { toast(err.message); }
  };
  draw();
}

// A new bag from a dialog. Resolves to the bag, or null.
async function askNewBag() {
  const data = {};
  const name = await ask(`<form method="dialog" class="pick-one"><h2>New bag</h2>
    <label for="nb-name">Name</label><input id="nb-name" required maxlength="200" autocomplete="off" placeholder="Blue tool tote">
    ${KINDS.map((k) => `<h3>${GROUPS[k].title}</h3><div data-kind="${k}"></div>`).join('')}
    <div class="row" style="margin-top:16px"><button class="btn btn-primary" value="ok">Add bag</button><button class="btn" value="" formnovalidate>Cancel</button></div></form>`, {
    setup: (dlg) => { for (const k of KINDS) picker(dlg.querySelector(`[data-kind=${k}]`), k, '', (v) => { data[k] = v; }); },
    read: (dlg) => (dlg.returnValue ? dlg.querySelector('input').value.trim() : ''),
  });
  return name ? (await api('/api/bags', { method: 'POST', json: { name, ...data } })).bag : null;
}

// ---------- a tool ----------

const notFound = (e, what, code) => `<div class="panel center"><h2>${e.status === 404 ? `No ${what} with code <span class="code">${esc(code)}</span>` : esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all tools</a></div>`;

async function viewTool(code) {
  if (!document.getElementById(`tool-${code}`)) app.innerHTML = spinner;
  await saving;
  let tool;
  let bag = null;
  try {
    [{ tool }] = await Promise.all([api(`/api/tools/${code}`), loadLists()]);
    if (tool.bag_id) ({ bag } = await api(`/api/bags/${tool.bag_id}`));
  } catch (e) { app.innerHTML = notFound(e, 'tool', code); return; }
  app.innerHTML = `
    <div id="tool-${esc(tool.id)}"></div>
    ${noticeHtml(tool)}
    <div class="title-row"><button type="button" class="tool-icon" id="icon" aria-label="Change the icon"></button><h1 id="name"></h1></div>
    ${photosHtml(tool)}
    <h2>Where it is</h2><div id="place"></div>
    ${labelHtml('tools', tool)}
    <h2>Tags and notes</h2>
    <form id="about" class="panel">
      <label for="f-tags">Tags, separated by commas</label>
      <input id="f-tags" name="tags" value="${esc(tool.tags.join(', '))}" placeholder="cordless, plumbing" autocapitalize="none">
      <label for="f-notes">Notes</label>
      <textarea id="f-notes" name="notes" maxlength="2000" placeholder="Model number, size, who borrowed it">${esc(tool.notes)}</textarea>
      <div class="row" style="margin-top:12px"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
    <h2>Activity</h2><div id="activity-${esc(tool.id)}"></div>
    <div class="row" style="margin-top:24px"><button type="button" class="btn btn-danger" id="delete">${icon('delete', 20)}Delete tool</button></div>`;

  const iconBtn = document.getElementById('icon');
  const drawIcon = (t) => { iconBtn.innerHTML = toolSvg(Object.assign(tool, { name: t.name, icon: t.icon, tags: t.tags }), 40); };
  drawIcon(tool);
  iconBtn.addEventListener('click', async () => {
    const chosen = await pickIcon(tool);
    if (chosen !== null && chosen !== tool.icon) save('tools', code, { icon: chosen }, { onSaved: drawIcon });
  });
  setupNotice(tool);
  setupName('tools', tool, drawIcon);
  setupPhotos('tools', code, () => viewTool(code));
  setupPlace(document.getElementById('place'), { bag, house: tool.house, room: tool.room }, ({ bag: to, ...own }) =>
    save('tools', code, to === undefined ? own : to ? { bag_id: to.id } : { bag_id: '', ...own }));
  document.getElementById('about').addEventListener('submit', (e) => {
    e.preventDefault();
    save('tools', code, Object.fromEntries(new FormData(e.currentTarget)), { onSaved: (t) => {
      drawIcon(t);
      toast('Saved');
      const tags = document.getElementById('f-tags');
      if (tags && document.activeElement !== tags) tags.value = t.tags.join(', ');
    } });
  });
  drawActivity(document.getElementById(`activity-${tool.id}`), tool.activity);
  setupDelete('tools', tool, `Delete ${tool.name}, its photos and its log? This can't be undone.`);
}

// Resolves to an icon's key, '' for the one that fits the name, or null.
const pickIcon = (tool) => ask(`<form method="dialog" class="pick-icon"><h2>Pick an icon</h2>
  <div class="icons">${Object.entries(TOOL_ICONS).map(([k, i]) => `<button value="${k}" aria-pressed="${k === toolIcon(tool)}">${toolSvg({ icon: k }, 36)}<span>${esc(i.label)}</span></button>`).join('')}</div>
  <div class="row" style="margin-top:12px"><button class="btn" value="auto">Pick from the name</button><span class="spacer"></span><button class="btn" value="">Cancel</button></div></form>`,
{ read: (dlg) => (dlg.returnValue === 'auto' ? '' : dlg.returnValue || null) });

async function viewNewTool() {
  document.title = 'New tool · Tool Inventory';
  const at = { bag: null, house: '', room: '' };
  app.innerHTML = `<h1>New tool</h1><form id="new-form" class="panel">
    <label for="n-name">Name</label>
    <div class="title-row"><span class="tool-icon" id="n-icon"></span><input id="n-name" name="name" required maxlength="200" autocomplete="off" placeholder="Cordless drill"></div>
    <h2>Where it is</h2><div id="n-place"></div>
    <label for="n-tags">Tags, separated by commas</label><input id="n-tags" name="tags" autocapitalize="none" placeholder="Optional">
    <div class="row" style="margin-top:16px"><button class="btn btn-primary" type="submit">Add tool</button><a class="btn" href="/" data-link>Cancel</a></div></form>`;
  const input = document.getElementById('n-name');
  const drawIcon = () => { document.getElementById('n-icon').innerHTML = toolSvg({ name: input.value }, 32); };
  input.addEventListener('input', drawIcon);
  drawIcon();
  setupPlace(document.getElementById('n-place'), at, (change) => Object.assign(at, change));
  document.getElementById('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { tool } = await api('/api/tools', { method: 'POST', json: { ...Object.fromEntries(new FormData(e.currentTarget)), bag_id: at.bag?.id, house: at.house, room: at.room } });
      toast(`Added ${tool.name}`);
      navigate(`/t/${tool.id}`, true);
    } catch (err) { toast(err.message); }
  });
  input.focus();
}

// ---------- a bag ----------

async function viewBag(code) {
  if (!document.getElementById(`bag-${code}`)) app.innerHTML = spinner;
  await saving;
  let bag;
  try { [{ bag }] = await Promise.all([api(`/api/bags/${code}`), loadLists()]); }
  catch (e) { app.innerHTML = notFound(e, 'bag', code); return; }
  app.innerHTML = `
    <div id="bag-${esc(bag.id)}"></div>
    <h1 id="name"></h1>
    ${photosHtml(bag)}
    <h2>Tools in it <span class="muted">(${bag.tools.length})</span></h2>
    <ul class="list" id="inside">${bag.tools.map((t) => `<li><a class="match grow" href="/t/${esc(t.id)}" data-link>${thumb(t)}<span class="grow"><strong>${esc(t.name)}</strong><span class="sub">${t.cover ? esc(TOOL_ICONS[toolIcon(t)].label) : ''}</span></span></a>
      <button type="button" class="btn" data-out="${esc(t.id)}" aria-label="Take ${esc(t.name)} out">Take out</button></li>`).join('') || '<li class="muted">Empty.</li>'}</ul>
    <div class="row" style="margin-top:8px">
      <button type="button" class="btn btn-primary" id="add-tools">${icon('plus', 20)}Add tools</button>
      <button type="button" class="btn" id="scan-tools">${icon('qrcode-scan', 20)}Scan tools in</button>
      <a class="btn" href="/import?bag=${esc(bag.id)}" data-link>${icon('camera', 20)}Photograph new ones</a>
    </div>
    ${KINDS.map((k) => `<h2>${GROUPS[k].title}</h2><div id="pick-${k}"></div>`).join('')}
    ${labelHtml('bags', bag)}
    <h2>Activity</h2><div id="activity-${esc(bag.id)}"></div>
    <div class="row" style="margin-top:24px"><button type="button" class="btn btn-danger" id="delete">${icon('delete', 20)}Delete bag</button></div>`;

  const reload = () => viewBag(code);
  const pack = async (change) => {
    try { await api(`/api/bags/${code}/tools`, { method: 'POST', json: change }); }
    catch (err) { toast(err.message); return; }
    await reload();
  };
  setupName('bags', bag);
  setupPhotos('bags', code, reload);
  for (const kind of KINDS) picker(document.getElementById(`pick-${kind}`), kind, bag[kind], (v) => save('bags', code, { [kind]: v }));
  document.getElementById('inside').addEventListener('click', (e) => {
    const out = e.target.closest('[data-out]');
    if (out) { out.disabled = true; pack({ remove: [out.dataset.out] }); }
  });
  document.getElementById('add-tools').addEventListener('click', async () => {
    try {
      const { tools } = await inventory();
      const inside = (t) => t.bag_id === code;
      const codes = await pickItems([...tools.filter(inside), ...tools.filter((t) => !t.bag_id), ...tools.filter((t) => t.bag_id && !inside(t))], inside,
        { title: `What's in ${bag.name}?`, sub: (t) => (inside(t) ? 'In this bag' : whereIs(t)) });
      if (codes) await pack({ add: codes, remove: tools.filter((t) => inside(t) && !codes.includes(t.id)).map((t) => t.id) });
    } catch (err) { toast(err.message); }
  });
  document.getElementById('scan-tools').addEventListener('click', () => scanIn(bag).then((codes) => codes.length && pack({ add: codes })).catch((err) => toast(err.message)));
  drawActivity(document.getElementById(`activity-${bag.id}`), bag.activity);
  setupDelete('bags', bag, `Delete ${bag.name}?${bag.tools.length ? ` Its ${plural(bag.tools.length, 'tool')} will stay, without a bag.` : ''} This can't be undone.`);
}

// Collects saved tools with the live camera, by label or by sight. Resolves to their codes.
async function scanIn(bag) {
  const { tools } = await inventory();
  const picked = [];
  const has = (t) => t.bag_id === bag.id || picked.some((p) => p.id === t.id);
  await openCamera({
    chosen: () => picked,
    add: (t) => !has(t) && !!picked.push(t),
    byCode: (code) => tools.find((t) => t.id === code),
    find: async (photo) => {
      const { match, checked } = await capture.identify([photo], false);
      if (!checked) throw new Error("Couldn't check just now. Try again");
      return match;
    },
  }).catch(() => toast('Camera not available. Use Add tools instead.'));
  return picked.map((t) => t.id);
}

async function viewNewBag() {
  document.title = 'New bag · Tool Inventory';
  const picked = {};
  app.innerHTML = `<h1>New bag</h1><form id="new-form" class="panel">
    <label for="n-name">Name</label><input id="n-name" required maxlength="200" autocomplete="off" placeholder="Blue tool tote">
    ${KINDS.map((k) => `<h2>${GROUPS[k].title}</h2><div id="n-${k}"></div>`).join('')}
    <div class="row" style="margin-top:16px"><button class="btn btn-primary" type="submit">Add bag</button><a class="btn" href="/bags" data-link>Cancel</a></div></form>`;
  for (const k of KINDS) picker(document.getElementById(`n-${k}`), k, '', (v) => { picked[k] = v; });
  const input = document.getElementById('n-name');
  document.getElementById('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { bag } = await api('/api/bags', { method: 'POST', json: { name: input.value, ...picked } });
      toast(`Added ${bag.name}`);
      navigate(`/b/${bag.id}`, true);
    } catch (err) { toast(err.message); }
  });
  input.focus();
}

// ---------- router ----------

async function router() {
  const p = location.pathname;
  if (notice && p !== `/t/${notice.code}`) notice = null;
  document.body.classList.toggle('no-fab', ['/import', '/names', '/labels', '/new', '/bags/new'].includes(p));
  let m;
  if (p === '/') return viewHome('tools');
  if (p === '/bags') return viewHome('bags');
  if (p === '/new') return viewNewTool();
  if (p === '/bags/new') return viewNewBag();
  if (p === '/import') return viewImport();
  if (p === '/labels') return viewLabels(app);
  if (p === '/names') return viewNames();
  if ((m = p.match(/^\/t\/([A-Za-z0-9]+)\/?$/))) return viewTool(m[1].toUpperCase());
  if ((m = p.match(/^\/b\/([A-Za-z0-9]+)\/?$/))) return viewBag(m[1].toUpperCase());
  app.innerHTML = '<div class="panel center"><h2>Page not found</h2><a class="btn" href="/" data-link>Home</a></div>';
}

function navigate(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  router();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', router);

// ---------- drawer: what isn't needed every day ----------

function setupDrawer() {
  const drawer = document.getElementById('drawer');
  const link = ([href, name, text]) => `<a href="${href}" data-link>${icon(name, 24)}${text}</a>`;
  drawer.innerHTML = `<button type="button" class="icon-btn" popovertarget="drawer" popovertargetaction="hide" aria-label="Close menu">${icon('close', 24)}</button>
    ${[['/labels', 'label', 'Print labels'], ['/import', 'camera', 'Bulk add'], ['/new', 'plus', 'Add a tool by hand']].map(link).join('')}
    <hr>${link(['/names', 'home', 'Houses, rooms and tags'])}`;
  drawer.addEventListener('click', (e) => { if (e.target.closest('a')) drawer.hidePopover(); });
  window.addEventListener('popstate', () => drawer.hidePopover());
}

// ---------- offline state ----------

function updateOnline() {
  offlineBanner.hidden = navigator.onLine;
  document.body.classList.toggle('offline', !navigator.onLine);
}
window.addEventListener('online', () => { updateOnline(); router(); });
window.addEventListener('offline', updateOnline);
updateOnline();

// ---------- service worker ----------

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('SW registration failed', e));
}

setupDrawer();
setupCamera();
setupBulk();
setupPhotoQueue(openPhotoResult, () => refreshHome());
router();
