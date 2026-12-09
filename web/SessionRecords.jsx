import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Answers from './Answers.jsx';
import { mergeSessionRecords } from './session-records.mjs';

export default function SessionRecords({ tasks, localImages, busy, connected, retry }) {
  const [records, setRecords] = useState([]), [total, setTotal] = useState(0), [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const cursor = useRef(null), pages = useRef(0), active = useRef(true), loadingMore = useRef(false), refreshing = useRef(false), refreshAgain = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshing.current) { refreshAgain.current = true; return; }
    refreshing.current = true;
    try {
      const page = await window.desktop.sessionRecords({ limit: 50 });
      if (!active.current) return;
      setRecords(previous => {
        const rows = new Map(previous.map(entry => [entry.id, entry]));
        for (const entry of page.entries) rows.set(entry.id, entry);
        return [...rows.values()];
      });
      setTotal(page.total); setError('');
      if (pages.current <= 1) { cursor.current = page.next; setHasMore(page.hasMore); pages.current = 1; }
    } catch (error) { if (active.current) setError(error.message); }
    finally {
      refreshing.current = false;
      if (refreshAgain.current && active.current) { refreshAgain.current = false; void refresh(); }
    }
  }, []);
  useEffect(() => {
    active.current = true;
    void refresh();
    const off = window.desktop.onRecordsChanged(() => void refresh());
    return () => { active.current = false; off(); };
  }, [refresh]);
  async function loadMore() {
    if (!hasMore || loadingMore.current || !cursor.current) return;
    loadingMore.current = true; setLoading(true);
    try {
      const page = await window.desktop.sessionRecords({ before: cursor.current, limit: 50 });
      if (!active.current) return;
      setRecords(previous => {
        const rows = new Map(page.entries.map(entry => [entry.id, entry]));
        for (const entry of previous) rows.set(entry.id, entry);
        return [...rows.values()];
      });
      cursor.current = page.next; pages.current++; setHasMore(page.hasMore); setTotal(page.total); setError('');
    } catch (error) { if (active.current) setError(error.message); }
    finally { loadingMore.current = false; if (active.current) setLoading(false); }
  }
  const live = useMemo(() => tasks.map(task => ({ ...task, canRetry: true })), [tasks]);
  const entries = useMemo(() => mergeSessionRecords(records, live, localImages), [records, live, localImages]);
  return <section className="session-history">
    <div className="section-title history-title"><h2>本次会话</h2><span>{entries.length}{hasMore ? ` / ${Math.max(total, entries.length)}` : ''} 条记录</span></div>
    <div className="session-scroll" aria-label="本次会话记录" tabIndex={0} onScroll={event => {
      const node = event.currentTarget;
      if (node.scrollHeight - node.scrollTop - node.clientHeight < 180) void loadMore();
    }}>
      {error && <p role="alert" className="error-inline">记录读取失败：{error}<button className="text-button" onClick={() => void refresh()}>重试</button></p>}
      <Answers tasks={entries} busy={busy} connected={connected} retry={retry} showDates/>
      {hasMore && <div className="session-more" role="status">{loading ? '正在读取更早记录…' : '向下滚动查看更早记录'}</div>}
    </div>
  </section>;
}
