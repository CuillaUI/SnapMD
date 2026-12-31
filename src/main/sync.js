// sync.js —— 局域网同步服务（电脑端作服务端）
// 纯 Node 实现，不依赖 Electron，便于单独起进程自测。
// 协议（HTTP/1.1，JSON + 原始字节流）：
//   GET  /api/info                 → { proto, app, version, name, root, count }
//   GET  /api/tree                 → { proto, files: [{ rel, type, size, mtime }] }
//   GET  /api/raw?rel=<相对路径>    → 文件原始字节
//   PUT  /api/raw?rel=<相对路径>    → 请求体写入文件（自动建父目录）
//   POST /api/mkdir?rel=<相对路径>  → 建目录
// 鉴权：设置了配对码时，请求需带 x-snapmd-token 头或 ?token= 查询参数。
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PROTO = 2;
const UDP_PORT = 47822; // UDP 广播发现端口（mDNS 在多网卡机器上可能解析到虚拟网卡地址，用它兜底）
const DEFAULT_PORT = 47821;
const MAX_BODY = 1024 * 1024 * 1024; // 单文件上限 1GB（录屏附件）

// 相对路径校验：拒绝绝对路径、盘符、.. 穿越；统一正斜杠
function safeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!s || s.indexOf('..') >= 0 || /^[a-zA-Z]:/.test(s)) return '';
  return s;
}

// 递归列出目录：type 为 file/dir，mtime 取毫秒
function walk(root) {
  const out = [];
  const visit = (abs, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      // 跳过上传过程中的临时文件（.snapmd-tmp），否则手机会去下载一个随时被 rename 掉的路径（404）
      if (ent.name.endsWith('.snapmd-tmp')) continue;
      const childRel = rel ? rel + '/' + ent.name : ent.name;
      const childAbs = path.join(abs, ent.name);
      if (ent.isDirectory()) {
        out.push({ rel: childRel, type: 'dir', size: 0, mtime: 0 });
        visit(childAbs, childRel);
      } else {
        try {
          const st = fs.statSync(childAbs);
          out.push({ rel: childRel, type: 'file', size: st.size, mtime: Math.round(st.mtimeMs) });
        } catch (e) { /* 读不到的文件跳过 */ }
      }
    }
  };
  visit(root, '');
  return out;
}

// 镜像目录：手机端文档在电脑端统一放在「手机端/」下，电脑端文档则留在根目录
const MIRROR_DIR = '手机端';
// 冲突副本不参与同步（避免两端互传垃圾副本）
const CONFLICT_RE = /\.conflict-(phone|pc)-\d{8}-\d{6}\.[^/]+$/i;

// 通道内相对路径 → 磁盘上的相对路径（手机端通道加「手机端/」前缀）
function physOf(side, rel) {
  return side === 'phone' ? MIRROR_DIR + '/' + rel : rel;
}
// 磁盘相对路径 → { side, rel }：落在「手机端/」下的算手机端通道
function channelOf(rel) {
  if (rel === MIRROR_DIR) return { side: 'phone', rel: '' };
  if (rel.startsWith(MIRROR_DIR + '/')) return { side: 'phone', rel: rel.slice(MIRROR_DIR.length + 1) };
  return { side: 'pc', rel };
}
// 列出两端通道的文件：手机端通道去掉「手机端/」前缀，其余归电脑端通道
function walkChannels(root) {
  const out = [];
  const list = walk(root);
  // 先标记「内含文件的目录」，用于跳过空 assets 目录（避免手机端凭空生成空目录）
  const nonEmpty = new Set();
  for (const f of list) {
    if (f.type !== 'file') continue;
    const parts = f.rel.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = i === 0 ? parts[0] : prefix + '/' + parts[i];
      nonEmpty.add(prefix);
    }
  }
  for (const f of list) {
    if (f.rel === MIRROR_DIR) continue; // 镜像根目录本身不参与同步
    if (f.type === 'file' && CONFLICT_RE.test(f.rel.split('/').pop())) continue; // 冲突副本不参与同步
    const base = f.rel.split('/').pop();
    if (f.type === 'dir' && base === 'assets' && !nonEmpty.has(f.rel)) continue; // 空 assets 不列出
    const ch = channelOf(f.rel);
    out.push({ rel: ch.rel, type: f.type, size: f.size, mtime: f.mtime, side: ch.side });
  }
  return out;
}

