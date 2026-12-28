// overlay.js —— 区域选择覆盖层：显示全屏截图，拖选矩形，回传选区
const shot = document.getElementById('shot'), sel = document.getElementById('sel'), sizeTag = document.getElementById('size'), tip = document.getElementById('tip');
let dragging = false, startX = 0, startY = 0, curRect = null;
window.api.onOverlayInit((data) => {
  shot.src = data.image;
  tip.textContent = data.mode === 'record' ? '拖动选择录制区域，Esc 取消' : '拖动选择截图区域，Esc 取消';
});
function normRect(x1, y1, x2, y2) { return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }; }
function drawRect(r) {
  sel.style.display = 'block'; sel.style.left = r.x + 'px'; sel.style.top = r.y + 'px'; sel.style.width = r.width + 'px'; sel.style.height = r.height + 'px';
  sizeTag.style.display = 'block'; sizeTag.textContent = r.width + ' × ' + r.height; sizeTag.style.left = r.x + 'px';
  sizeTag.style.top = (r.y - 26 < 0 ? r.y + r.height + 4 : r.y - 26) + 'px';
}
document.addEventListener('mousedown', (e) => { if (e.button !== 0) { window.api.overlayDone(null); return; } dragging = true; startX = e.clientX; startY = e.clientY; curRect = { x: startX, y: startY, width: 0, height: 0 }; });
document.addEventListener('mousemove', (e) => { if (!dragging) return; curRect = normRect(startX, startY, e.clientX, e.clientY); drawRect(curRect); });
document.addEventListener('mouseup', (e) => { if (!dragging) return; dragging = false; const r = normRect(startX, startY, e.clientX, e.clientY); if (r.width < 5 || r.height < 5) { window.api.overlayDone(null); return; } window.api.overlayDone(r); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.api.overlayDone(null); });
window.api.overlayReady();
