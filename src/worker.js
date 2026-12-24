import qrcode from 'qrcode-generator';
import { changes, entry, log, moved, readLog } from './activity.js';
import { describeTool, embedImage, encodeEmbedding, isSameTool, rankTools } from './vision.js';

// Codes avoid look-alike characters (no 0/O, 1/I/L) so they are easy to read off a label.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_IDENTIFY_PHOTOS = 3;
const SCAN_MIN_SCORE = 0.75;

// The tap-to-pick lists, in choices. A tool or bag has at most one of each.
const PLACES = ['house', 'room'];
// Badge colors, defined in public/styles.css. New names take the least used one in their list.
const COLORS = ['blue', 'orange', 'green', 'purple', 'red', 'teal', 'amber', 'pink', 'indigo', 'brown', 'gray'];

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// Sign-in is handled by Cloudflare Access before a request gets here; see the README.
export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Internal error' }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  let m;
  if (path === '/api/inventory' && method === 'GET') return inventory(env);
  if (path === '/api/tools' && method === 'POST') return createTool(request, env);
  if (path === '/api/bags' && method === 'POST') return createBag(request, env);
  if ((m = path.match(/^\/api\/tools\/([A-Z0-9]+)$/i))) {
    const code = m[1].toUpperCase();
    if (method === 'GET') return getTool(env, code);
    if (method === 'PUT') return updateTool(request, env, code);
    if (method === 'DELETE') return deleteTool(env, code);
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)$/i))) {
    const code = m[1].toUpperCase();
    if (method === 'GET') return getBag(env, code);
    if (method === 'PUT') return updateBag(request, env, code);
    if (method === 'DELETE') return deleteBag(env, code);
  }
  if ((m = path.match(/^\/api\/tools\/([A-Z0-9]+)\/merge$/i)) && method === 'POST') return mergeTool(request, env, m[1].toUpperCase());
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/tools$/i)) && method === 'POST') return packBag(request, env, m[1].toUpperCase());
  if ((m = path.match(/^\/api\/(tools|bags)\/([A-Z0-9]+)\/photos$/i)) && method === 'POST') {
    return addPhoto(request, env, m[1].toLowerCase(), m[2].toUpperCase());
  }
  if ((m = path.match(/^\/api\/(tools|bags)\/([A-Z0-9]+)\/qr\.svg$/i)) && method === 'GET') {
    return qrSvg(url, m[1].toLowerCase(), m[2].toUpperCase());
  }
  if ((m = path.match(/^\/api\/photos\/([\w.-]+)$/))) {
    if (method === 'PUT') return movePhoto(request, env, m[1]);
    if (method === 'DELETE') return deletePhoto(env, m[1]);
  }
  if (path === '/api/labeled' && method === 'PUT') return setLabeled(request, env);
  if (path === '/api/choices') {
    if (method === 'GET') return listChoices(env);
    if (method === 'POST') return addChoice(request, env);
    if (method === 'PUT') return renameChoice(request, env);
    if (method === 'DELETE') return deleteChoice(url, env);
  }
  if (path === '/api/colors' && method === 'PUT') return setColor(request, env);
  if (path === '/api/identify' && method === 'POST') return identify(request, env, ctx, url);
  if (path === '/api/scan' && method === 'POST') return scan(request, env, url);
  if ((m = path.match(/^\/photos\/([\w.-]+)$/)) && method === 'GET') return servePhoto(env, m[1]);

  throw new HttpError(404, 'Not found');
}

// ---------- reading ----------

// A tool as the app shows it. In a bag, the house and room are the bag's.
const TOOL = `t.id, t.name, t.icon, t.notes, t.bag_id, t.labeled, t.created_at, t.updated_at, b.name AS bag_name,
  CASE WHEN b.id IS NULL THEN t.house ELSE b.house END AS house, CASE WHEN b.id IS NULL THEN t.room ELSE b.room END AS room,
  (SELECT p.key FROM photos p WHERE p.owner_id = t.id ORDER BY p.created_at, p.key LIMIT 1) AS cover,
  (SELECT json_group_array(x.tag) FROM (SELECT tag FROM tool_tags WHERE tool_id = t.id ORDER BY tag) x) AS tags`;
