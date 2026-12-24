// Turning photos into inventory entries: match a saved tool, or create a tagged new one.
import { api, downscale } from './util.js';

const SMALL = 768; // long edge of the copies sent for matching; the saved photo is larger

// describe: also suggest a name and tags, for a new tool.
export async function identify(blobs, describe = true) {
  const form = new FormData();
  for (const b of blobs.slice(0, 3)) form.append('image', await downscale(b, SMALL), 'photo.jpg');
  return api(`/api/identify${describe ? '' : '?describe=0'}`, { method: 'POST', body: form });
}

// of: tools or bags
export async function uploadPhoto(code, blob, of = 'tools') {
  const { photo } = await api(`/api/${of}/${code}/photos`, {
    method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'image/jpeg' },
  });
  return photo.key;
}

// extra: { bag_id, house, room, tags: [] } applied on top of the suggestion.
export async function createTool(suggestion, extra = {}) {
  const { tool } = await api('/api/tools', {
    method: 'POST',
    json: {
      name: suggestion?.name || 'Unnamed tool',
      notes: suggestion?.notes || '',
      ...extra,
      tags: [...(extra.tags || []), ...(suggestion?.tags || [])],
    },
  });
  return tool;
}

// ---------- photo queue ----------
// One job per tool (bulk camera) or per photo (upload, or the camera button). Jobs run one at a time, so
// a photo can match a tool that an earlier photo just created. A job from the camera button is `single`:
// it goes ahead of bulk ones, and its photo is not added to a tool it matches until the person says so.

export const jobs = [];
let running = false;
let nextId = 1;
const listeners = [];
const onChange = () => listeners.forEach((fn) => fn());
export const onJobsChange = (fn) => { listeners.push(fn); };
const isPending = (j) => j.status === 'waiting' || j.status === 'working';
export const pendingJobs = () => jobs.filter((j) => !j.single && isPending(j)).length;
// Closing the page now would lose a photo.
export const hasUnsaved = () => jobs.some((j) => isPending(j) || (j.single && j.status === 'failed'));

export function addJob(files, extra, { single = false } = {}) {
  // Only the first photo is kept for the thumbnail, and the rest are released once saved.
  const job = { id: nextId++, files, extra, single, url: URL.createObjectURL(files[0]), status: 'waiting', keys: [] };
  jobs.push(job);
  onChange();
  run();
  return job;
}

export function retryJob(job) {
  job.status = 'waiting';
  onChange();
  run();
}

export function removeJob(job) {
  const i = jobs.indexOf(job);
  if (i < 0) return;
  jobs.splice(i, 1);
  URL.revokeObjectURL(job.url);
  onChange();
}

export function clearFinished() {
  for (let i = jobs.length - 1; i >= 0; i--) {
    if (!jobs[i].single && ['new', 'added'].includes(jobs[i].status)) URL.revokeObjectURL(jobs.splice(i, 1)[0].url);
  }
  onChange();
}

async function run() {
  if (running) return;
  running = true;
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  let job;
  const waiting = (j) => j.status === 'waiting';
  while ((job = jobs.find((j) => j.single && waiting(j)) ?? jobs.find(waiting))) {
    job.status = 'working';
    onChange();
    try {
      await process(job);
    } catch (e) {
      job.status = 'failed';
      job.error = e.message;
    }
    onChange();
  }
  lock?.release();
  running = false;
}

async function process(job) {
  job.blobs ??= await Promise.all(job.files.map((f) => downscale(f)));
  if (!job.tool) { // a retry continues with the tool it already has
    const found = await identify(job.blobs);
    job.checked = found.checked;
    job.similar = found.similar;
    job.suggestion = found.suggestion;
    job.isNew = !found.match;
    if (job.isNew) onChange();
    job.tool = found.match || await createTool(found.suggestion, job.extra);
  }
  if (job.isNew || !job.single) {
    while (job.keys.length < job.blobs.length) job.keys.push(await uploadPhoto(job.tool.id, job.blobs[job.keys.length]));
  }
  job.files = null;
  if (!job.single) job.blobs = null; // a single photo can still be added, or get a tool of its own
  job.status = job.isNew ? 'new' : 'added';
}

// The job's photos were added to the wrong tool: give them a tool of their own.
export async function splitJob(job) {
  const tool = await createTool(job.suggestion, job.extra);
  for (const key of job.keys) await api(`/api/photos/${key}`, { method: 'PUT', json: { tool_id: tool.id } });
  Object.assign(job, { tool, isNew: true, status: 'new' });
  onChange();
}

// The job made a new tool for one that was already there.
export async function mergeJob(job, into) {
  const old = job.tool.id;
  const { tool } = await api(`/api/tools/${old}/merge`, { method: 'POST', json: { into } });
  for (const j of jobs) if (j.tool?.id === old) Object.assign(j, { tool, isNew: false, status: 'added' });
  onChange();
}
