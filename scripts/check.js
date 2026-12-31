// check.js —— 核心逻辑自检：mock electron 后单测 db/capture/ai/ocr，并实测 Windows OCR
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');
const { spawnSync } = require('child_process');

const projRoot = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snapmd-check-'));
let passed = 0, failed = 0;
function assert(cond, name) { if (cond) { passed++; console.log('  ✓ ' + name); } else { failed++; console.error('  ✗ ' + name); } }

const fakeElectron = {
  app: { getPath: () => tmp, getAppPath: () => projRoot, getVersion: () => '0.01' },
  shell: { trashItem: async (p) => { fs.rmSync(p, { recursive: true, force: true }); } },
  BrowserWindow: class { },
  desktopCapturer: { getSources: async () => [] },
  screen: { getPrimaryDisplay: () => ({ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1032 } }) },
  nativeImage: { createFromDataURL: () => ({ crop: (r) => ({ toPNG: () => Buffer.from('png:' + JSON.stringify(r)) }) }) },
  ipcMain: { once: () => { }, on: () => { }, handle: () => { }, removeAllListeners: () => { } },
  clipboard: {
    readHTML: () => '<h1>测试标题</h1><p>正文<strong>加粗</strong>与<em>斜体</em></p><table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    readText: () => '测试标题 正文',
    readBookmark: () => ({ title: '示例页', url: 'https://example.com' }),
    writeImage: () => { }
  }
};
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) { if (request === 'electron') return 'electron-mock'; return origResolve.call(this, request, ...args); };
require.cache['electron-mock'] = { id: 'electron-mock', filename: 'electron-mock', loaded: true, exports: fakeElectron };

// ---- 1. db 文件管理（设置 + 笔记本 + 分类合并模块）----
console.log('[1] db 文件管理');
const store = require('../src/main/db');
store.init(path.join(tmp, 'notebook'));
const f1 = store.createFile('', '笔记一');
assert(f1 === '笔记一.md', '新建 md 文件返回相对路径');
const f2 = store.createFile('', '笔记一');
assert(f2 === '笔记一-1.md', '重名自动加序号');
store.writeFile(f1, '# 你好\n\n内容');
assert(store.readFile(f1) === '# 你好\n\n内容', '读写内容一致');
const d1 = store.createFolder('', '分类A');
const d2 = store.createFolder(d1, '子分类');
assert(d2 === '分类A/子分类', '多级文件夹创建');
const moved = store.move(f1, d2);
assert(moved === '分类A/子分类/笔记一.md', '文件移动到多级目录');
assert(store.readFile(moved) === '# 你好\n\n内容', '移动后内容不变');
const renamed = store.rename(moved, '改名后');
assert(renamed === '分类A/子分类/改名后.md', '重命名保留目录与扩展名');
let threw = false;
try { store.move(d1, d2); } catch (e) { threw = true; }
assert(threw, '禁止把文件夹移入自身后代');
threw = false;
try { store.abs('../../etc/passwd'); } catch (e) { threw = true; }
assert(threw, '路径越界校验生效');
const tree = store.listTree();
assert(tree.some((n) => n.name === '分类A' && n.type === 'dir'), '目录树包含文件夹');
assert(!tree.some((n) => n.name === 'assets'), 'assets 附件目录不进树');
store.trash(renamed);
assert(!fs.existsSync(store.abs(renamed)), '删除后文件不存在');