const FROM_TOOLS = 'FROM tools t LEFT JOIN bags b ON b.id = t.bag_id';
const BAG = `b.*, (SELECT p.key FROM photos p WHERE p.owner_id = b.id ORDER BY p.created_at, p.key LIMIT 1) AS cover`;
const toolOf = (row) => ({ ...row, labeled: !!row.labeled, tags: JSON.parse(row.tags) });
const bagOf = (row) => ({ ...row, labeled: !!row.labeled });

// Everything the lists and the search need, in one go.
async function inventory(env) {
  const [tools, bags] = await env.DB.batch([
    env.DB.prepare(`SELECT ${TOOL} ${FROM_TOOLS} ORDER BY t.name COLLATE NOCASE, t.id`),
    env.DB.prepare(`SELECT ${BAG} FROM bags b ORDER BY b.name COLLATE NOCASE, b.id`),
  ]);
  return json({ tools: tools.results.map(toolOf), bags: bags.results.map(bagOf) });
}

async function requireTool(env, code) {
  const row = await env.DB.prepare(`SELECT ${TOOL} ${FROM_TOOLS} WHERE t.id = ?`).bind(code).first();
  if (!row) throw new HttpError(404, 'No tool with that code');
  return toolOf(row);
}

async function requireBag(env, code) {
  const row = await env.DB.prepare(`SELECT ${BAG} FROM bags b WHERE b.id = ?`).bind(code).first();
  if (!row) throw new HttpError(404, 'No bag with that code');
  return bagOf(row);
}

const readPhotos = (env, code) => env.DB.prepare('SELECT key, created_at FROM photos WHERE owner_id = ? ORDER BY created_at, key').bind(code);

async function getTool(env, code) {
  const tool = await requireTool(env, code);
  const [photos, activity] = await env.DB.batch([readPhotos(env, code), readLog(env, code)]);
  return json({ tool: { ...tool, photos: photos.results, activity: activity.results } });
}

async function getBag(env, code) {
  const bag = await requireBag(env, code);
  const [photos, activity, tools] = await env.DB.batch([
    readPhotos(env, code), readLog(env, code),
    env.DB.prepare(`SELECT ${TOOL} ${FROM_TOOLS} WHERE t.bag_id = ? ORDER BY t.name COLLATE NOCASE, t.id`).bind(code),
  ]);
  return json({ bag: { ...bag, photos: photos.results, activity: activity.results, tools: tools.results.map(toolOf) } });
}

// ---------- tools ----------

// { bag_id, house, room } as asked for, on top of where the tool was. In a bag, a tool has no place of its own;
// taken out of one, it stays in the bag's house and room until someone says otherwise.
async function placeOf(env, data, tool) {
  const bagId = data.bag_id === undefined ? tool.bag_id : text(data.bag_id).toUpperCase();
  const bag = bagId ? await requireBag(env, bagId) : null;
  if (bag) return { bag, house: bag.house, room: bag.room, own: ['', ''] };
  const [house, room] = PLACES.map((p) => (data[p] === undefined ? tool[p] : placeName(data[p])));
  return { bag, house, room, own: [house, room] };
}

async function createTool(request, env) {
  const data = await body(request);
  const name = requiredText(data.name, 'name');
  const { bag, own } = await placeOf(env, data, { bag_id: null, house: '', room: '' });
  const code = await newCode(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO tools (id, name, icon, notes, bag_id, house, room) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(code, name, iconKey(data.icon), text(data.notes), bag?.id ?? null, ...own),
    addTags(env, code, tagList(data.tags)),
    log(env, [entry(code, 'added', 'Tool added'), ...moved({ id: code, name }, null, bag)]),
  ]);
  return getTool(env, code).then((r) => withStatus(r, 201));
}

