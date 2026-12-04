// Camera try-on: snap a photo with the webcam and see yourself in the current outfit.
// Self-contained: talks only to POST /api/tryon and never touches the session history.

const $ = (id) => document.getElementById(id);

const btn = $('tryOnBtn');
const dlg = $('tryOnDialog');
const video = $('tryOnVideo');
const shot = $('tryOnShot');
const result = $('tryOnResult');
const status = $('tryOnStatus');
const snapBtn = $('tryOnSnap');
const retakeBtn = $('tryOnRetake');
const goBtn = $('tryOnGo');
const saveLink = $('tryOnSave');
const closeBtn = $('tryOnClose');

let stream = null;
let blob = null;
let busy = false;
let timer = null;

// Show the button only when a session exists (mirrors the Download button).
const download = $('downloadBtn');
const sync = () => { btn.hidden = !download || download.hidden; };
if (download) new MutationObserver(sync).observe(download, { attributes: true, attributeFilter: ['hidden'] });
sync();

function setMode(mode) {
  dlg.dataset.mode = mode; // live | shot | working | done
  video.hidden = mode !== 'live';
  shot.hidden = mode === 'live';
  result.hidden = mode !== 'done';
  snapBtn.hidden = mode !== 'live';
  retakeBtn.hidden = mode === 'live' || mode === 'working';
  goBtn.hidden = mode !== 'shot';
  saveLink.hidden = mode !== 'done';
}

function say(text, kind = '') {
  status.textContent = text;
  status.dataset.kind = kind;
}

async function startCamera() {
  stopCamera();
  setMode('live');
  say('Stand back so your upper body is in frame, then snap.');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 1280 }, facingMode: 'user' }, audio: false });
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    say(err && err.name === 'NotAllowedError'
      ? 'Camera access was blocked. Allow the camera for this page and try again.'
      : 'No camera available. Check that one is connected and not in use.', 'error');
  }
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}

async function snap() {
  if (!video.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0); // un-mirror into a natural selfie
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0);
  blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  if (shot.src) URL.revokeObjectURL(shot.src);
  shot.src = URL.createObjectURL(blob);
  stopCamera();
  setMode('shot');
  say('Looking good. Try the outfit on?');
}

async function tryOn() {
  if (!blob || busy) return;
  busy = true;
  setMode('working');
  const t0 = Date.now();
  const tick = () => say(`Dressing you in the outfit… ${Math.round((Date.now() - t0) / 1000)} s`);
  tick();
  timer = setInterval(tick, 1000);
  try {
    const form = new FormData();
    form.append('photo', blob, 'tryon.jpg');
    const res = await fetch('/api/tryon', { method: 'POST', body: form, headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.imageUrl) {
      throw new Error((data && data.error && data.error.message) || 'The try-on didn’t work. Please try again.');
    }
    await new Promise((ok, fail) => { result.onload = ok; result.onerror = () => fail(new Error('Couldn’t load the result.')); result.src = data.imageUrl; });
    saveLink.href = data.imageUrl;
    setMode('done');
    say('Here’s you in the look.');
  } catch (err) {
    setMode('shot');
    say(err.message || 'Something went wrong. Please try again.', 'error');
  } finally {
    clearInterval(timer);
    busy = false;
  }
}

function open() {
  blob = null;
  result.removeAttribute('src');
  dlg.showModal();
  startCamera();
}

function close() {
  if (busy) return;
  stopCamera();
  dlg.close();
}

btn.addEventListener('click', open);
snapBtn.addEventListener('click', snap);
retakeBtn.addEventListener('click', startCamera);
goBtn.addEventListener('click', tryOn);
closeBtn.addEventListener('click', close);
dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
