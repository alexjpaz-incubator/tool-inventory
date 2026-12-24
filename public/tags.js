// The tap-to-pick houses and rooms, and the colored badges that show them.
import { api, esc } from './util.js';
import { icon, iconFor } from './icons.js';

export const GROUPS = {
  house: { title: 'House', add: 'New house' },
  room: { title: 'Room', add: 'New room' },
};
export const KINDS = Object.keys(GROUPS);
export const COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'brown', 'gray'];

const sameName = (a) => (b) => a.toLowerCase() === b.toLowerCase();

// ---------- lists and colors, as saved ----------

export const lists = { house: [], room: [] };
const saved = new Map(); // "kind:name" -> color
const key = (kind, name) => `${kind}:${name.toLowerCase()}`;

function keep({ colors = [], ...names }) {
  Object.assign(lists, names);
  saved.clear();
  for (const c of colors) saved.set(key(c.kind, c.name), c.color);
}

let loading = null;
// Badges fall back to default colors if this fails.
export const loadLists = (fresh = false) => {
  if (!loading || fresh) loading = api('/api/choices').then(keep).catch(() => { loading = null; });
  return loading;
};
const addName = async (kind, name) => keep(await api('/api/choices', { method: 'POST', json: { kind, name } }));
const removeName = async (kind, name) => keep(await api(`/api/choices?kind=${kind}&name=${encodeURIComponent(name)}`, { method: 'DELETE' }));
const renameName = async (kind, name, to) => keep(await api('/api/choices', { method: 'PUT', json: { kind, name, to } }));
const setColor = async (kind, name, color) => keep(await api('/api/colors', { method: 'PUT', json: { kind, name, color } }));

// "pink flowers" starts out pink. Anything else gets a color that stays the same for that name.
const WORDS = {
  red: 'red|burgundy|maroon|crimson|cherry', orange: 'orange|peach|rust', amber: 'yellow|gold|mustard|cream|beige', green: 'green|olive|lime|sage',
  teal: 'teal|turquoise|aqua|mint', blue: 'blue|denim', indigo: 'navy|indigo', purple: 'purple|lavender|violet|plum|lilac',
  pink: 'pink|coral|magenta|fuchsia', brown: 'brown|tan|chocolate|khaki', gray: 'gr[ae]y|black|white|silver|charcoal',
};
const WORD_RE = Object.entries(WORDS).map(([color, words]) => [color, new RegExp(`\\b(${words})\\b`, 'i')]);

export function colorOf(kind, name) {
  const own = saved.get(key(kind, name));
  if (own) return own;
  if (kind === 'tag') {
    const hits = WORD_RE.map(([color, re]) => [name.search(re), color]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    if (hits.length) return hits[0][1];
  }
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

// ---------- badges ----------

export function label(kind, name) {
  const i = iconFor(kind, name);
  return `${i ? icon(i) : ''}<span>${esc(name)}</span>`;
}
export const badge = (kind, name, extra = '') => `<span class="tag c-${colorOf(kind, name)}">${label(kind, name)}${extra}</span>`;
// The house and room of a tool or a bag.
export const badges = (x) => KINDS.filter((k) => x[k]).map((k) => badge(k, x[k])).join('');

// ---------- dialogs ----------

// Resolves to the dialog's return value, then removes it. read(dlg) can pick something else.
export function ask(html, { setup = () => {}, read = (dlg) => dlg.returnValue } = {}) {
  const dlg = document.createElement('dialog');
  dlg.innerHTML = html;
  document.body.append(dlg);
  setup(dlg);
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => { const v = read(dlg); dlg.remove(); resolve(v); }));
}

const askText = (title) => ask(`<form method="dialog"><label for="ask" style="margin-top:0">${esc(title)}</label>
  <input id="ask" maxlength="60" required autocomplete="off">
  <div class="row" style="margin-top:12px"><button class="btn btn-primary" value="ok">Add</button><button class="btn" value="" formnovalidate>Cancel</button></div></form>`,
{ read: (dlg) => (dlg.returnValue === 'ok' ? dlg.querySelector('input').value.trim() : '') });

// Pick a color for one name, rename it, or take it off its list. Resolves to the name it now has ('' once removed), or null if nothing changed.
export async function editName(kind, name) {
  const now = colorOf(kind, name);
  const listed = kind !== 'tag' && lists[kind].some(sameName(name));
  const choice = await ask(`<form method="dialog" class="edit-name"><h2>${badge(kind, name)}</h2>
    ${listed ? `<label for="en-name">Name</label><div class="row"><input id="en-name" maxlength="60" required autocomplete="off" value="${esc(name)}"><button class="btn btn-primary" value="rename">Rename</button></div>` : ''}
    <div class="swatches" role="group" aria-label="Color">${COLORS.map((c) => `<button value="color:${c}" formnovalidate class="swatch c-${c}" aria-label="${c}" aria-pressed="${c === now}">${c === now ? icon('check', 22) : ''}</button>`).join('')}</div>
    ${listed ? '<p class="muted">If you remove it from the list, tools and bags that are there keep it.</p>' : ''}
    <div class="row"><button class="btn" value="" formnovalidate>Cancel</button>${listed ? '<span class="spacer"></span><button class="btn btn-danger" value="remove" formnovalidate>Remove from list</button>' : ''}</div></form>`,
  { read: (dlg) => (dlg.returnValue === 'rename' ? `rename:${dlg.querySelector('input').value.trim()}` : dlg.returnValue) });
  if (choice === 'remove') { await removeName(kind, name); return ''; }
  if (choice.startsWith('rename:') && choice.slice(7) && choice.slice(7) !== name) { await renameName(kind, name, choice.slice(7)); return choice.slice(7); }
  if (choice.startsWith('color:') && choice.slice(6) !== now) { await setColor(kind, name, choice.slice(6)); return name; }
  return null;
}

// ---------- tap-to-pick list ----------

// One name can be on, or none. onChange gets the new value ('' for none) after every tap.
export async function chipPicker(el, kind, value, onChange, onError) {
  let on = value || '';
  let editing = false;
  const draw = () => {
    const all = [...lists[kind], ...(on && !lists[kind].some(sameName(on)) ? [on] : [])];
    el.innerHTML = `<div class="chips">${all.map((n) => `<button type="button" class="chip c-${colorOf(kind, n)}" ${editing
      ? `data-name="${esc(n)}" aria-label="Edit ${esc(n)}">${label(kind, n)}${icon('pencil')}`
      : `data-pick="${esc(n)}" aria-pressed="${sameName(n)(on)}">${label(kind, n)}`}</button>`).join('')}
      ${editing ? '' : `<button type="button" class="chip plain" data-new>${icon('plus')}Add</button>`}
      ${all.length ? `<button type="button" class="chip plain" data-edit>${editing ? 'Done' : `${icon('pencil')}Edit`}</button>` : ''}</div>`;
  };
  const pick = (n) => {
    on = sameName(n)(on) ? '' : n;
    onChange(on);
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.pick) pick(b.dataset.pick);
      else if ('edit' in b.dataset) editing = !editing;
      else if (b.dataset.name) {
        const to = await editName(kind, b.dataset.name);
        if (to && sameName(b.dataset.name)(on)) on = to; // the server renamed it here too
      } else {
        const name = await askText(GROUPS[kind].add);
        if (!name) return;
        await addName(kind, name);
        const added = lists[kind].find(sameName(name)) || name;
        if (!sameName(added)(on)) pick(added);
      }
      draw();
    } catch (err) { onError(err); }
  });
  draw();
  await loadLists(true);
  draw();
}