async function updateTool(request, env, code) {
  const data = await body(request);
  const tool = await requireTool(env, code);
  const { bag, house, room, own } = await placeOf(env, data, tool);
  const from = tool.bag_id ? { id: tool.bag_id, name: tool.bag_name } : null;
  const next = {
    name: data.name === undefined ? tool.name : requiredText(data.name, 'name'),
    icon: data.icon === undefined ? tool.icon : iconKey(data.icon),
    notes: data.notes === undefined ? tool.notes : text(data.notes),
    tags: data.tags === undefined ? tool.tags : tagList(data.tags),
    // Moving between bags says it all; the log doesn't repeat the house and room.
    ...(bag ? { house: tool.house, room: tool.room } : { house, room }),
  };
  await env.DB.batch([
    env.DB.prepare(`UPDATE tools SET name = ?, icon = ?, notes = ?, bag_id = ?, house = ?, room = ?, updated_at = ${NOW} WHERE id = ?`)
      .bind(next.name, next.icon, next.notes, bag?.id ?? null, ...own, code),
    env.DB.prepare('DELETE FROM tool_tags WHERE tool_id = ?').bind(code),
    addTags(env, code, next.tags),
    log(env, [...changes(tool, next), ...moved({ id: code, name: next.name }, from, bag)]),
  ]);
  return getTool(env, code);
}

// One statement for all tags, because D1 limits how many a request may run.
const addTags = (env, code, tags) =>
  env.DB.prepare('INSERT OR IGNORE INTO tool_tags (tool_id, tag) SELECT ?, value FROM json_each(?)').bind(code, JSON.stringify(tags));

// The same tool was added twice: its photos, tags and notes go to the other one, which keeps its name and place.
async function mergeTool(request, env, code) {
  const into = text((await body(request)).into).toUpperCase();
  if (into === code) throw new HttpError(400, "Can't merge a tool into itself");
  const [from, to] = await Promise.all([requireTool(env, code), requireTool(env, into)]);
  const notes = [...new Set([to.notes, from.notes])].filter(Boolean).join('\n').slice(0, 2000);
  await env.DB.batch([
    env.DB.prepare(`UPDATE tools SET notes = ?, updated_at = ${NOW} WHERE id = ?`).bind(notes, into),
    env.DB.prepare('UPDATE photos SET owner_id = ? WHERE owner_id = ?').bind(into, code),
    env.DB.prepare('INSERT OR IGNORE INTO tool_tags (tool_id, tag) SELECT ?, tag FROM tool_tags WHERE tool_id = ?').bind(into, code),
    ...forget(env, 'tools', code),
    log(env, [entry(into, 'added', `Combined with "${from.name}" (${code})`)]),
  ]);
  return getTool(env, into);
}

async function deleteTool(env, code) {
  const tool = await requireTool(env, code);
  await deletePhotoFiles(env, code);
  await env.DB.batch([
    ...forget(env, 'tools', code),
    ...(tool.bag_id ? [log(env, [entry(tool.bag_id, 'tool', `${tool.name} deleted`)])] : []),
  ]);
  return json({ ok: true });
}

// ---------- bags ----------

async function createBag(request, env) {
  const data = await body(request);
  const name = requiredText(data.name, 'name');
  const code = await newCode(env);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO bags (id, name, house, room) VALUES (?, ?, ?, ?)').bind(code, name, placeName(data.house), placeName(data.room)),
    log(env, [entry(code, 'added', 'Bag added')]),
  ]);
  return getBag(env, code).then((r) => withStatus(r, 201));
}