// 虚拟网卡名（代理/VPN/虚拟化），用于降低优先级
const VIRTUAL_IF = /(vEthernet|Hyper-V|VMware|VirtualBox|vbox|TAP|TUN|WireGuard|ZeroTier|Tailscale|Clash|Mihomo|Wintun|Docker|Loopback)/i;
// 地址打分：越小越可能是真正的家庭/办公局域网地址
function scoreAddress(ifName, addr) {
  if (/^169\.254\./.test(addr)) return -1; // APIPA，非有效地址
  if (/^198\.(18|19)\./.test(addr)) return 9; // TUN/基准测试网段，多半是代理虚拟网卡
  let score = 5;
  if (/^192\.168\./.test(addr)) score = 0;
  else if (/^10\./.test(addr)) score = 1;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score = 2;
  if (VIRTUAL_IF.test(ifName || '')) score += 10;
  return score;
}
// 本机局域网 IPv4 列表（按可信度排序，第一个用于配对二维码）
function lanAddresses() {
  const list = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const score = scoreAddress(name, n.address);
      if (score < 0) continue;
      list.push({ address: n.address, name, score });
    }
  }
  list.sort((a, b) => a.score - b.score || String(a.name).localeCompare(String(b.name)));
  return list.map((x) => x.address);
}

