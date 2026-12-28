// ocr.js —— OCR：图片走 Windows 原生 OCR（ocr.ps1），视频走 ffmpeg 抽帧逐帧识别去重
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

function cleanOcrText(t) {
  return String(t || '')
    .replace(/(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]) (?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, '')
    .replace(/(?<=\d) (?=\d)/g, '');
}
function ocrImage(imageAbsPath) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, 'ocr.ps1');
    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, imageAbsPath], { windowsHide: true });
    let out = '', err = '';
    ps.stdout.on('data', (d) => { out += d.toString('utf-8'); });
    ps.stderr.on('data', (d) => { err += d.toString('utf-8'); });
    ps.on('error', (e) => resolve({ ok: false, error: '无法启动 PowerShell：' + e.message }));
    ps.on('close', () => {
      try {
        const lines = out.trim().split('\n');
        const parsed = JSON.parse(lines[lines.length - 1]);
        if (parsed.ok) parsed.text = cleanOcrText(parsed.text);
        resolve(parsed);
      } catch (e) { resolve({ ok: false, error: 'OCR 输出解析失败：' + (err || out || e.message).slice(0, 300) }); }
    });
  });
}
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { windowsHide: true });
    let err = '';
    ff.stderr.on('data', (d) => { err += d.toString('utf-8'); });
    ff.on('error', () => reject(new Error('未找到 ffmpeg，请安装并加入 PATH（winget install Gyan.FFmpeg）')));
    ff.on('close', (code) => { code === 0 ? resolve() : reject(new Error('ffmpeg 失败(code ' + code + ')：' + err.slice(-300))); });
  });
}
async function ocrVideo(videoAbsPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'makenote-ocr-'));
  try {
    await runFfmpeg(['-i', videoAbsPath, '-vf', "fps=1,scale='min(1280,iw)':-2", '-frames:v', '300', '-q:v', '2', path.join(tmp, 'f-%04d.jpg')]);
    const frames = fs.readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort();
    if (!frames.length) return { ok: false, error: '未能从视频抽取任何画面' };
    const parts = [];
    let prev = '';
    for (const f of frames) {
      const r = await ocrImage(path.join(tmp, f));
      if (!r.ok) continue;
      const text = (r.text || '').trim();
      if (!text || text === prev) continue;
      parts.push(text); prev = text;
    }
    return { ok: true, text: parts.length ? parts.join('\n\n') : '' };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
async function extractAudio(videoAbsPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'makenote-asr-'));
  const out = path.join(tmp, 'audio-%03d.mp3');
  await runFfmpeg(['-i', videoAbsPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', '-f', 'segment', '-segment_time', '240', '-reset_timestamps', '1', '-y', out]);
  const files = fs.readdirSync(tmp).filter((f) => f.endsWith('.mp3')).sort().map((f) => path.join(tmp, f));
  if (!files.length) throw new Error('视频中没有可转写的音轨');
  return files;
}
async function ocrImageUrl(url) {
  if (!/^(https?:|data:)/i.test(url)) return { ok: false, error: '不是可识别的图片地址' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'makenote-ocrurl-'));
  try {
    let resp;
    try { resp = await fetch(url, { signal: AbortSignal.timeout(20000) }); } catch (e) { return { ok: false, error: '下载图片失败：' + e.message }; }
    if (!resp.ok) return { ok: false, error: '下载图片失败 HTTP ' + resp.status };
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length) return { ok: false, error: '图片内容为空' };
    const file = path.join(tmp, 'image');
    fs.writeFileSync(file, buf);
    return await ocrImage(file);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
module.exports = { ocrImage, ocrImageUrl, ocrVideo, extractAudio };