async function updateBag(request, env, code) {
  const data = await body(request);
  const bag = await requireBag(env, code);
  const next = {
    name: data.name === undefined ? bag.name : requiredText(data.name, 'name'),
    house: data.house === undefined ? bag.house : placeName(data.house),
    room: data.room === undefined ? bag.room : placeName(data.room),
  };
  await env.DB.batch([
    env.DB.prepare(`UPDATE bags SET name = ?, house = ?, room = ?, updated_at = ${NOW} WHERE id = ?`).bind(next.name, next.house, next.room, code),
    log(env, changes(bag, next)),
  ]);
  return getBag(env, code);
}

// { add, remove }: codes of tools to put in the bag, from wherever they are, and to take out of it.
async function packBag(request, env, code) {
  const data = await body(request);
  const [add, remove] = [data.add, data.remove].map((codes) => JSON.stringify((Array.isArray(codes) ? codes : []).map((c) => text(c).toUpperCase())));
  const bag = await requireBag(env, code);
  const find = (where) => env.DB.prepare(`SELECT ${TOOL} ${FROM_TOOLS} WHERE t.id IN (SELECT value FROM json_each(?)) AND ${where}`);
  const [incoming, outgoing] = await env.DB.batch([find('t.bag_id IS NOT ?').bind(add, code), find('t.bag_id = ?').bind(remove, code)]);
  await env.DB.batch([
    env.DB.prepare(`UPDATE tools SET bag_id = NULL, house = ?, room = ?, updated_at = ${NOW} WHERE bag_id = ? AND id IN (SELECT value FROM json_each(?))`)
      .bind(bag.house, bag.room, code, remove),
    env.DB.prepare(`UPDATE tools SET bag_id = ?1, house = '', room = '', updated_at = ${NOW} WHERE bag_id IS NOT ?1 AND id IN (SELECT value FROM json_each(?2))`)
      .bind(code, add),
    log(env, [
      ...outgoing.results.flatMap((t) => moved(t, bag, null)),
      ...incoming.results.flatMap((t) => moved(t, t.bag_id ? { id: t.bag_id, name: t.bag_name } : null, bag)),
    ]),
  ]);
  return getBag(env, code);
}

// The tools in it stay, in the house and room where the bag was.
async function deleteBag(env, code) {
  const bag = await requireBag(env, code);
  const { results: tools } = await env.DB.prepare('SELECT id, name FROM tools WHERE bag_id = ?').bind(code).all();
  await deletePhotoFiles(env, code);
  await env.DB.batch([
    env.DB.prepare('UPDATE tools SET bag_id = NULL, house = ?, room = ? WHERE bag_id = ?').bind(bag.house, bag.room, code),
    log(env, tools.map((t) => entry(t.id, 'place', `Taken out of ${bag.name}, which was deleted`))),
    ...forget(env, 'bags', code),
  ]);
  return json({ ok: true });
}

// ---------- tools and bags ----------

const forget = (env, table, code) => [
  env.DB.prepare('DELETE FROM photos WHERE owner_id = ?').bind(code),
  env.DB.prepare('DELETE FROM activity WHERE owner_id = ?').bind(code),
  env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(code),
];

async function deletePhotoFiles(env, code) {
  const { results } = await readPhotos(env, code).all();
  if (results.length) await env.PHOTOS.delete(results.map((r) => r.key));
}

// { codes, labeled }: whether these tools and bags have a printed sticker.
async function setLabeled(request, env) {
  const { codes, labeled } = await body(request);
  if (!Array.isArray(codes)) throw new HttpError(400, 'codes is required');
  const ids = JSON.stringify(codes.map((c) => text(c).toUpperCase()));
  await env.DB.batch(['tools', 'bags'].map((table) =>
    env.DB.prepare(`UPDATE ${table} SET labeled = ? WHERE id IN (SELECT value FROM json_each(?))`).bind(labeled ? 1 : 0, ids)));
  return json({ ok: true });
}

// ---------- choices: the houses and rooms to pick from ----------

