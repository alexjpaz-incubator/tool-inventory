// The activity log: a line for every change to a tool or a bag, saved in the same batch as the change itself.

export const entry = (ownerId, kind, text) => ({ owner_id: ownerId, kind, text });

// One statement for any number of entries, because D1 limits how many a request may run.
export const log = (env, entries) =>
  env.DB.prepare(`INSERT INTO activity (owner_id, kind, text)
    SELECT json_extract(value, '$.owner_id'), json_extract(value, '$.kind'), json_extract(value, '$.text') FROM json_each(?) ORDER BY key`)
    .bind(JSON.stringify(entries));

export const readLog = (env, code) =>
  env.DB.prepare('SELECT id, kind, text, created_at FROM activity WHERE owner_id = ? ORDER BY created_at DESC, id DESC').bind(code);

const TITLES = { house: 'House', room: 'Room' };

// What changed on a tool or a bag itself. Which bag a tool is in is logged by moved().
export function changes(before, after) {
  const entries = [];
  const add = (kind, text) => entries.push(entry(before.id, kind, text));
  if (after.name !== before.name) add('name', `Renamed from "${before.name}" to "${after.name}"`);
  for (const [key, title] of Object.entries(TITLES)) {
    if (after[key] === before[key]) continue;
    add('place', !before[key] ? `${title}: ${after[key]}` : after[key] ? `${title}: ${before[key]} to ${after[key]}` : `${title} removed: ${before[key]}`);
  }
  if (before.notes !== undefined && after.notes !== before.notes) add('notes', after.notes ? `Notes: ${after.notes}` : 'Notes removed');
  if (before.tags) {
    const added = after.tags.filter((t) => !before.tags.includes(t));
    const removed = before.tags.filter((t) => !after.tags.includes(t));
    const parts = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`].filter(Boolean);
    if (parts.length) add('tags', `Tags: ${parts.join(', ')}`);
  }
  return entries;
}

// from, to: the bag the tool was and is in, with id and name, or null.
export function moved(tool, from, to) {
  if (from?.id === to?.id) return [];
  return [
    entry(tool.id, 'place', from && to ? `Moved from ${from.name} to ${to.name}` : to ? `Put in ${to.name}` : `Taken out of ${from.name}`),
    ...(from ? [entry(from.id, 'tool', `${tool.name} taken out`)] : []),
    ...(to ? [entry(to.id, 'tool', `${tool.name} put in`)] : []),
  ];
}
