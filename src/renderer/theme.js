// theme.js —— 主题三态（浅 / 深 / 跟随系统），键名 snapmd.theme
(function () {
  'use strict';
  var KEY = 'snapmd.theme', MODES = ['light', 'dark', 'system'];
  var mql = window.matchMedia('(prefers-color-scheme: dark)');
  function resolve(mode) { return mode === 'system' ? (mql.matches ? 'dark' : 'light') : mode; }
  function apply(mode) {
    var eff = resolve(mode);
    document.documentElement.setAttribute('data-theme', eff);
    var vd = document.querySelector('.vditor');
    if (vd) vd.classList.toggle('vditor--dark', eff === 'dark');
  }
  function load() { try { var m = localStorage.getItem(KEY); return MODES.indexOf(m) >= 0 ? m : 'system'; } catch (e) { return 'system'; } }
  function save(mode) { try { localStorage.setItem(KEY, mode); } catch (e) { } }
  var current = load();
  apply(current);
  if (!document.querySelector('.vditor')) {
    // 命名 observer：回调里要调用 disconnect，匿名构造无法在回调内引用自身
    var observer = new MutationObserver(function () { if (document.querySelector('.vditor')) { apply(current); observer.disconnect(); } });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  mql.addEventListener('change', function () { if (current === 'system') apply('system'); });
  document.querySelectorAll('.theme-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { current = btn.dataset.theme; save(current); apply(current); paint(); });
  });
  function paint() { document.querySelectorAll('.theme-btn').forEach(function (btn) { btn.classList.toggle('active', btn.dataset.theme === current); }); }
  paint();
})();