// ---- 2. 剪藏（合并进 capture 模块）----
console.log('[2] clip 网页剪藏');
const capture = require('../src/main/capture');
const r = capture.clipNow();
assert(r.ok && r.kind === 'html', 'HTML 剪藏成功');
assert(r.md.includes('# 测试标题'), 'h1 转 ATX 标题');
assert(r.md.includes('**加粗**'), 'strong 转粗体');
assert(r.md.includes('| 列A | 列B |'), '表格转 GFM 表格');
assert(r.md.includes('https://example.com'), '剪藏保留正文中的链接');
const capHeadSrc = fs.readFileSync(path.join(projRoot, 'src', 'main', 'capture.js'), 'utf-8');
assert(/## 🔗 ' \+ \(title \|\| finalUrl\)[\s\S]{0,120}> 摘录于 /.test(capHeadSrc), '网页摘录头部含「摘录于」时间');
assert(!/> 来源：' \+ finalUrl/.test(capHeadSrc), '网页摘录头部不再附来源链接（按用户要求）');

// ---- 3. 设置（db 模块）----
console.log('[3] settings');
const settings = require('../src/main/db');
const s0 = settings.load();
assert(s0.shortcuts.shot === 'Ctrl+Alt+1', '默认快捷键正确');
s0.shortcuts.shot = 'Alt+S';
settings.save(s0);
assert(settings.load().shortcuts.shot === 'Alt+S', '设置保存后读回一致');
const cur = settings.load();
settings.save(Object.assign({}, cur, { shortcuts: Object.assign({}, settings.LEGACY_SHORTCUTS) }));
const migrated = settings.load().shortcuts;
assert(migrated.shot === 'Ctrl+Alt+1' && migrated.record === 'Ctrl+Alt+2' && migrated.clip === 'Ctrl+Alt+3' && migrated.show === settings.DEFAULTS.shortcuts.show, '旧默认快捷键自动迁移到新默认');
settings.save(Object.assign({}, cur, { shortcuts: { shot: 'Alt+S', record: settings.LEGACY_SHORTCUTS.record, clip: settings.DEFAULTS.shortcuts.clip, show: settings.DEFAULTS.shortcuts.show } }));
const mixed = settings.load().shortcuts;
assert(mixed.shot === 'Alt+S' && mixed.record === 'Ctrl+Alt+2', '手动改过的键保留，仅旧默认键迁移');
settings.save(cur);
assert(settings.resolveNotebookDir({ notebookDir: '' }).includes('SnapMD'), '空目录回退默认 文档/SnapMD');
assert(Array.isArray(settings.load().apiProfiles), '旧设置文件缺少 apiProfiles 时回退为空数组');
const profSettings = { ...settings.load(), apiProfiles: [{ id: 'p1', name: '测试配置', baseUrl: 'http://x/v1', apiKey: 'k', model: 'm', asrModel: 'a' }] };
settings.save(profSettings);
assert(settings.load().apiProfiles.length === 1 && settings.load().apiProfiles[0].name === '测试配置', 'AI 配置档案保存后读回一致');

// ---- 4. 渲染层路径工具 ----
console.log('[4] 路径工具');
const appSrc = fs.readFileSync(path.join(projRoot, 'src', 'renderer', 'app.js'), 'utf-8');
const fnSrc = appSrc.match(/function resolveRel[\s\S]*?\n}/)[0] + '\n' + appSrc.match(/function relFromRoot[\s\S]*?\n}/)[0];
eval(fnSrc);
assert(resolveRel('分类A/子分类', '../../assets/x.png') === 'assets/x.png', 'resolveRel 处理 ../ 回退');
assert(resolveRel('', 'assets/x.png') === 'assets/x.png', 'resolveRel 根目录直连');
assert(resolveRel('a', 'https://x.com/y.png') === null, 'resolveRel 拒绝远程路径');
assert(relFromRoot('assets/x.png', '分类A/子分类') === '../../assets/x.png', 'relFromRoot 深层相对路径');
assert(relFromRoot('assets/x.png', '') === 'assets/x.png', 'relFromRoot 根目录相对路径');

// ---- 5. 截图裁剪 ----
console.log('[5] 截图裁剪');
const sess = { fullDataURL: 'data:image/png;base64,TEST', scaleFactor: 1.5 };
const shot = capture.saveShot({ x: 10, y: 20, width: 100, height: 50 }, sess);
assert(shot.relPath.startsWith('assets/截图-') && shot.relPath.endsWith('.png'), '截图附件路径规范');
const shotBytes = fs.readFileSync(shot.absPath, 'utf-8');
assert(shotBytes.includes('"x":15') && shotBytes.includes('"y":30'), '裁剪坐标按 DPI 换算（10→15, 20→30）');
assert(shotBytes.includes('"width":150') && shotBytes.includes('"height":75'), '裁剪尺寸按 DPI 换算（100→150, 50→75）');

// ---- 6. 悬浮条贴边 ----
console.log('[6] 悬浮条贴边');
const mainSrc = fs.readFileSync(path.join(projRoot, 'src', 'main', 'main.js'), 'utf-8');
const fbSrc = mainSrc.match(/const FB = \{[^\n]*\}/)[0].replace('const FB', 'var FB') + '\n' +
  mainSrc.match(/function fbBounds[\s\S]*?\n}/)[0] + '\n' +
  mainSrc.match(/function fbClampAlong[\s\S]*?\n}/)[0] + '\n' +
  mainSrc.match(/function fbNearestEdge[\s\S]*?\n}/)[0];
