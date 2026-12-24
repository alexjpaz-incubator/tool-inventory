// End-to-end API test against a local `wrangler dev` (local D1 + R2, no Cloudflare account needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8797;
const BASE = `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), 'tool-inv-'));
let dev;

before(async () => {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'tool-inventory', '--local', '--persist-to', state], { stdio: 'ignore' });
  dev = spawn('npx', ['wrangler', 'dev', 'test/worker.js', '--local', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state], {
    stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/inventory`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});

after(() => {
  try { process.kill(-dev.pid); } catch {}
  rmSync(state, { recursive: true, force: true });
});

const call = async (path, opts = {}) => {
  const res = await fetch(BASE + path, opts);
  const type = res.headers.get('content-type') || '';
  return { res, data: type.includes('json') ? await res.json() : await res.text() };
};
const send = (path, method, json) => call(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });

const image = (tag) => ({ method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: `jpeg|${tag}` });
const newTool = async (json) => (await send('/api/tools', 'POST', json)).data.tool;
const newBag = async (json) => (await send('/api/bags', 'POST', json)).data.bag;
const tool = async (id) => (await call(`/api/tools/${id}`)).data.tool;
const bag = async (id) => (await call(`/api/bags/${id}`)).data.bag;
const texts = (x) => x.activity.map((a) => a.text);

test('a tool is where its bag is, and stays there when taken out', async () => {
  const tote = await newBag({ name: 'Blue tote', house: 'House 1', room: 'Garage' });
  const drill = await newTool({ name: 'Drill', bag_id: tote.id.toLowerCase(), house: 'House 2', tags: 'Cordless, cordless' });
  assert.match(drill.id, /^[2-9A-HJKMNP-Z]{6}$/);
  assert.deepEqual([drill.bag_name, drill.house, drill.room, drill.tags], ['Blue tote', 'House 1', 'Garage', ['cordless']]);

  // The bag goes to the other house, and the tool with it.
  await send(`/api/bags/${tote.id}`, 'PUT', { house: 'House 2', room: '' });
  assert.deepEqual([(await tool(drill.id)).house, (await tool(drill.id)).room], ['House 2', '']);

  const out = (await send(`/api/tools/${drill.id}`, 'PUT', { bag_id: '' })).data.tool;
  assert.deepEqual([out.bag_id, out.house], [null, 'House 2']);
  await send(`/api/bags/${tote.id}`, 'PUT', { house: 'House 1' });
  assert.equal((await tool(drill.id)).house, 'House 2');
  assert.deepEqual(texts(await tool(drill.id)), ['Taken out of Blue tote', 'Put in Blue tote', 'Tool added']);
  assert.ok(texts(await bag(tote.id)).includes('Drill taken out'));

  // A change to one thing leaves the rest alone.
  const named = (await send(`/api/tools/${drill.id}`, 'PUT', { name: 'Big drill', icon: 'drill', notes: '20V' })).data.tool;
  assert.deepEqual([named.name, named.icon, named.notes, named.house, named.tags], ['Big drill', 'drill', '20V', 'House 2', ['cordless']]);

  assert.equal((await send(`/api/tools/${drill.id}`, 'PUT', { bag_id: 'ZZZZZZ' })).res.status, 404);
  assert.equal((await send(`/api/tools/${drill.id}`, 'PUT', { icon: '"><b>' })).res.status, 400);
  assert.equal((await send('/api/tools', 'POST', { name: ' ' })).res.status, 400);
  for (const p of [`tools/${drill.id}`, `bags/${tote.id}`]) assert.equal((await call(`/api/${p}`, { method: 'DELETE' })).res.status, 200);
});

test('packing a bag, and deleting it without its tools', async () => {
  const a = await newBag({ name: 'A', house: 'House 1', room: 'Garage' });
  const b = await newBag({ name: 'B', house: 'House 2' });
  const saw = await newTool({ name: 'Saw', bag_id: a.id });
  const tape = await newTool({ name: 'Tape', house: 'House 1' });
  const packed = (await send(`/api/bags/${b.id}/tools`, 'POST', { add: [saw.id, tape.id] })).data.bag;
  assert.deepEqual(packed.tools.map((t) => [t.name, t.house]), [['Saw', 'House 2'], ['Tape', 'House 2']]);
  assert.equal(texts(await tool(saw.id))[0], 'Moved from A to B');

  // Adding again changes nothing, and only the bag's own tools can be taken out of it.
  await send(`/api/bags/${b.id}/tools`, 'POST', { add: [saw.id], remove: [tape.id] });
  await send(`/api/bags/${a.id}/tools`, 'POST', { remove: [saw.id] });
  assert.equal(texts(await tool(saw.id))[0], 'Moved from A to B');
  assert.deepEqual([(await tool(saw.id)).bag_id, (await tool(tape.id)).bag_id, (await tool(tape.id)).house], [b.id, null, 'House 2']);

  await call(`/api/bags/${b.id}`, { method: 'DELETE' });
  const left = await tool(saw.id);
  assert.deepEqual([left.bag_id, left.house, left.activity[0].text], [null, 'House 2', 'Taken out of B, which was deleted']);
  for (const p of [`tools/${saw.id}`, `tools/${tape.id}`, `bags/${a.id}`]) await call(`/api/${p}`, { method: 'DELETE' });
  assert.deepEqual((await call('/api/inventory')).data, { tools: [], bags: [] });
});

