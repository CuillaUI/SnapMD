// preload-extract.js —— 摘录用的隐藏窗口预加载：抹掉自动化特征，降低被反爬误判的概率
try {
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
} catch (e) { /* 忽略 */ }
try {
  Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
} catch (e) { /* 忽略 */ }
try {
  Object.defineProperty(navigator, 'plugins', { get: () => [{ name: 'Chrome PDF Plugin' }, { name: 'Chrome PDF Viewer' }] });
} catch (e) { /* 忽略 */ }