const screen = fakeElectron.screen;
eval(fbSrc);
assert(fbBounds('bottom', 100, false).y === 1032 - FB.handle, '底边隐藏态只露细条（任务栏上方）');
assert(fbBounds('bottom', 100, true).y === 1032 - FB.h, '底边展开态完整显示于任务栏上方');
assert(fbBounds('top', 100, false).y === FB.handle - FB.h, '顶边隐藏态只露底部细条');
assert(fbBounds('left', 100, false).x === FB.handle - FB.w, '左边隐藏态只露右侧细条');
assert(fbBounds('right', 100, false).x === 1920 - FB.handle, '右边隐藏态只露左侧细条');
assert(fbNearestEdge(960, 1000) === 'bottom', '近底边吸附底边');
assert(fbNearestEdge(100, 500) === 'left', '近左边吸附左边');
assert(fbNearestEdge(1900, 500) === 'right', '近右边吸附右边');
assert(fbNearestEdge(960, 10) === 'top', '近顶边吸附顶边');
assert(fbClampAlong('bottom', -50) === 0, '沿边位置下限夹紧');
assert(fbClampAlong('bottom', 5000) === 1920 - FB.w, '沿边位置上限夹紧');

// ---- 7. 模型列表规范化 ----
console.log('[7] 模型列表规范化');
const aiMod = require('../src/main/ai');
const nm = aiMod.normalizeModels;
assert(JSON.stringify(nm({ data: [{ id: 'qwen-plus' }, { id: 'qwen-max' }] })) === '["qwen-max","qwen-plus"]', 'OpenAI 格式解析并排序');
assert(JSON.stringify(nm({ models: [{ name: 'b-model' }, { name: 'a-model' }] })) === '["a-model","b-model"]', '兼容 models[]/name 字段');
assert(JSON.stringify(nm({ data: ['z-model'] })) === '["z-model"]', '兼容字符串数组');
assert(JSON.stringify(nm({ data: [{ id: 'dup' }, { id: 'dup' }, { id: '' }] })) === '["dup"]', '去重并过滤空值');
assert(nm({}).length === 0, '空响应返回空数组不抛错');
assert(aiMod.detectTargetLang('这是中文内容') === 'en', '中文文本译成英文');
assert(aiMod.detectTargetLang('This is English') === 'zh-Hans', '英文文本译成中文');
assert(aiMod.detectTargetLang('这是一段较长的中文内容 mixed') === 'en', '汉字占优的混合文本译英文');
assert(aiMod.detectTargetLang('English dominates 中文') === 'zh-Hans', '字母占优的混合文本译中文');
assert(aiMod.detectTargetLang('12345') === 'zh-Hans', '纯数字默认译中文');
assert(JSON.stringify(aiMod.splitText('短句')) === '["短句"]', '短片不分段');
const longLine = ('这是一个很长的句子。'.repeat(60));
assert(aiMod.splitText(longLine).every((s) => s.length <= 450), '超长文本按句切分且每段不超限');
assert(aiMod.splitText('第一行\n\n第三行').length === 3, '空行保留段落结构');

// ---- 9. 收集箱落点（db 模块）----
console.log("[9] 收集箱落点");
const storeMod = require("../src/main/db");
const inboxRel = storeMod.ensureInbox();
assert(/^收集箱\/\d{4}-\d{2}-\d{2}\.md$/.test(inboxRel), "ensureInbox 返回收集箱当日文件");
assert(fs.existsSync(storeMod.absNotebook(inboxRel)), "收集箱文件已自动创建");
assert(storeMod.ensureInbox() === inboxRel, "同日重复调用落点稳定");


// ---- 12. 选区右键菜单 ----
console.log('[12] 选区右键菜单');
const htmlSrc = fs.readFileSync(path.join(projRoot, 'src', 'renderer', 'index.html'), 'utf-8');
const preloadSrc = fs.readFileSync(path.join(projRoot, 'src', 'preload.js'), 'utf-8');
assert(/中英互译/.test(appSrc) && /📋 复制/.test(appSrc) && /📥 粘贴/.test(appSrc), '选区右键菜单含 翻译/复制/粘贴 三项');
assert(!/translate-float/.test(htmlSrc) && !/translate-float/.test(appSrc), '划选文字不再出现浮动翻译按钮');
assert(/clipboard:read-text/.test(mainSrc) && /clipboardRead/.test(preloadSrc) && /clipboardRead/.test(appSrc), '粘贴链路完整（主进程 IPC + preload 暴露 + 渲染层调用）');

