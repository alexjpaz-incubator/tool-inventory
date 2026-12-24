// Sheets of stickers with a QR code for each tool and bag, laid out for ready-made label paper.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { toolSvg } from './tool-icons.js';

// US Letter label paper, in inches. left, top: where the first sticker starts. dx, dy: from one sticker to the next.
// Avery's numbers; other brands sell the same layouts "compatible with" them.
export const SHEETS = {
  5160: { title: 'Medium', size: '1 × 2⅝ in', like: 'Avery 5160 or 8160', cols: 3, rows: 10, w: 2.625, h: 1, left: 0.1875, top: 0.5, dx: 2.75, dy: 1 },
  5167: { title: 'Small', size: '½ × 1¾ in', like: 'Avery 5167 or 8167', cols: 4, rows: 20, w: 1.75, h: 0.5, left: 0.3, top: 0.5, dx: 2.05, dy: 0.5 },
  5163: { title: 'Large', size: '2 × 4 in', like: 'Avery 5163 or 8163', cols: 2, rows: 5, w: 4, h: 2, left: 0.17, top: 0.5, dx: 4.16, dy: 2 },
};
export const perSheet = (s) => s.cols * s.rows;

// Which sticker goes where: a list of sheets, each a list of { item, left, top }. start: the first unused sticker, from 1.
export function layOut(items, sheet, start) {
  const pages = [];
  items.forEach((item, i) => {
    const n = start - 1 + i;
    const at = n % perSheet(sheet);
    (pages[Math.floor(n / perSheet(sheet))] ??= []).push({
      item, left: sheet.left + (at % sheet.cols) * sheet.dx, top: sheet.top + Math.floor(at / sheet.cols) * sheet.dy,
    });
  });
  return pages;
}

// Remembered on this device: the paper, and where its next unused sticker is.
const saved = (() => { try { return JSON.parse(localStorage.labels ?? '{}'); } catch { return {}; } })();
const options = { sheet: SHEETS[saved.sheet] ? saved.sheet : '5160', start: Number(saved.start) || 1, bag: saved.bag !== false, copies: 1 };
const remember = () => { localStorage.labels = JSON.stringify({ sheet: options.sheet, start: options.start, bag: options.bag }); };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function sticker({ item, left, top }) {
  const s = SHEETS[options.sheet];
  const kind = item.isBag ? 'bags' : 'tools';
  return `<div class="sticker s${options.sheet}" style="left:${left.toFixed(4)}in;top:${top.toFixed(4)}in;width:${s.w}in;height:${s.h}in">
    <img src="/api/${kind}/${esc(item.id)}/qr.svg" alt="QR code for ${esc(item.name)}">
    <div class="st-icon">${item.isBag ? icon('toolbox') : toolSvg(item)}</div>
    <div class="st-text"><div class="st-name">${esc(item.name)}</div><div class="st-code">${esc(item.id)}</div>
    ${options.bag && item.bag_name ? `<div class="st-bag">${icon('toolbox')}<span>${esc(item.bag_name)}</span></div>` : ''}</div></div>`;
}

