// The photo queue, with a stand-in for the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
globalThis.createImageBitmap = async () => { throw new Error('no images here'); }; // photos are sent as they are

let match = null;
let uploadFails = false;
let calls = [];
globalThis.fetch = async (path) => {
  calls.push(path);
  if (path.endsWith('/photos') && uploadFails) return Response.json({ error: 'Upload failed' }, { status: 500 });
  if (path.startsWith('/api/identify')) return Response.json({ match, similar: [], checked: true, suggestion: { name: 'Red drill' } });
  if (path === '/api/tools') return Response.json({ tool: { id: 'NEW111', name: 'Red drill' } });
  return Response.json({ photo: { key: 'k' } });
};

const capture = await import('../public/capture.js');
const photo = () => new Blob(['x'], { type: 'image/jpeg' });
const settled = async (job) => { while (['waiting', 'working'].includes(job.status)) await new Promise((r) => setTimeout(r, 1)); };
const add = async (single) => { calls = []; const job = capture.addJob([photo()], {}, { single }); await settled(job); return job; };

test('a photo with no match makes a new tool; a retry does not make another', async () => {
  uploadFails = true;
  const job = await add(true);
  assert.equal(job.status, 'failed');
  assert.ok(capture.hasUnsaved());
  uploadFails = false;
  calls = [];
  capture.retryJob(job);
  await settled(job);
  assert.equal(job.status, 'new');
  assert.deepEqual(calls, ['/api/tools/NEW111/photos']);
  assert.ok(!capture.hasUnsaved());
});

test('a match gets the photo from bulk add, but not from the camera button', async () => {
  match = { id: 'OLD111', name: 'Blue drill' };
  const single = await add(true);
  assert.equal(single.status, 'added');
  assert.deepEqual(calls, ['/api/identify']);
  assert.equal(single.blobs.length, 1); // kept for "Add photo"
  await add(false);
  assert.deepEqual(calls, ['/api/identify', '/api/tools/OLD111/photos']);
});

test('camera photos go ahead of waiting bulk ones, and clearing the bulk list keeps them', async () => {
  const order = [];
  capture.onJobsChange(() => { for (const j of capture.jobs) if (j.status === 'added' && !order.includes(j)) order.push(j); });
  capture.clearFinished();
  order.length = 0;
  const bulk = [1, 2].map(() => capture.addJob([photo()], {}));
  const single = capture.addJob([photo()], {}, { single: true });
  await settled(bulk[1]);
  assert.ok(order.indexOf(single) < order.indexOf(bulk[1]));
  capture.clearFinished();
  assert.ok(capture.jobs.includes(single));
  assert.ok(!capture.jobs.includes(bulk[0]));
});