test('photos, label codes and which stickers were printed', async () => {
  const t = await newTool({ name: 'Hammer' });
  const b = await newBag({ name: 'Box' });
  const key = (await call(`/api/tools/${t.id}/photos`, image('red'))).data.photo.key;
  await call(`/api/bags/${b.id}/photos`, image('blue'));
  assert.equal((await call(`/api/tools/${b.id}/photos`, image('red'))).res.status, 404);
  assert.equal((await call(`/api/tools/${t.id}/photos`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).res.status, 415);
  assert.equal((await fetch(`${BASE}/photos/${key}`)).headers.get('content-type'), 'image/jpeg');

  for (const path of [`tools/${t.id}`, `bags/${b.id}`]) {
    const qr = await call(`/api/${path}/qr.svg`);
    assert.equal(qr.res.headers.get('content-type'), 'image/svg+xml');
    assert.match(qr.data, /^<svg/);
  }
  // The page a label opens.
  assert.match((await call(`/t/${t.id}`)).data, /rel="manifest"/);

  await send('/api/labeled', 'PUT', { codes: [t.id, b.id], labeled: true });
  const all = (await call('/api/inventory')).data;
  assert.deepEqual([all.tools[0].labeled, all.tools[0].cover, all.bags[0].labeled], [true, key, true]);
  await send('/api/labeled', 'PUT', { codes: [t.id], labeled: false });
  assert.equal((await tool(t.id)).labeled, false);

  for (const p of [`tools/${t.id}`, `bags/${b.id}`]) await call(`/api/${p}`, { method: 'DELETE' });
  assert.equal((await fetch(`${BASE}/photos/${key}`)).status, 404);
  assert.equal((await call(`/api/tools/${t.id}`)).res.status, 404);
});

test('renaming a house takes everything in it along', async () => {
  const b = await newBag({ name: 'Box', house: 'House 1' });
  const t = await newTool({ name: 'Level', house: 'house 1' });
  assert.equal((await send('/api/choices', 'PUT', { kind: 'house', name: 'House 1', to: 'House 2' })).res.status, 409);
  const { house, colors } = (await send('/api/choices', 'PUT', { kind: 'house', name: 'House 1', to: 'Lake house' })).data;
  assert.deepEqual(house, ['House 2', 'Lake house']);
  assert.equal(colors.find((c) => c.name === 'Lake house').color, 'blue');
  assert.deepEqual([(await bag(b.id)).house, (await tool(t.id)).house], ['Lake house', 'Lake house']);

  const added = (await send('/api/choices', 'POST', { kind: 'house', name: ' Shop ' })).data;
  assert.ok(added.house.includes('Shop'));
  assert.ok(!['blue', 'green'].includes(added.colors.find((c) => c.name === 'Shop').color)); // not one in use
  assert.ok(!(await call('/api/choices?kind=house&name=shop', { method: 'DELETE' })).data.house.includes('Shop'));
  assert.equal((await send('/api/choices', 'POST', { kind: 'nope', name: 'x' })).res.status, 400);
  assert.equal((await send('/api/colors', 'PUT', { kind: 'tag', name: 'plumbing', color: 'beige' })).res.status, 400);
  for (const p of [`tools/${t.id}`, `bags/${b.id}`]) await call(`/api/${p}`, { method: 'DELETE' });
});

test('finding a tool by photo, and combining one that was added twice', async () => {
  const identify = async (...tags) => {
    const body = new FormData();
    for (const t of tags) body.append('image', new Blob([`jpeg|${t}`], { type: 'image/jpeg' }), 'photo.jpg');
    return call('/api/identify', { method: 'POST', body });
  };
  assert.deepEqual((await identify('red')).data, {
    checked: true, match: null, similar: [], suggestion: { name: 'red drill', notes: 'A red drill.', tags: ['drill', 'red tool'] },
  });
  const b = await newBag({ name: 'Tote' });
  const red = await newTool({ name: 'Red drill', bag_id: b.id });
  await call(`/api/tools/${red.id}/photos`, image('red'));
  await call(`/api/bags/${b.id}/photos`, image('red2')); // a bag is never the answer

  const { match } = (await identify('other', 'red2')).data;
  assert.deepEqual([match.id, match.bag_name], [red.id, 'Tote']);
  const rose = (await identify('rose')).data; // a look-alike
  assert.deepEqual([rose.match, rose.similar.map((t) => t.id)], [null, [red.id]]);

  const scan = async (tag, skip = '') => (await call(`/api/scan?skip=${skip}`, image(tag))).data;
  assert.equal((await scan('red2')).match.id, red.id);
  assert.deepEqual(await scan('rose'), { match: null, rejected: red.id });
  assert.deepEqual(await scan('rose', red.id), { match: null, rejected: null });

  // Workers AI down: photos still save.
  const twin = await newTool({ name: 'Twin', tags: ['cordless'], notes: 'Two batteries' });
  const { photo } = (await call(`/api/tools/${twin.id}/photos`, image('down'))).data;
  assert.deepEqual((await identify('down')).data, { checked: false, match: null, similar: [], suggestion: null });

  assert.equal((await send(`/api/tools/${twin.id}/merge`, 'POST', { into: twin.id })).res.status, 400);
  const merged = (await send(`/api/tools/${twin.id}/merge`, 'POST', { into: red.id })).data.tool;
  assert.deepEqual([merged.name, merged.bag_name, merged.notes, merged.tags, merged.photos.length], ['Red drill', 'Tote', 'Two batteries', ['cordless'], 2]);
  assert.equal((await call(`/api/tools/${twin.id}`)).res.status, 404);
  assert.equal((await fetch(`${BASE}/photos/${photo.key}`)).status, 200);

  const other = await newTool({ name: 'Other' });
  await send(`/api/photos/${photo.key}`, 'PUT', { tool_id: other.id });
  assert.equal((await tool(other.id)).photos[0].key, photo.key);
});