async function listChoices(env) {
  const [names, colors] = await env.DB.batch([
    env.DB.prepare('SELECT kind, name FROM choices ORDER BY name'),
    env.DB.prepare('SELECT kind, name, color FROM colors ORDER BY kind, name'),
  ]);
  const of = (kind) => names.results.filter((c) => c.kind === kind).map((c) => c.name);
  return json({ ...Object.fromEntries(PLACES.map((p) => [p, of(p)])), colors: colors.results });
}

const placeName = (name) => text(name).replace(/\s+/g, ' ').slice(0, 60);

function choice(kind, name) {
  if (!PLACES.includes(kind)) throw new HttpError(400, 'Unknown list');
  return [kind, placeName(requiredText(name, 'name'))];
}

async function addChoice(request, env) {
  const data = await body(request);
  const [kind, name] = choice(data.kind, data.name);
  const { results } = await env.DB.prepare(`SELECT x.color, COUNT(*) AS n FROM colors x
      JOIN choices c ON c.kind = x.kind AND c.name = x.name WHERE x.kind = ? GROUP BY x.color`).bind(kind).all();
  const used = (color) => results.find((r) => r.color === color)?.n ?? 0;
  const color = COLORS.reduce((best, c) => (used(c) < used(best) ? c : best));
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO choices (kind, name) VALUES (?, ?)').bind(kind, name),
    env.DB.prepare('INSERT OR IGNORE INTO colors (kind, name, color) VALUES (?, ?, ?)').bind(kind, name, color),
  ]);
  return listChoices(env);
}

// { kind, name, to }. Every tool and bag there gets the new name.
async function renameChoice(request, env) {
  const data = await body(request);
  const [kind, from] = choice(data.kind, data.name);
  const [, to] = choice(kind, data.to);
  if (from.toLowerCase() !== to.toLowerCase()
    && await env.DB.prepare('SELECT 1 FROM choices WHERE kind = ? AND name = ?').bind(kind, to).first()) {
    throw new HttpError(409, `"${to}" is already on the list`);
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE choices SET name = ? WHERE kind = ? AND name = ?').bind(to, kind, from),
    env.DB.prepare('UPDATE OR REPLACE colors SET name = ? WHERE kind = ? AND name = ?').bind(to, kind, from),
    ...['tools', 'bags'].map((table) => env.DB.prepare(`UPDATE ${table} SET ${kind} = ? WHERE ${kind} = ? COLLATE NOCASE`).bind(to, from)),
  ]);
  return listChoices(env);
}

// Tools and bags that already use the name keep it, and so does its color.
async function deleteChoice(url, env) {
  await env.DB.prepare('DELETE FROM choices WHERE kind = ? AND name = ?')
    .bind(...choice(url.searchParams.get('kind'), url.searchParams.get('name'))).run();
  return listChoices(env);
}

async function setColor(request, env) {
  const { kind, name, color } = await body(request);
  if (kind !== 'tag' && !PLACES.includes(kind)) throw new HttpError(400, 'Unknown list');
  if (!COLORS.includes(color)) throw new HttpError(400, 'Unknown color');
  await env.DB.prepare('INSERT INTO colors (kind, name, color) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET color = excluded.color')
    .bind(kind, placeName(requiredText(name, 'name')), color).run();
  return listChoices(env);
}

// ---------- photos ----------

// source: a Request, or a File from a multipart form
async function readImage(source) {
  const type = (source instanceof Request ? source.headers.get('Content-Type') || '' : source.type).split(';')[0].trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
    throw new HttpError(415, 'Upload a JPEG, PNG or WebP image');
  }
  const data = await source.arrayBuffer();
  if (!data.byteLength) throw new HttpError(400, 'Empty upload');
  if (data.byteLength > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo is larger than 10 MB');
  return { type, data };
}

// The fingerprint is a bonus: a photo is still saved when Workers AI is down or over its daily limit.
async function tryEmbed(env, data, type) {
  try {
    return encodeEmbedding(await embedImage(env, data, type));
  } catch (err) {
    console.error('Embedding failed', err);
    return null;
  }
}

