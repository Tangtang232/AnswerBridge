const MAX_PIXELS = 32 * 1024 * 1024;
function validRect(rect) {
  return rect && ['x', 'y', 'width', 'height'].every(key => Number.isInteger(rect[key])) &&
    rect.width > 0 && rect.height > 0 && rect.width * rect.height <= MAX_PIXELS;
}
function intersection(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}
function subtract(rect, cover) {
  const cut = intersection(rect, cover);
  if (!cut) return [rect];
  return [
    { x: rect.x, y: rect.y, width: rect.width, height: cut.y - rect.y },
    { x: rect.x, y: cut.y + cut.height, width: rect.width, height: rect.y + rect.height - cut.y - cut.height },
    { x: rect.x, y: cut.y, width: cut.x - rect.x, height: cut.height },
    { x: cut.x + cut.width, y: cut.y, width: rect.x + rect.width - cut.x - cut.width, height: cut.height }
  ].filter(r => r.width > 0 && r.height > 0);
}
function visiblePieces(rect, viewport, occluders) {
  const clipped = intersection(rect, viewport);
  let pieces = clipped ? [clipped] : [];
  for (const cover of occluders) {
    pieces = pieces.flatMap(piece => subtract(piece, cover));
    if (pieces.length > 256) throw Error('窗口重叠过于复杂，请单独显示目标窗口后重试。');
  }
  return pieces;
}
function usableRgba(data, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width * height > MAX_PIXELS || !Buffer.isBuffer(data) || data.length !== width * height * 4) return false;
  // Sample a grid, rather than accepting a nonempty PNG containing only black/transparent pixels.
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 64))) {
    for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 64))) {
      const i = (y * width + x) * 4;
      if (data[i + 3] > 7 && Math.max(data[i], data[i + 1], data[i + 2]) > 7) return true;
    }
  }
  return false;
}
function compositeBgra(base, viewport, layers) {
  if (!validRect(viewport) || !Buffer.isBuffer(base) || base.length !== viewport.width * viewport.height * 4) throw Error('截图尺寸或像素数据无效');
  const out = Buffer.from(base);
  for (const layer of layers) {
    if (!validRect(layer) || !Buffer.isBuffer(layer.rgba) || layer.rgba.length !== layer.width * layer.height * 4) throw Error('窗口采集数据不完整');
    const clip = intersection(viewport, layer);
    if (!clip) continue;
    for (let y = clip.y; y < clip.y + clip.height; y++) for (let x = clip.x; x < clip.x + clip.width; x++) {
      const src = ((y - layer.y) * layer.width + x - layer.x) * 4;
      const dst = ((y - viewport.y) * viewport.width + x - viewport.x) * 4;
      const alpha = layer.rgba[src + 3] / 255;
      for (let c = 0; c < 3; c++) out[dst + c] = Math.round(layer.rgba[src + 2 - c] * alpha + out[dst + c] * (1 - alpha));
      out[dst + 3] = Math.round(255 * alpha + out[dst + 3] * (1 - alpha));
    }
  }
  return out;
}
module.exports = { MAX_PIXELS, validRect, intersection, visiblePieces, usableRgba, compositeBgra };
