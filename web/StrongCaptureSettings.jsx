import React from 'react';
export default function StrongCaptureSettings() {
  return <section aria-label="强力截图设置">
    <h2>强力截图</h2>
    <p className="hint">已默认启用，无需选择窗口。截图时自动尝试当前屏幕内的窗口兼容处理，结束后恢复；无法取得有效画面时会提示，不发送黑图。</p>
  </section>;
}