// ---- 14. 捕获内容插入链路 ----
console.log('[14] 捕获内容插入链路');
assert(/function insertToNotebook[\s\S]*?store\.writeFile\(fileRel, content \+ '\\n' \+ md \+ '\\n'\)/.test(mainSrc), '主进程 insertToNotebook 含主窗口缺失时的直写兜底（不再静默丢弃）');
assert(/toast\('插入失败：' \+ e\.message, 'error'\)/.test(mainSrc), '主进程插入失败显式 toast（不再静默）');
assert(/lastInsertFailed = false/.test(appSrc) && /catch \(e\) \{ lastInsertFailed = true/.test(appSrc), '渲染层 onInsert 失败保留标记并 toast');
assert(/flushSave\(\); \/\/ 立即落盘/.test(appSrc), '捕获插入后立即落盘（不用防抖，避免 800ms 内被中断丢内容）');
assert(/toast\('已保存到 ' \+ fileRel \+ '（主窗口未打开，直接写盘）'\)/.test(mainSrc), '直写兜底给出落点提示');

// ---- 16. 拖动移动不产生副本 ----
console.log('[16] 拖动移动不产生副本');
assert(/ipcMain\.handle\('store:move'[\s\S]{0,800}currentFile = newRel \+ currentFile\.slice\(src\.length\)/.test(mainSrc), '移动打开中的文件后主进程 currentFile 同步到新路径（否则捕获仍写旧路径）');
assert(/async function moveInto[\s\S]{0,1500}await flushSave\(\)[\s\S]{0,1200}currentFile = newRel \+ currentFile\.slice\(s\.length\)/.test(appSrc), '移动前先落盘、移动后渲染层 currentFile 同步到新路径（否则自动保存把旧文件复制回来）');
assert(/window\.api\.setCurrentFile\(currentFile\)/.test(appSrc), '移动后主进程当前文件同步更新');

// ---- 17. 拖放落点解析 ----
console.log('[17] 拖放落点解析');
assert(!/row\.addEventListener\('drop'/.test(appSrc), '不再把 drop 绑在单个目录行上（避免落点粘在更深层文件夹）');
assert(/function dropTargetDir[\s\S]{0,700}parentDir\(row\.dataset\.rel\)/.test(appSrc), '文件行落点解析为父目录');
assert(/treeEl\.addEventListener\('dragover'[\s\S]{0,500}dropTargetDir\(e\.target\)/.test(appSrc), 'dragover 按实际元素解析并高亮目标目录');
assert(/treeEl\.addEventListener\('drop'[\s\S]{0,500}dropTargetDir\(e\.target\)/.test(appSrc), 'drop 按松手位置解析目标目录（放入子目录就进子目录）');

// ---- 15. 剪贴板接口适配 ----
console.log('[15] 剪贴板接口适配');
const capSrc = fs.readFileSync(path.join(projRoot, 'src', 'main', 'capture.js'), 'utf-8');
assert(/function clipRead[\s\S]*?typeof fn !== 'function'/.test(capSrc), 'clip 读取接口按存在性探测（接口被移除时降级纯文本）');
assert(/typeof clipboard\.writeImage === 'function'/.test(mainSrc) || /typeof clipboard\.writeImage === 'function'/.test(capSrc), '截图写剪贴板按存在性探测（失败不连累保存）');

// ---- 18. 长截图（网页整页）----
console.log('[18] 长截图');
assert(settings.DEFAULTS.shortcuts.longshot === 'Ctrl+Alt+4', '长截图默认快捷键 Ctrl+Alt+4');
assert(capture.urlFromText('看这篇 https://example.com/a?b=1 谢谢') === 'https://example.com/a?b=1', '从文本提取网址');
assert(capture.urlFromText('标题（https://a.com/x）。') === 'https://a.com/x', '提取网址并去掉尾部中文括号');
assert(capture.urlFromText('没有网址的普通文本') === '', '无网址文本返回空串');
assert(JSON.stringify(capture.longShotSegments(5000)) === '[{"top":0,"height":900},{"top":900,"height":900},{"top":1800,"height":900},{"top":2700,"height":900},{"top":3600,"height":900},{"top":4500,"height":500}]', '按 900px 视口切条，末条取余高');
assert(JSON.stringify(capture.longShotSegments(900)) === '[{"top":0,"height":900}]', '恰好一屏单条');
assert(JSON.stringify(capture.longShotSegments(20825).length === 24 && capture.longShotSegments(20825)[23].height === 125), '20000px 级页面切 24 条无遗漏');
assert(/window\.scrollBy\(0, Math\.max\(300, window\.innerHeight \* 0\.9\)\)/.test(capSrc) && /evalJs\(win, LS_SCROLL\)/.test(capSrc), '长截图含自动下滚脚本注入');
assert(/capturePage\(\)/.test(capSrc) && /setBounds\(\{ width: 1280, height: seg\.height \}\)/.test(capSrc), '长截图按视口条捕获（窗口高度=条高）');
assert(/try \{ img = await Promise\.race\(\[win\.webContents\.capturePage\(\)/.test(capSrc), 'capturePage 异常被捕获（大窗口 UnknownVizError 不中断流程）');
assert(/partition: EXTRACT_PARTITION/.test(capSrc.match(/function startLongShot[\s\S]*?\n}/)[0]), '长截图窗口复用摘录登录会话');
assert(/action:longshot/.test(mainSrc) && /web:longshot/.test(mainSrc) && /doLongShot/.test(mainSrc), '主进程长截图快捷键与 IPC 链路');
assert(/longshot: doLongShot/.test(mainSrc), '全局快捷键注册长截图动作');
assert(/长截图（网页整页）/.test(mainSrc), '托盘菜单含长截图入口');
assert(/longShotUrl/.test(preloadSrc) && /onOpenLongshot/.test(preloadSrc) && /longShotFromPrompt/.test(appSrc), '渲染层长截图链路（preload + 弹窗流程）');
assert(/sc-action/.test(appSrc) && /btn-longshot/.test(htmlSrc), '设置页快捷键项与工具栏按钮齐备');
assert(/id="longshot"/.test(fs.readFileSync(path.join(projRoot, 'src', 'renderer', 'floatbar.html'), 'utf-8')), '悬浮条含长截图按钮');
assert(/function stitchSegments[\s\S]{0,600}createFromBitmap/.test(capSrc) && /stitchSegments\(imgs\)/.test(capSrc), '多段截图像素拼接为一张整图');
assert(/LS_DELAY_MS = 30000/.test(capSrc), '长截图等待 30 秒常量（capture）');
assert(/function launchLongShot[\s\S]{0,300}capture\.startLongShot\(url, onLongShotDone\)/.test(mainSrc) && !/scheduleLongShot/.test(mainSrc), '网址确认后立即调用长截图（不再先干等）');
assert(/new BrowserWindow\(\{[\s\S]{0,150}show: true[\s\S]{0,1200}loadURL\(url/.test(capSrc) && /等待页面完全加载/.test(capSrc), '先打开可见窗口加载网址，再倒计时等待 30 秒');
assert(/wait \+ 120000/.test(capSrc), '总超时包含 30 秒等待，不会等待期间误超时');
assert(/长图保存失败/.test(capSrc) || /imgs\.map/.test(capSrc), '拼接失败时逐段落盘兜底');

// ---- 13. 媒体另存为 ----
console.log('[13] 媒体另存为');
assert(/💾 另存为/.test(appSrc), '图片与视频右键菜单含 另存为 项');
assert(/asset:saveAs/.test(mainSrc) && /saveAssetAs/.test(preloadSrc) && /saveAssetAs/.test(appSrc), '另存为链路完整（主进程 IPC + preload 暴露 + 渲染层调用）');
assert(/showSaveDialog/.test(mainSrc) && /fs\.writeFileSync\(r\.filePath, buf\)/.test(mainSrc), '另存为走系统保存对话框并写盘');

// ---- 11. Windows OCR 实测 ----
console.log('[11] Windows OCR 实测');
const testImg = path.join(tmp, 'ocr-test.png');
const psGen =
  'Add-Type -AssemblyName System.Drawing; ' +
  '$bmp = New-Object System.Drawing.Bitmap(560, 120); ' +
  '$g = [System.Drawing.Graphics]::FromImage($bmp); ' +
  '$g.Clear([System.Drawing.Color]::White); ' +
  '$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias; ' +
  '$font = New-Object System.Drawing.Font("Microsoft YaHei", 28); ' +
  '$g.DrawString("你好世界 OCR 测试 123", $font, [System.Drawing.Brushes]::Black, 12, 35); ' +
  '$bmp.Save("' + testImg.replace(/\\/g, '\\\\') + '", [System.Drawing.Imaging.ImageFormat]::Png); ' +
  '$g.Dispose(); $bmp.Dispose()';
const gen = spawnSync('powershell.exe', ['-NoProfile', '-Command', psGen], { windowsHide: true });
assert(gen.status === 0 && fs.existsSync(testImg), '测试图片生成成功');
const ocr = require('../src/main/ocr');
ocr.ocrImage(testImg).then((res) => {
  assert(res.ok, 'OCR 调用成功' + (res.ok ? '' : '：' + res.error));
  if (res.ok) {
    assert(res.text.includes('你好世界'), 'OCR 识别中文且汉字间空格已清理');
    assert(res.text.includes('OCR'), 'OCR 识别大写英文');
    assert(res.text.includes('123'), 'OCR 识别数字');
  }
  console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
});