// Only photos of tools are matched, so a bag's photo gets no fingerprint.
async function addPhoto(request, env, table, code) {
  await (table === 'tools' ? requireTool : requireBag)(env, code);
  const { type, data } = await readImage(request);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  const key = `${code}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const [embedding] = await Promise.all([
    table === 'tools' ? tryEmbed(env, data, type) : null,
    env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } }),
  ]);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO photos (key, owner_id, embedding) VALUES (?, ?, ?)').bind(key, code, embedding),
    log(env, [entry(code, 'photo', 'Photo added')]),
    env.DB.prepare(`UPDATE ${table} SET updated_at = ${NOW} WHERE id = ?`).bind(code),
  ]);
  return json({ photo: { key } }, 201);
}

// Moves a tool's photo to another tool.
async function movePhoto(request, env, key) {
  const photo = await env.DB.prepare('SELECT p.owner_id FROM photos p JOIN tools t ON t.id = p.owner_id WHERE p.key = ?').bind(key).first();
  if (!photo) throw new HttpError(404, 'No such photo');
  const into = text((await body(request)).tool_id).toUpperCase();
  const [from, to] = await Promise.all([requireTool(env, photo.owner_id), requireTool(env, into)]);
  await env.DB.batch([
    env.DB.prepare('UPDATE photos SET owner_id = ? WHERE key = ?').bind(into, key),
    log(env, from.id === to.id ? [] : [
      entry(from.id, 'photo', `Photo moved to ${to.name}`),
      entry(to.id, 'photo', `Photo moved here from ${from.name}`),
    ]),
  ]);
  return json({ photo: { key, tool_id: into } });
}

async function deletePhoto(env, key) {
  const photo = await env.DB.prepare('SELECT owner_id FROM photos WHERE key = ?').bind(key).first();
  if (!photo) throw new HttpError(404, 'No such photo');
  await env.PHOTOS.delete(key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM photos WHERE key = ?').bind(key),
    log(env, [entry(photo.owner_id, 'photo', 'Photo deleted')]),
  ]);
  return json({ ok: true });
}

// Takes up to 3 photos of one tool ("image" fields of a multipart form). Returns the saved tool they show,
// if any, other tools that look similar, and a name, notes and tags. The photos are not stored.
// ?describe=0 leaves out the last part, for when a new tool won't be made.
async function identify(request, env, ctx, url) {
  const form = await request.formData().catch(() => { throw new HttpError(400, 'Expected a multipart form'); });
  const files = form.getAll('image').filter((f) => typeof f !== 'string').slice(0, MAX_IDENTIFY_PHOTOS);
  if (!files.length) throw new HttpError(400, 'image is required');
  const images = await Promise.all(files.map(readImage));

  const [found, described] = await Promise.allSettled([findTool(env, images), url.searchParams.get('describe') === '0' ? null : describe(env, images)]);
  for (const r of [found, described]) if (r.status === 'rejected') console.error('Identify failed', r.reason);
  if (found.status === 'fulfilled') ctx.waitUntil(fillMissingEmbeddings(env));
  return json({
    checked: found.status === 'fulfilled',
    match: null,
    similar: [],
    ...(found.status === 'fulfilled' ? found.value : {}),
    suggestion: described.status === 'fulfilled' ? described.value : null,
  });
}

async function describe(env, images) {
  const suggestion = await describeTool(env, images);
  return { ...suggestion, tags: tagList(suggestion.tags) };
}

const fingerprints = (env) => env.DB.prepare(`SELECT p.key, p.owner_id AS tool_id, p.embedding FROM photos p
  JOIN tools t ON t.id = p.owner_id WHERE p.embedding IS NOT NULL`).all();

async function matchesPhoto(env, image, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) return false;
  return isSameTool(env, image, { data: await obj.arrayBuffer(), type: obj.httpMetadata?.contentType || 'image/jpeg' });
}

// One frame from the live camera. Cheap by design: a fingerprint every time, and a side-by-side check
// only for the closest tool, if it is close. ?skip lists tools already ruled out for this view.
async function scan(request, env, url) {
  const image = await readImage(request);
  const skip = new Set((url.searchParams.get('skip') || '').split(','));
  const [target, { results }] = await Promise.all([embedImage(env, image.data, image.type), fingerprints(env)]);
  const [best] = rankTools([target], results.filter((r) => !skip.has(r.tool_id)), 1);
  if (!best || best.score < SCAN_MIN_SCORE) return json({ match: null, rejected: null });
  if (!(await matchesPhoto(env, image, best.key))) return json({ match: null, rejected: best.tool_id });
  return json({ match: await requireTool(env, best.tool_id), rejected: null });
}

async function findTool(env, images) {
  const targets = await Promise.all(images.map((i) => embedImage(env, i.data, i.type)));
  const ranked = rankTools(targets, (await fingerprints(env)).results);
  const [same, tools] = await Promise.all([
    Promise.all(ranked.map(({ key, target }) => matchesPhoto(env, images[target], key))),
    Promise.all(ranked.map((r) => requireTool(env, r.tool_id))),
  ]);
  const match = tools.find((_, i) => same[i]) ?? null;
  return { match, similar: tools.filter((t) => t !== match) };
}

// Photos saved while Workers AI was unavailable.
async function fillMissingEmbeddings(env) {
  const { results } = await env.DB.prepare(`SELECT p.key FROM photos p JOIN tools t ON t.id = p.owner_id
    WHERE p.embedding IS NULL ORDER BY p.created_at DESC LIMIT 5`).all();
  for (const { key } of results) {
    const obj = await env.PHOTOS.get(key);
    if (!obj) continue;
    const embedding = await tryEmbed(env, await obj.arrayBuffer(), obj.httpMetadata?.contentType || 'image/jpeg');
    if (embedding) await env.DB.prepare('UPDATE photos SET embedding = ? WHERE key = ?').bind(embedding, key).run();
  }
}

async function servePhoto(env, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new HttpError(404, 'No such photo');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // Photo keys are unique and never overwritten, so they can be cached forever.
  headers.set('Cache-Control', 'private, max-age=31536000, immutable');
  return new Response(obj.body, { headers });
}

// ---------- QR ----------

// Opens /t/<code> for a tool, /b/<code> for a bag. The label has its own white margin.
function qrSvg(url, table, code) {
  const qr = qrcode(0, 'M');
  qr.addData(`${url.origin}/${table === 'tools' ? 't' : 'b'}/${code}`);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' },
  });
}

// ---------- helpers ----------

// A code no tool or bag has.
async function newCode(env) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
    const code = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    if (!(await env.DB.prepare('SELECT id FROM tools WHERE id = ?1 UNION ALL SELECT id FROM bags WHERE id = ?1').bind(code).first())) return code;
  }
  throw new HttpError(500, 'Could not allocate a code');
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Expected a JSON body');
  }
}

function text(v) {
  return v == null ? '' : String(v).trim().slice(0, 2000);
}

function iconKey(v) {
  const key = text(v);
  if (!/^[a-z0-9-]{0,40}$/.test(key)) throw new HttpError(400, 'Unknown icon');
  return key;
}

// Accepts an array or a comma-separated string.
function tagList(v) {
  const raw = Array.isArray(v) ? v : text(v).split(',');
  const tags = raw.map((t) => text(t).toLowerCase().replace(/[,\s]+/g, ' ').trim().slice(0, 40)).filter(Boolean);
  return [...new Set(tags)].slice(0, 20).sort();
}

function requiredText(v, field) {
  const t = text(v);
  if (!t) throw new HttpError(400, `${field} is required`);
  return t.slice(0, 200);
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

function withStatus(response, status) {
  return new Response(response.body, { status, headers: response.headers });
}