// ?codes=A,B picks those. Otherwise everything that has no sticker yet.
export async function viewLabels(app) {
  document.title = 'Labels · Tool Inventory';
  app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  let all;
  try {
    const { tools, bags } = await api('/api/inventory');
    all = [...bags.map((b) => ({ ...b, isBag: true })), ...tools];
  } catch (e) { app.innerHTML = `<p class="center">${esc(e.message)}</p>`; return; }
  const asked = new URLSearchParams(location.search).get('codes')?.toUpperCase().split(',');
  let picked = new Set(all.filter((x) => (asked ? asked.includes(x.id) : !x.labeled)).map((x) => x.id));

  app.innerHTML = `
    <div class="no-print">
      <h1>Labels</h1>
      <div id="printed"></div>
      <h2>Sticker paper</h2>
      <div class="chips" id="paper">${Object.entries(SHEETS).sort(([, a], [, b]) => a.h - b.h).map(([key, s]) =>
        `<button type="button" class="chip paper" data-sheet="${key}"><strong>${s.title}</strong><span>${s.size}, ${perSheet(s)} a sheet</span></button>`).join('')}</div>
      <p class="muted" id="paper-like"></p>
      <div class="label-options">
        <div><label for="l-start">Start at sticker</label><input id="l-start" type="number" inputmode="numeric" min="1"></div>
        <div><label for="l-copies">Copies of each</label><input id="l-copies" type="number" inputmode="numeric" min="1" max="20" value="${options.copies}"></div>
      </div>
      <p class="muted">Stickers count from the top left, along each row. Skip the ones you already used.</p>
      <label class="check"><input type="checkbox" id="l-bag" ${options.bag ? 'checked' : ''}><span>Show which bag each tool goes in</span></label>
      <h2 id="count"></h2>
      <div class="row"><button type="button" class="btn" id="choose">${icon('pencil')}Choose</button>
        <button type="button" class="btn" id="unlabeled">Without a sticker</button><button type="button" class="btn" id="everything">All</button></div>
    </div>
    <div id="sheets"></div>
    <p class="muted center no-print" id="scale-note">Print at 100% or "Actual size", with no margins. Try plain paper first and hold it against the stickers.</p>
    <div class="apply no-print"><button type="button" class="btn btn-primary" id="print">${icon('printer', 20)}Print</button></div>`;
  const $ = (id) => document.getElementById(id);

  let shown; // the start of the sheets on screen, which are what gets printed
  const chosen = () => all.filter((x) => picked.has(x.id));
  function draw() {
    const sheet = SHEETS[options.sheet];
    options.start = Math.min(Math.max(1, Math.trunc(options.start) || 1), perSheet(sheet));
    for (const b of $('paper').children) b.setAttribute('aria-pressed', b.dataset.sheet === options.sheet);
    $('paper-like').textContent = `US Letter sheets such as ${sheet.like}.`;
    $('l-start').max = perSheet(sheet);
    if (document.activeElement !== $('l-start')) $('l-start').value = options.start;
    shown = options.start;
    const items = chosen();
    const count = [[items.filter((x) => !x.isBag).length, 'tool'], [items.filter((x) => x.isBag).length, 'bag']].filter(([n]) => n).map(([n, w]) => plural(n, w));
    const pages = layOut(items.flatMap((x) => Array(options.copies).fill(x)), sheet, options.start);
    $('count').textContent = items.length ? `${count.join(' and ')}, ${plural(pages.length, 'sheet')}` : 'Nothing picked';
    $('sheets').innerHTML = pages.map((p) => `<div class="sheet">${p.map(sticker).join('')}</div>`).join('')
      || `<div class="panel center"><p class="muted">${all.length ? 'Everything has a sticker. Tap Choose or All to print some again.' : 'Add a tool first, then its label shows up here.'}</p></div>`;
    $('scale-note').hidden = $('print').disabled = !items.length;
    fit();
  }
  // The sheet on screen is a small copy of the real one. Printing ignores the zoom.
  const fit = () => $('sheets')?.style.setProperty('--fit', Math.min(1, $('sheets').clientWidth / (8.5 * 96)));
  const resized = new ResizeObserver(() => { if (app.contains($('sheets'))) fit(); else resized.disconnect(); });
  resized.observe($('sheets'));

  $('paper').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sheet]');
    if (!b || b.dataset.sheet === options.sheet) return;
    Object.assign(options, { sheet: b.dataset.sheet, start: 1 }); // other paper, so a new sheet
    remember();
    draw();
  });
  $('l-start').addEventListener('input', (e) => { options.start = Number(e.target.value); draw(); remember(); });
  $('l-start').addEventListener('blur', draw);
  $('l-copies').addEventListener('input', (e) => { options.copies = Math.min(20, Math.max(1, Math.trunc(e.target.value) || 1)); draw(); });
  $('l-bag').addEventListener('change', (e) => { options.bag = e.target.checked; remember(); draw(); });
  $('unlabeled').addEventListener('click', () => { picked = new Set(all.filter((x) => !x.labeled).map((x) => x.id)); draw(); });
  $('everything').addEventListener('click', () => { picked = new Set(all.map((x) => x.id)); draw(); });
  $('choose').addEventListener('click', async () => {
    const codes = await pickItems(all, (x) => picked.has(x.id), { title: 'Which labels?', sub: (x) => (x.labeled ? 'Has a sticker' : 'No sticker yet') });
    if (codes) { picked = new Set(codes); draw(); }
  });

  $('print').addEventListener('click', async () => {
    $('print').disabled = true;
    try {
      await Promise.all([...$('sheets').querySelectorAll('img')].map((i) => i.decode()));
    } catch { toast("The QR codes didn't load. Try again when you're online."); return; }
    finally { $('print').disabled = false; }
    print();
    // The browser doesn't say whether it printed, so assume it did and offer to take that back.
    const items = chosen();
    const start = shown;
    const fresh = items.filter((x) => !x.labeled);
    const mark = async (labeled) => {
      if (fresh.length) await api('/api/labeled', { method: 'PUT', json: { codes: fresh.map((x) => x.id), labeled } });
      for (const x of fresh) x.labeled = labeled;
    };
    try {
      await mark(true);
      options.start = (start - 1 + items.length * options.copies) % perSheet(SHEETS[options.sheet]) + 1;
      remember();
      // The sheets stay as they are: the phone may still be drawing them for the printer.
      $('l-start').value = options.start;
      $('printed').innerHTML = `<div class="notice"><p>Marked as printed. Next time starts at sticker ${options.start}.</p><button type="button" class="btn">It didn't print</button></div>`;
      $('printed').querySelector('button').addEventListener('click', async () => {
        try { await mark(false); } catch (err) { toast(err.message); return; }
        options.start = start;
        remember();
        $('printed').innerHTML = '';
        draw();
      });
    } catch (err) { toast(err.message); }
  });
  draw();
}

