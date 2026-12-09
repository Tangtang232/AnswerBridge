const { setTimeout: delay } = require('node:timers/promises');

function targetDisplay(displays, displayId, displayAtCursor) {
  if (displayId === null || displayId === undefined) return displayAtCursor();
  const display = displays.find(item => item.id === displayId);
  if (!display) throw Error('选定的截图屏幕已断开，请在主窗口重新选择。');
  return display;
}

function sourceOnDisplay(sources, displayId, connectedDisplays) {
  const matching = sources.find(source => source.display_id === String(displayId));
  if (matching) return matching;
  // Only use an unlabeled source when there is exactly one physical choice.
  if (connectedDisplays.length === 1 && connectedDisplays[0].id === displayId &&
      sources.length === 1 && !sources[0].display_id) return sources[0];
  return undefined;
}

function usableFrame(image) {
  if (!image || image.isEmpty()) return false;
  const bitmap = image.resize({ width: 32, height: 32, quality: 'good' }).toBitmap();
  for (let offset = 0; offset + 3 < bitmap.length; offset += 4) {
    if (bitmap[offset + 3] > 7 && Math.max(bitmap[offset], bitmap[offset + 1], bitmap[offset + 2]) > 7) return true;
  }
  return false;
}

async function readScreenFrame(display, getDisplays, captureSources, wait = delay) {
  const thumbnailSize = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor)
  };
  let lastFailure;
  for (const ms of [180, 220, 440]) {
    await wait(ms);
    const displays = getDisplays();
    if (!displays.some(item => item.id === display.id)) throw Error('截图屏幕已断开，请重新选择。');
    let sources;
    try {
      sources = await captureSources({ types: ['screen'], thumbnailSize });
    } catch (cause) {
      lastFailure = Error('系统暂时无法截图，请退出全屏后重试。', { cause });
      continue;
    }
    const source = sourceOnDisplay(sources, display.id, displays);
    if (source && usableFrame(source.thumbnail)) return source.thumbnail;
    lastFailure = source
      ? Error('当前屏幕返回了黑图或空画面。请试试窗口化或无边框全屏。')
      : Error('未找到选定屏幕的截图来源，请检查显示器连接或退出全屏后重试。');
  }
  throw lastFailure;
}

module.exports = { readScreenFrame, targetDisplay, usableFrame };
