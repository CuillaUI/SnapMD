// recorder.js —— 隐藏录制页：desktop 采集 → canvas 裁剪选区 → MediaRecorder 录 webm → 回传字节
const video = document.getElementById('src'), canvas = document.getElementById('crop'), ctx = canvas.getContext('2d');
let mediaRecorder = null, chunks = [], rafId = 0, captureStream = null;
function pickMime() {
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  for (const m of candidates) if (MediaRecorder.isTypeSupported(m)) return m;
  return '';
}
async function startCapture(params) {
  const sf = params.scaleFactor;
  const physW = Math.round(params.displaySize.width * sf), physH = Math.round(params.displaySize.height * sf);
  const videoConstraints = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: params.sourceId, minWidth: physW, maxWidth: physW, minHeight: physH, maxHeight: physH } };
  let stream = null;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } }, video: videoConstraints }); }
  catch (e) { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints }); }
  captureStream = stream; video.srcObject = stream; await video.play();
  canvas.width = Math.round(params.rect.width * sf); canvas.height = Math.round(params.rect.height * sf);
  const sx = Math.round(params.rect.x * sf), sy = Math.round(params.rect.y * sf);
  function drawLoop() { ctx.drawImage(video, sx, sy, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height); rafId = requestAnimationFrame(drawLoop); }
  drawLoop();
  const outStream = canvas.captureStream(30);
  for (const t of stream.getAudioTracks()) outStream.addTrack(t);
  const mime = pickMime(); chunks = [];
  mediaRecorder = new MediaRecorder(outStream, mime ? { mimeType: mime, videoBitsPerSecond: 4000000 } : { videoBitsPerSecond: 4000000 });
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  mediaRecorder.onstop = async () => { cancelAnimationFrame(rafId); const blob = new Blob(chunks, { type: mime || 'video/webm' }); const buf = await blob.arrayBuffer(); window.api.recordData(buf); if (captureStream) captureStream.getTracks().forEach((t) => t.stop()); };
  mediaRecorder.start(1000);
}
window.api.onRecordStart((params) => { startCapture(params).catch((e) => window.api.recordError(e.message || String(e))); });
window.api.onRecordStop(() => { if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop(); });
window.api.recorderReady();