// A list to tick tools (and bags) on. Resolves to the ticked codes, or null.
export function pickItems(items, isOn, { title, sub }) {
  const dlg = document.createElement('dialog');
  dlg.innerHTML = `<form method="dialog" class="pick-bags"><h2>${esc(title)}</h2>
    ${items.length > 6 ? '<input type="search" placeholder="Show only, e.g. drill" autocomplete="off" aria-label="Show only" style="margin-bottom:12px">' : ''}
    <ul class="list">${items.map((x) => `<li data-text="${esc([x.name, x.id, x.bag_name, x.house, x.room, ...(x.tags ?? [])].join(' ').toLowerCase())}"><label class="match">
      <input type="checkbox" value="${esc(x.id)}" ${isOn(x) ? 'checked' : ''}>${thumb(x)}
      <span class="grow"><strong>${esc(x.name)}</strong><span class="sub">${esc(sub(x))}</span></span></label></li>`).join('') || '<li class="muted">Nothing here yet.</li>'}</ul>
    <div class="row"><button class="btn btn-primary" value="ok">Done</button><button class="btn" value="">Cancel</button></div></form>`;
  const filter = dlg.querySelector('[type=search]');
  filter?.addEventListener('input', () => {
    const term = filter.value.trim().toLowerCase();
    for (const li of dlg.querySelectorAll('[data-text]')) li.hidden = !li.dataset.text.includes(term);
  });
  filter?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // would close the list
  document.body.append(dlg);
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => {
    dlg.remove();
    resolve(dlg.returnValue ? [...dlg.querySelectorAll('input:checked')].map((i) => i.value) : null);
  }));
}

export const thumb = (x) => (x.cover
  ? `<img src="/photos/${esc(x.cover)}" alt="" loading="lazy">`
  : `<span class="placeholder">${x.isBag ? icon('toolbox', 32) : toolSvg(x, 32)}</span>`);
