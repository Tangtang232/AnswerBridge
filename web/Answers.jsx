import React, { useEffect, useRef, useState } from 'react';
import { providerNames } from './Settings.jsx';
import { recordDate } from './session-records.mjs';

const labels = { queued: '等待中', listening: '正在识别', generating: '正在回答', done: '已完成', interrupted: '已中断', error: '失败' };
const sources = { screenshot: '▧ 截图', voice: '◉ 语音', text: '⌨ 文字' };
const EMPTY = [];

function InlineImages({ task }) {
  const root = useRef();
  const [visible, setVisible] = useState(false), [images, setImages] = useState([]), [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const local = task.localImages || EMPTY, refs = task.imageRefs || EMPTY;
  const imageKey = refs.map(image => image.file).join('|');
  useEffect(() => {
    if (!root.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(true); }, {
      root: root.current.closest('.session-scroll'), rootMargin: '240px'
    });
    observer.observe(root.current); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    if (local.length) { setImages(local); setError(''); return; }
    if (!refs.length || !window.desktop) return;
    let active = true;
    Promise.all(refs.map((_image, index) => window.desktop.recordImage({ date: task.recordDate, id: task.recordId, index })))
      .then(values => { if (active) { setImages(values.map(value => value.dataUrl)); setError(''); } })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [visible, local, imageKey, task.recordDate, task.recordId]);
  if (!local.length && !refs.length && !task.hasImage && !task.imageCount) return null;
  return <div ref={root} className={`session-images ${expanded ? 'expanded' : ''}`}>
    {images.length ? <>{images.map((image, index) => <button type="button" className="session-image" key={index}
      aria-label={`题目截图 ${index + 1}`} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <img src={image} alt={`题目截图 ${index + 1}`} loading="lazy"/>
    </button>)}<small>点击截图{expanded ? '收起' : '放大'}{images.length > 1 ? ` · ${images.length} 张` : ''}</small></> :
      <span className="muted">{error ? `截图读取失败：${error}` : '正在读取题目截图…'}</span>}
  </div>;
}

export default function Answers({ tasks, busy, connected, retry, mobile = false, showDates = false }) {
  let previousDate = '';
  return <div className="answers">
    {tasks.length === 0 && <div className="empty"><h3>答案会显示在这里</h3><p>{mobile ? '可以从手机发起截图。' : '截图或输入问题即可开始，手机连接可选。'}</p></div>}
    {[...tasks].reverse().map(task => {
      const date = recordDate(task.createdAt), newDate = date !== previousDate; previousDate = date;
      const source = sources[task.source] || task.sourceName || task.source;
      const provider = providerNames[task.provider] || task.provider;
      return <React.Fragment key={task.id}>
        {showDates && newDate && <div className="session-date">{date}</div>}
        <article className="answer" data-record-id={task.recordId || `task:${task.id}`}>
          <div className="meta"><span>{source}{task.imageCount > 1 && ` · ${task.imageCount} 张`}{provider && ` · ${provider}`}</span>
            <span className={task.status === 'generating' ? 'accent' : ''}>{labels[task.status] || task.status}</span></div>
          <h3>{task.question || '语音回答'}</h3>
          {!mobile && <InlineImages task={task}/>}
          <div className="answer-text">{task.answer || (task.status === 'error' || task.status === 'interrupted' ? '' : task.status === 'queued' ? '等待处理…' : '正在准备答案…')}
            {task.status === 'generating' && <span className="cursor"/>}</div>
          {task.error && <p className="error-inline">{task.error}</p>}
          {!mobile && task.source === 'screenshot' && task.status === 'error' && retry && task.canRetry && <div>
            <button className="secondary" disabled={busy || !connected || !task.canRetry} onClick={() => retry(task)}>重试截图回答</button>
            <small> 截图在本机内存保留 2 分钟。重试可能产生费用。</small>
          </div>}
          <footer>{new Date(task.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}</footer>
        </article>
      </React.Fragment>;
    })}
  </div>;
}