// 创建服务实例：start/stop/status
function createServer(options) {
  const opt = options || {};
  let root = opt.root || '';
  const token = opt.token || '';
  const name = opt.name || 'SnapMD';
  const version = opt.version || '';
  let server = null;
  let bonjour = null;
  let bonjourService = null;
  let port = opt.port || DEFAULT_PORT;
  let lastError = '';
  // 来源标记：记录哪些文件是通过手机上传的（供「来自手机」分类展示，不影响文件实际路径）
  const originFile = opt.originFile || '';
  let origins = {};
  try { if (originFile && fs.existsSync(originFile)) origins = JSON.parse(fs.readFileSync(originFile, 'utf8')) || {}; } catch (e) { origins = {}; }
  let originTimer = null;
  function saveOrigins() {
    if (!originFile) return;
    if (originTimer) clearTimeout(originTimer);
    originTimer = setTimeout(() => {
      originTimer = null;
      try { fs.mkdirSync(path.dirname(originFile), { recursive: true }); fs.writeFileSync(originFile, JSON.stringify(origins), 'utf8'); } catch (e) { /* 忽略 */ }
    }, 400);
  }
  function markOrigin(rel) {
    if (!rel) return;
    origins[rel] = Date.now();
    saveOrigins();
  }
  // 手机端改动落盘后通知宿主（主进程）刷新界面
  function notifyChanged(rel) {
    if (typeof opt.onChanged !== 'function') return;
    try { opt.onChanged(rel); } catch (e) { /* 回调失败不影响同步 */ }
  }

  // 手机端上报的自动同步开关（决定镜像文件夹是否可写：两端都开启才可写）
  const phoneAutoFile = opt.phoneAutoFile || '';
  let phoneAuto = { auto: false, ts: 0 };
  try { if (phoneAutoFile && fs.existsSync(phoneAutoFile)) phoneAuto = JSON.parse(fs.readFileSync(phoneAutoFile, 'utf8')) || phoneAuto; } catch (e) { phoneAuto = { auto: false, ts: 0 }; }
  function savePhoneAuto() {
    if (!phoneAutoFile) return;
    try {
      fs.mkdirSync(path.dirname(phoneAutoFile), { recursive: true });
      fs.writeFileSync(phoneAutoFile, JSON.stringify(phoneAuto), 'utf8');
    } catch (e) { /* 忽略 */ }
  }

  // 删除墓碑：键为「通道|通道内相对路径」，手机端据此清理旧副本、不再回传
  const deletedFile = opt.deletedFile || '';
  let deleted = {};
  try {
    if (deletedFile && fs.existsSync(deletedFile)) {
      const raw = JSON.parse(fs.readFileSync(deletedFile, 'utf8')) || {};
      for (const k of Object.keys(raw)) {
        if (k.indexOf('|') >= 0) { deleted[k] = raw[k]; continue; }
        const ch = channelOf(k); // 兼容旧格式：磁盘相对路径
        if (ch.rel) deleted[ch.side + '|' + ch.rel] = raw[k];
      }
    }
  } catch (e) { deleted = {}; }
  let deletedTimer = null;
  function saveDeleted() {
    if (!deletedFile) return;
    if (deletedTimer) clearTimeout(deletedTimer);
    deletedTimer = setTimeout(() => {
      deletedTimer = null;
      try { fs.mkdirSync(path.dirname(deletedFile), { recursive: true }); fs.writeFileSync(deletedFile, JSON.stringify(deleted), 'utf8'); } catch (e) { /* 忽略 */ }
    }, 400);
  }
  // 记录一条删除（超过 90 天或条数过多的旧记录会被清理）
  function recordKey(key) {
    if (!key) return;
    const now = Date.now();
    deleted[key] = now;
    const keys = Object.keys(deleted);
    if (keys.length > 2000) {
      keys.sort((a, b) => deleted[b] - deleted[a]);
      for (let i = 2000; i < keys.length; i++) delete deleted[keys[i]];
    }
    for (const k of Object.keys(deleted)) {
      if (now - deleted[k] > 90 * 24 * 3600 * 1000) delete deleted[k];
    }
    saveDeleted();
  }
  // 电脑端 UI 删除后调用：rel 是磁盘相对路径
  function recordDeleted(rel) {
    if (!rel) return;
    const ch = channelOf(rel);
    if (ch.rel) recordKey(ch.side + '|' + ch.rel);
  }
  // 取通道内路径自身或任一上级目录的删除时间（文件夹删除后，其子文件同样算已删除）
  function deletedTs(side, rel) {
    let t = deleted[side + '|' + rel] || 0;
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const k = side + '|' + parts.slice(0, i).join('/');
      if ((deleted[k] || 0) > t) t = deleted[k];
    }
    return t;
  }

  // 绝对路径必须落在笔记库内（前缀需带分隔符，避免 C:\\ab 被 C:\\a 误判）
  function insideRoot(abs) {
    const base = path.resolve(root);
    const target = path.resolve(abs);
    return target === base || target.startsWith(base + path.sep);
  }

  function authorized(req, url) {
    if (!token) return true;
    const fromHeader = req.headers['x-snapmd-token'] || '';
    const fromQuery = url.searchParams.get('token') || '';
    return fromHeader === token || fromQuery === token;
  }

  function sendJson(res, code, data) {
    const body = JSON.stringify(data);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }

  function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch (e) { sendJson(res, 400, { ok: false, error: 'bad url' }); return; }
    if (!authorized(req, url)) { sendJson(res, 401, { ok: false, error: '配对码不正确' }); return; }
    const rel = safeRel(url.searchParams.get('rel'));
    const side = url.searchParams.get('side') === 'phone' ? 'phone' : 'pc'; // pc=电脑文档通道，phone=手机文档通道
    const phys = physOf(side, rel); // 通道内路径 → 磁盘相对路径
    const route = url.pathname;
    if (route === '/api/info') {
      // auto：电脑端是否允许自动同步（手机端只有两边都开启才自动同步）
      sendJson(res, 200, { proto: PROTO, app: 'SnapMD', version, name, root, count: walkChannels(root).length, auto: opt.auto !== false, mirror: MIRROR_DIR });
      return;
    }
    if (route === '/api/tree') {
      sendJson(res, 200, { proto: PROTO, files: walkChannels(root) });
      return;
    }
    if (route === '/api/origins') {
      const list = Object.keys(origins).map((k) => ({ rel: k, ts: origins[k] }));
      sendJson(res, 200, { proto: PROTO, files: list });
      return;
    }
    if (route === '/api/phone-auto' && req.method === 'POST') { // 手机端上报自动同步开关
      phoneAuto = { auto: url.searchParams.get('auto') === '1', ts: Date.now() };
      savePhoneAuto();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (route === '/api/deleted') { // 删除墓碑：手机端据此清理旧副本、不再回传
      const list = Object.keys(deleted).map((k) => {
        const i = k.indexOf('|');
        return { side: k.slice(0, i), rel: k.slice(i + 1), ts: deleted[k] };
      });
      sendJson(res, 200, { proto: PROTO, files: list });
      return;
    }
    if (route === '/api/deleted-clear' && req.method === 'POST') { // 路径重新存在时撤销墓碑（含上级目录）
      if (!rel) { sendJson(res, 400, { ok: false, error: '缺少 rel' }); return; }
      let changed = false;
      const key = side + '|' + rel;
      if (deleted[key]) { delete deleted[key]; changed = true; }
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i++) {
        const k = side + '|' + parts.slice(0, i).join('/');
        if (deleted[k]) { delete deleted[k]; changed = true; }
      }
      if (changed) saveDeleted();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (route === '/api/raw' && req.method === 'GET') {
      if (!rel) { sendJson(res, 400, { ok: false, error: '缺少 rel' }); return; }
      const abs = path.join(root, phys);
      if (!insideRoot(abs)) { sendJson(res, 403, { ok: false, error: '越界路径' }); return; }
      let st;
      try { st = fs.statSync(abs); } catch (e) { sendJson(res, 404, { ok: false, error: '文件不存在' }); return; }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': st.size, 'x-snapmd-mtime': String(Math.round(st.mtimeMs)) });
      fs.createReadStream(abs).pipe(res);
      return;
    }
    if (route === '/api/raw' && req.method === 'PUT') {
      if (!rel) { sendJson(res, 400, { ok: false, error: '缺少 rel' }); return; }
      const abs = path.join(root, phys);
      if (!insideRoot(abs)) { sendJson(res, 403, { ok: false, error: '越界路径' }); return; }
      // 墓碑保护：手机端回传的是删除之前的旧版本 → 拒绝写入，避免「电脑删掉的文件又冒出来」
      const incoming = Number(req.headers['x-snapmd-mtime'] || 0);
      const tomb = deletedTs(side, rel);
      if (incoming > 0 && tomb >= incoming) {
        req.resume();
        sendJson(res, 409, { ok: false, error: '该文件已在电脑端删除', deleted: true });
        return;
      }
      // 最后修改为准：电脑端本地文件比手机端上传版本更新时，保留电脑端版本，让手机端下次同步拉取
      if (incoming > 0) {
        try {
          const cur = fs.statSync(abs);
          const curMtime = Math.round(cur.mtimeMs);
          if (curMtime > incoming) {
            req.resume();
            sendJson(res, 200, { ok: true, skipped: true, mtime: curMtime });
            return;
          }
        } catch (e) { /* 本地不存在则正常写入 */ }
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const tmp = abs + '.snapmd-tmp';
      let size = 0;
      let aborted = false;
      const ws = fs.createWriteStream(tmp);
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) { aborted = true; req.destroy(); }
      });
      req.pipe(ws);
      ws.on('finish', () => {
        if (aborted) { try { fs.rmSync(tmp, { force: true }); } catch (e) { } sendJson(res, 413, { ok: false, error: '文件过大' }); return; }
        try { fs.renameSync(tmp, abs); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); return; }
        // 手机端上传时带了原文件 mtime，这里对齐，避免两端时间戳长期不一致导致每次同步都判成「双方都改过」
        const mtimeHeader = Number(req.headers['x-snapmd-mtime'] || 0);
        if (mtimeHeader > 0) {
          try { fs.utimesSync(abs, new Date(mtimeHeader), new Date(mtimeHeader)); } catch (e) { }
        }
        if (incoming > 0 && tomb > 0 && incoming > tomb) { // 手机端重新编辑/重建过，撤销自身及上级目录墓碑
          const parts = rel.split('/');
          for (let i = parts.length; i >= 1; i--) {
            const k = side + '|' + parts.slice(0, i).join('/');
            if ((deleted[k] || 0) > 0 && deleted[k] < incoming) delete deleted[k];
          }
          saveDeleted();
        }
        markOrigin(phys); // 记下来源，供桌面端「来自手机」分类
        notifyChanged(phys); // 通知桌面端刷新文件树
        sendJson(res, 200, { ok: true, size });
      });
      ws.on('error', (err) => { try { fs.rmSync(tmp, { force: true }); } catch (e) { } sendJson(res, 500, { ok: false, error: err.message }); });
      req.on('aborted', () => { try { fs.rmSync(tmp, { force: true }); } catch (e) { } });
      return;
    }
    if (route === '/api/raw' && req.method === 'DELETE') { // 手机端删除 → 电脑端一并删除（进系统回收站）并记墓碑
      if (!rel) { sendJson(res, 400, { ok: false, error: '缺少 rel' }); return; }
      const abs = path.join(root, phys);
      if (!insideRoot(abs)) { sendJson(res, 403, { ok: false, error: '越界路径' }); return; }
      let ok = true;
      try {
        if (typeof opt.onDelete === 'function') {
          const r = opt.onDelete(phys); // 交给主进程处理（可进回收站）
          if (r && typeof r.catch === 'function') r.catch(() => { });
        } else if (fs.existsSync(abs)) {
          fs.rmSync(abs, { recursive: true, force: true });
        }
      } catch (e) { ok = false; }
      recordKey(side + '|' + rel); // 无论文件是否还在，都记墓碑，防止旧副本回传
      notifyChanged(phys); // 通知桌面端刷新文件树
      sendJson(res, ok ? 200 : 500, ok ? { ok: true } : { ok: false, error: '删除失败' });
      return;
    }
    if (route === '/api/mkdir' && req.method === 'POST') {
      if (!rel) { sendJson(res, 400, { ok: false, error: '缺少 rel' }); return; }
      const abs = path.join(root, phys);
      if (!insideRoot(abs)) { sendJson(res, 403, { ok: false, error: '越界路径' }); return; }
      try { fs.mkdirSync(abs, { recursive: true }); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); return; }
      // 手机端重新创建了目录 → 撤销该目录的删除墓碑（手机端调用前已确认不是旧墓碑的残留）
      if (rel) {
        let cleared = false;
        const parts = rel.split('/');
        for (let i = parts.length; i >= 1; i--) {
          const k = side + '|' + parts.slice(0, i).join('/');
          if (deleted[k]) { delete deleted[k]; cleared = true; }
        }
        if (cleared) saveDeleted();
      }
      notifyChanged(phys); // 通知桌面端刷新文件树
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 404, { ok: false, error: '未知接口' });
  }

  function start() {
    stop();
    lastError = '';
    server = http.createServer(handle);
    return new Promise((resolve) => {
      server.on('error', (err) => {
        lastError = err.message;
        resolve({ ok: false, error: err.message });
      });
      server.listen(port, '0.0.0.0', () => {
        port = server.address().port;
        // mDNS 广播：bonjour 缺失时不阻断同步（手机可手输地址）
        try {
          const Bonjour = require('bonjour');
          bonjour = Bonjour();
          // 直接用首选局域网 IP 作为 mDNS 主机名：避免系统解析出 Hyper-V 等虚拟网卡地址
        const primaryIp = lanAddresses()[0] || os.hostname();
        bonjourService = bonjour.publish({ name: 'SnapMD@' + os.hostname(), type: 'snapmd', port, txt: { proto: String(PROTO), v: version, ip: primaryIp } });
        } catch (e) { bonjourService = null; }
        startUdp();
        resolve({ ok: true, port });
      });
    });
  }

  let udp = null; // UDP 发现套接字
  function startUdp() {
    udp = require('dgram').createSocket('udp4');
    udp.on('message', (msg, rinfo) => {
      if (String(msg).trim() !== 'SNAPMD_DISCOVER') return;
      const reply = JSON.stringify({ app: 'SnapMD', proto: PROTO, port, addresses: lanAddresses(), name: 'SnapMD@' + os.hostname() });
      udp.send(reply, rinfo.port, rinfo.address);
    });
    udp.on('error', () => { });
    udp.bind(UDP_PORT);
  }

  function stop() {
    if (udp) { try { udp.close(); } catch (e) { } udp = null; }
    if (bonjourService) { try { bonjourService.stop(); } catch (e) { } bonjourService = null; }
    if (bonjour) { try { bonjour.destroy(); } catch (e) { } bonjour = null; }
    if (server) { try { server.close(); } catch (e) { } server = null; }
  }

  function status() {
    return {
      running: !!server && !!server.listening,
      port,
      root,
      token: !!token,
      mdns: !!bonjourService,
      error: lastError,
      addresses: lanAddresses()
    };
  }

  return {
    start,
    stop,
    status,
    setRoot: (dir) => { root = dir || ''; },
    getRoot: () => root,
    // 手机上传过的文件列表（rel + 时间戳）
    origins: () => Object.keys(origins).map((k) => ({ rel: k, ts: origins[k] })).sort((a, b) => b.ts - a.ts),
    forgetOrigin: (rel) => { if (origins[rel]) { delete origins[rel]; saveOrigins(); } },
    // 电脑端删除后调用：记墓碑，手机端下次同步据此清理旧副本
    recordDeleted: (rel) => recordDeleted(rel),
    deletedList: () => Object.keys(deleted).map((k) => {
      const i = k.indexOf('|');
      return { side: k.slice(0, i), rel: k.slice(i + 1), ts: deleted[k] };
    }),
    phoneAuto: () => phoneAuto
  };
}

module.exports = { createServer, DEFAULT_PORT, PROTO, safeRel, walk, lanAddresses };
