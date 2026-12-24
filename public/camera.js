// The live camera: a target to aim at, automatic matching while it is held steady, and tap to shoot.
import { api, esc } from './util.js';
import { toolSvg } from './tool-icons.js';

const AUTO_MS = 45_000; // automatic checks stop after this
const MAX_CONFIRMS = 6; // side-by-side checks per session; these are what cost
const NEW_SCENE_GAP = 1000; // ms between checks when the view has changed
const SAME_SCENE_GAP = 3000; // and when it hasn't (the camera may have refocused)
const STEADY = 6; // mean brightness change (0 to 255) below which the view counts as unchanged

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function qrDetector() {
  if (!('BarcodeDetector' in window)) return null;
  const formats = await BarcodeDetector.getSupportedFormats().catch(() => []);
  return formats.includes('qr_code') ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
}

// The square of the video around the target, as wide as what is visible on screen.
function grab(video, maxEdge) {
  const box = video.getBoundingClientRect();
  const scale = Math.max(box.width / video.videoWidth, box.height / video.videoHeight); // object-fit: cover
  const side = Math.min(box.width / scale, box.height / scale);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.round(Math.min(maxEdge, side));
  canvas.getContext('2d', { willReadFrequently: maxEdge < 100 })
    .drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const toBlob = (canvas, quality) => new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));

