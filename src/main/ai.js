// ai.js —— AI：中英互译（chat/completions）+ 视频语音转写 + 模型列表
const fs = require('fs');
const path = require('path');

function requireApi(settings) {
  const api = settings.api || {};
  if (!api.apiKey || !api.apiKey.trim()) throw new Error('尚未配置 API 密钥：请打开设置页填写 OpenAI 兼容服务的 Key');
  if (!api.baseUrl || !api.baseUrl.trim()) throw new Error('尚未配置 API 地址：请打开设置页填写 baseUrl');
  return { base: api.baseUrl.trim().replace(/\/+$/, ''), key: api.apiKey.trim(), model: api.model || 'qwen-plus', asrModel: api.asrModel || 'qwen-audio-3.0-asr-flash' };
}
async function translateApi(settings, text) {
  const cfg = requireApi(settings);
  const resp = await fetch(cfg.base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ model: cfg.model, messages: [{ role: 'system', content: '你是翻译引擎。把用户给的中文翻译成英文，英文翻译成中文；其他语言翻译成中文。只输出译文本身，不要解释，保留原文的换行与列表格式。' }, { role: 'user', content: text }], temperature: 0.2 })
  });
  if (!resp.ok) { const body = await resp.text().catch(() => ''); throw new Error('翻译接口 HTTP ' + resp.status + '：' + body.slice(0, 200)); }
  const data = await resp.json();
  const out = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!out) throw new Error('翻译接口返回为空：' + JSON.stringify(data).slice(0, 200));
  return out.trim();
}
function isBailian(base) { return /aliyuncs\.com/i.test(base) && /compatible-mode/i.test(base); }
function bailianTranscribeError(status, text) {
  if (status === 404 && /Model not exist|model_not_found/i.test(text)) return '转写失败：当前百炼空间不支持模型（' + text.slice(0, 160).replace(/\s+/g, ' ') + '）。可用 qwen-audio-3.0-asr-flash，或在百炼控制台开通该模型';
  if (status === 400 && (!text.trim() || text.trim() === '{}')) return '转写失败：音频中没有可识别的人声，或音频格式/采样率不符（HTTP 400）';
  return '转写接口 HTTP ' + status + '：' + text.slice(0, 200);
}
async function transcribe(settings, audioAbsPath) {
  const cfg = requireApi(settings);
  const buf = fs.readFileSync(audioAbsPath);
  const ext = (path.extname(audioAbsPath).slice(1) || 'mp3').toLowerCase();
  const mime = ext === 'mp3' ? 'audio/mp3' : 'audio/' + ext;
  if (isBailian(cfg.base)) {
    const host = cfg.base.split('/compatible-mode')[0];
    const uri = 'data:' + mime + ';base64,' + buf.toString('base64');
    const isQwen3 = /^qwen3-asr/i.test(cfg.asrModel);
    const content = isQwen3 ? [{ audio: uri }] : [{ type: 'input_audio', input_audio: { data: uri } }];
    const parameters = isQwen3 ? { asr_options: { enable_itn: false } } : { format: ext };
    const resp = await fetch(host + '/api/v1/services/aigc/multimodal-generation/generation', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key }, signal: AbortSignal.timeout(300000),
      body: JSON.stringify({ model: cfg.asrModel, input: { messages: [{ role: 'user', content }] }, parameters })
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(bailianTranscribeError(resp.status, text));
    const data = JSON.parse(text);
    const out = data.text || (data.output && data.output.sentence && data.output.sentence.text);
    if (out === undefined) throw new Error('转写接口返回异常：' + text.slice(0, 200));
    return String(out).trim();
  }
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime }), path.basename(audioAbsPath));
  form.append('model', cfg.asrModel);
  const resp = await fetch(cfg.base + '/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.key }, signal: AbortSignal.timeout(300000), body: form });
  if (!resp.ok) { const body = await resp.text().catch(() => ''); throw new Error('转写接口 HTTP ' + resp.status + '：' + body.slice(0, 200) + '（请确认设置页的转写模型名被该服务支持）'); }
  const data = await resp.json();
  if (!data.text && data.text !== '') throw new Error('转写接口返回异常：' + JSON.stringify(data).slice(0, 200));
  return (data.text || '').trim();
}
function normalizeModels(data) {
  const list = (data && (data.data || data.models || data.result || [])) || [];
  const ids = list.map((m) => (typeof m === 'string' ? m : (m && (m.id || m.model || m.name)) || ''));
  return [...new Set(ids.filter((x) => x && String(x).trim()))].map((x) => String(x).trim()).sort((a, b) => a.localeCompare(b));
}
async function listModels(apiCfg) {
  const api = apiCfg || {};
  if (!api.apiKey || !api.apiKey.trim()) throw new Error('请先填写 API 密钥');
  if (!api.baseUrl || !api.baseUrl.trim()) throw new Error('请先填写 API 地址');
  const base = api.baseUrl.trim().replace(/\/+$/, '');
  let resp;
  try { resp = await fetch(base + '/models', { headers: { Authorization: 'Bearer ' + api.apiKey.trim() }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new Error('无法连接到 API 地址 ' + base + '：' + (e.message || '网络错误')); }
  if (!resp.ok) { const text = await resp.text().catch(() => ''); throw new Error('获取模型列表 HTTP ' + resp.status + '：' + text.slice(0, 200)); }
  const models = normalizeModels(await resp.json());
  if (!models.length) throw new Error('该服务未返回任何模型');
  return models;
}
function detectTargetLang(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  return cjk > latin ? 'en' : 'zh-Hans';
}
function splitText(text, max) {
  const limit = max || 450;
  const lines = String(text || '').split('\n');
  const out = [];
  for (const line of lines) {
    if (!line) { out.push(''); continue; }
    if (line.length <= limit) { out.push(line); continue; }
    let buf = '';
    for (const seg of line.split(/(?<=[.!?。！？；;])/)) {
      if (buf && (buf + seg).length > limit) { out.push(buf); buf = seg; } else buf += seg;
    }
    if (buf) out.push(buf);
  }
  return out;
}
async function translateFree(text) {
  const to = detectTargetLang(text);
  const langpair = to === 'en' ? 'zh-CN|en' : 'en|zh-CN';
  const parts = splitText(text);
  const results = [];
  for (const part of parts) {
    if (!part.trim()) { results.push(part); continue; }
    const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(part) + '&langpair=' + encodeURIComponent(langpair);
    let resp;
    try { resp = await fetch(url, { signal: AbortSignal.timeout(20000) }); } catch (e) { throw new Error('免费翻译连接失败：' + e.message + '，请改用 API 通道'); }
    if (!resp.ok) throw new Error('免费翻译 HTTP ' + resp.status);
    const data = await resp.json();
    const out = data && data.responseData && data.responseData.translatedText;
    if (!out) throw new Error('免费翻译返回为空：' + JSON.stringify(data).slice(0, 150));
    if (/MYMEMORY WARNING|INVALID LANGUAGE PAIR|QUERY LENGTH LIMIT/i.test(out)) throw new Error('免费翻译受限：' + out.slice(0, 150));
    results.push(out);
  }
  return results.join('\n').trim();
}
async function translate(settings, text) {
  const raw = (settings && settings.api && settings.api.translator) || 'api';
  const mode = raw === 'edge' ? 'free' : raw;
  return mode === 'free' ? translateFree(text) : translateApi(settings, text);
}
module.exports = { translate, translateApi, translateFree, detectTargetLang, splitText, transcribe, listModels, normalizeModels };