function sample(video) {
  const { data } = grab(video, 32).getContext('2d').getImageData(0, 0, 32, 32);
  return Uint8Array.from({ length: 1024 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
}

function difference(a, b) {
  if (!a || !b) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Resolves to one of:
//   { photo }        the person tapped
//   { photo, match } a saved tool was recognised
//   { path }         a label was read, e.g. /t/P2EZYY for a tool or /b/... for a bag
//   null             closed
// Throws if there is no camera or it is blocked.
//
// With collect, the camera stays open and gathers saved tools until Done; it never adds one. collect has:
//   chosen()      the tools so far
//   add(tool)     false if it was already chosen
//   byCode(code)  the saved tool with that code
//   find(photo)   a thorough check, after a tap
export async function openCamera(collect = null) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } },
  });
  const dlg = document.getElementById('camera');
  const video = document.getElementById('camera-video');
  const status = document.getElementById('camera-status');
  const events = new AbortController();
  const picked = document.getElementById('camera-picked');
  const target = document.querySelector('#camera-tap .target');
  const queue = document.getElementById('photo-queue');
  let open = true;
  let result = null;

  // Automatic checks: these limits start over after a tap, and after each tool that is collected.
  let started, confirms, failures, repeats;
  const rejected = new Map(); // tool code -> how often the side-by-side check said no
  const startOver = () => { started = Date.now(); confirms = failures = repeats = 0; rejected.clear(); };
  startOver();
  let checking = false;

  const finish = (r) => {
    if (!open) return;
    result = r;
    dlg.close();
  };
  const closed = new Promise((resolve) => dlg.addEventListener('close', () => {
    open = false;
    events.abort();
    stream.getTracks().forEach((t) => t.stop());
    document.body.append(queue);
    resolve();
  }, { once: true }));
  const { signal } = events;
  document.getElementById('camera-tap').addEventListener('click', async () => {
    if (!video.videoWidth) return;
    if (collect) return tapToFind();
    finish({ photo: await toBlob(grab(video, 1600), 0.88) });
  }, { signal });
  document.getElementById('camera-close').addEventListener('click', () => finish(null), { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(null); }, { signal });

  document.getElementById('camera-done').addEventListener('click', () => finish(null), { signal });
  document.getElementById('camera-tap').setAttribute('aria-label', collect ? 'Check this tool' : 'Take the picture');

  picked.hidden = !collect;
  if (collect) showPicked();
  status.textContent = 'Point at a tool or a label and hold steady, or tap';
  video.srcObject = stream;
  if (!collect) dlg.append(queue); // earlier photos stay in view, and can be tapped, over the camera
  dlg.showModal();
  await video.play().catch(() => {});
  watch().catch((e) => console.warn('Automatic matching stopped', e));
  await closed;
  video.srcObject = null;
  return result;

  function showPicked() {
    const tools = collect.chosen();
    picked.querySelector('.shots').innerHTML = tools.map((t) => (t.cover ? `<img src="/photos/${esc(t.cover)}" alt="${esc(t.name)}">` : `<span class="shot-icon">${toolSvg(t, 32)}</span>`)).reverse().join('');
    document.getElementById('camera-done').textContent = tools.length ? `Done (${tools.length})` : 'Done';
  }

  function collectTool(tool) {
    if (!collect.add(tool)) {
      status.textContent = `Already picked: ${tool.name}`;
      repeats++;
      confirms++;
      return;
    }
    startOver();
    repeats = 1;
    showPicked();
    status.textContent = `Added ${tool.name}. Next tool`;
    navigator.vibrate?.(60);
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 700);
  }

  async function tapToFind() {
    if (checking) return;
    checking = true;
    status.textContent = 'Checking…';
    try {
      const tool = await collect.find(await toBlob(grab(video, 1600), 0.88));
      if (!open) return;
      startOver();
      if (tool) collectTool(tool);
      else status.textContent = 'No saved tool matches. Try another side of it';
    } catch (err) { status.textContent = err.message; }
    finally { checking = false; }
  }

  async function watch() {
    const detector = await qrDetector();
    let lastCode = null;
    let last = null;
    let checked = { view: null, at: 0 };

    async function check(view) {
      checking = true;
      checked = { view, at: Date.now() };
      try {
        const photo = grab(video, 1600);
        const small = document.createElement('canvas');
        small.width = small.height = 512;
        small.getContext('2d').drawImage(photo, 0, 0, 512, 512);
        const skip = [...rejected].filter(([, n]) => n >= 2).map(([code]) => code).join(',');
        const res = await api(`/api/scan?skip=${skip}`, {
          method: 'POST', body: await toBlob(small, 0.85), headers: { 'Content-Type': 'image/jpeg' },
        });
        if (!open) return;
        if (res.match && collect) collectTool(res.match);
        else if (res.match) finish({ photo: await toBlob(photo, 0.88), match: res.match });
        if (res.rejected) {
          confirms++;
          rejected.set(res.rejected, (rejected.get(res.rejected) || 0) + 1);
        }
      } catch { failures++; }
      checking = false;
    }

    while (open) {
      await sleep(300);
      if (!open || !video.videoWidth) continue;
      if (detector) {
        const codes = await detector.detect(video).catch(() => []);
        const hit = codes.map((c) => c.rawValue.match(/\/([tb])\/([A-Za-z0-9]+)/)).find(Boolean);
        const code = hit?.[2].toUpperCase();
        if (code && !collect) return finish({ path: `/${hit[1]}/${code}` });
        if (code && code !== lastCode) {
          lastCode = code;
          const tool = collect.byCode(code);
          if (tool) collectTool(tool);
          else status.textContent = `No saved tool has the code ${code}`;
        }
      }
      if (Date.now() - started > AUTO_MS || confirms >= MAX_CONFIRMS || failures >= 2) {
        if (!checking) status.textContent = collect ? 'Paused. Tap to check a tool' : 'No match found. Tap to add it';
        if (!detector && !collect) return;
        continue; // labels are read on the phone, so keep looking for those
      }
      const view = sample(video);
      const steady = difference(view, last) < STEADY;
      last = view;
      // After a tool that was already picked, wait for a clearly different view.
      const change = difference(view, checked.view);
      if (repeats && change < STEADY * 3) continue;
      const gap = change < STEADY ? SAME_SCENE_GAP : NEW_SCENE_GAP;
      if (steady && !checking && Date.now() - checked.at >= gap) check(view);
    }
  }
}
