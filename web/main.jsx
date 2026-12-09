import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Settings, { providerNames } from './Settings.jsx';
import MultiCapture from './MultiCapture.jsx';
import Answers from './Answers.jsx';
import SessionRecords from './SessionRecords.jsx';
import './style.css';
import './workspace.css';

const mobile = location.pathname === '/m';
function Pairing({ connected, online, config, base, refresh, pair, busy, clear }) {
  const [open, setOpen] = useState(false);
  const networks = config?.networkUrls ?? [];
  function requestPair(value) {
    clear();
    void refresh(value);
  }
  return <section className="panel pairing">
    <div className="section-title"><h2>手机同步</h2>{online && <span className="online">已连接</span>}</div>
    <button className="secondary full" aria-expanded={open} disabled={!connected || busy} onClick={() => {
      setOpen(!open);
      if (!open) requestPair(base);
    }}>{open ? '收起配对' : '连接手机'}</button>
    {open && <div className="pairing-options">
      <p className="hint">手机与电脑连同一 Wi-Fi，用微信扫一扫。</p>
      {pair ? <img className="qr" src={pair.qr} alt="手机配对二维码" /> :
        <p role="status">{busy ? '正在生成二维码…' : '二维码未生成'}</p>}
      {(networks.length > 1 || (config?.publicBase && networks.length > 0)) && <details>
        <summary>切换配对网络</summary>
        <select aria-label="配对网络" value={base} disabled={busy} onChange={event => requestPair(event.target.value)}>
          {config.publicBase && <option value={config.publicBase}>{config.publicBase}</option>}
          {networks.map(network => <option key={network.url} value={network.url}>{network.name} · {network.url}</option>)}
        </select>
      </details>}
      <button className="text-button" disabled={busy} onClick={() => requestPair(base)}>刷新二维码</button>
    </div>}
  </section>;
}

function App() {
  const [info, setInfo] = useState(null);
  const [config, setConfig] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [online, setOnline] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [question, setQuestion] = useState('');
  const [base, setBase] = useState('');
  const [pair, setPair] = useState(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [captureScreens, setCaptureScreens] = useState(null);
  const [switchingScreen, setSwitchingScreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState(null);
  const [batch, setBatch] = useState(false);
  const session = useRef();
  const desktop = useRef();
  const [captureImages, setCaptureImages] = useState({});

  async function request(route, body, token = desktop.current?.desktopToken) {
    const result = await fetch((desktop.current?.serverUrl ?? '') + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await result.json();
    if (!result.ok) throw Error(data.error || '请求失败');
    return data;
  }

  useEffect(() => {
    let active = true, socket, reconnect, offCapture, offError, offSettings, offScreens;
    function connect(credentials) {
      if (!active) return;
      session.current = credentials;
      socket = new WebSocket((desktop.current?.serverUrl ?? location.origin).replace(/^http/, 'ws') + '/ws');
      socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', role: mobile ? 'phone' : 'desktop', ...credentials }));
      socket.onmessage = ({ data }) => {
        const event = JSON.parse(data);
        if (event.type === 'snapshot') {
          setTasks(event.tasks); setOnline(event.phoneOnline); setConnected(true); setError('');
        }
        if (event.type === 'config' || event.type === 'snapshot') {
          setConfig(current => ({ ...current, visionReady: event.visionReady }));
        }
        if (event.type === 'presence') setOnline(event.phoneOnline);
        if (event.type === 'task') setTasks(current => [...current.filter(t => t.id !== event.task.id), event.task].sort((a, b) => a.createdAt - b.createdAt));
        if (event.type === 'delta') setTasks(current => current.map(t => t.id === event.taskId ? { ...t, answer: t.answer + event.delta } : t));
        if (event.type === 'error') setError(event.message);
      };
      socket.onclose = event => {
        setConnected(false);
        if ([4001, 4003].includes(event.code)) {
          if (mobile) { localStorage.removeItem('answerbridge'); setBatch(false); }
          setError('连接已失效，请重新扫码配对。');
        } else if (active) reconnect = setTimeout(() => connect(credentials), 2000);
      };
      socket.onerror = () => setError('连接失败，请检查电脑服务和网络。');
    }
    async function init() {
      if (mobile) {
        const token = new URLSearchParams(location.hash.slice(1)).get('pair');
        let credentials;
        if (token) {
          const data = await request('/api/pair', { token }, null);
          credentials = { sessionId: data.sessionId, token: data.viewerToken };
          localStorage.setItem('answerbridge', JSON.stringify(credentials));
          history.replaceState(null, '', '/m');
        } else credentials = JSON.parse(localStorage.getItem('answerbridge') || 'null');
        if (!credentials) throw Error('请先扫描电脑端二维码。');
        connect(credentials);
      } else {
        if (!window.desktop) throw Error('请使用答桥桌面程序。');
        const info = await window.desktop.getInfo();
        desktop.current = info; setInfo(info);
        setCaptureScreens(info.captureScreens);
        const config = await request('/api/config');
        setConfig(config); setBase(config.publicBase || config.networkUrls[0]?.url || info.serverUrl);
        const { sessionId } = await request('/api/sessions', {});
        connect({ sessionId, token: info.desktopToken });
        offCapture = window.desktop.onCapture(({ image }) => void runTask('tasks', { image, question: '请识别并解答截图中的问题。' }));
        offError = window.desktop.onError(setError);
        offSettings = window.desktop.onRealtimeSettings(() => setSettings('voice'));
        offScreens = window.desktop.onCaptureScreens(setCaptureScreens);
      }
    }
    void init().catch(e => setError(e.message));
    return () => { active = false; clearTimeout(reconnect); socket?.close(); offCapture?.(); offError?.(); offSettings?.(); offScreens?.(); };
  }, []);


  async function runTask(action, body) {
    const current = session.current;
    if (!current) return;
    setBusy(true); setError('');
    try {
      const result = await request(`/api/sessions/${current.sessionId}/${action}`, body, current.token);
      if (action === 'tasks' && (body.image || body.images?.length)) {
        setCaptureImages(previous => Object.fromEntries([...Object.entries(previous), [result.id, body.images || [body.image]]].slice(-20)));
      }
      if (action === 'tasks' && !body.image) setQuestion('');
      if (action === 'capture') setNotice('电脑截图已提交。');
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function refreshPair(address) {
    if (!session.current || pairBusy) return;
    setPairBusy(true); setError('');
    try {
      setPair(await request(`/api/sessions/${session.current.sessionId}/pair`, { base: address }));
      setBase(address);
    } catch (e) { setError(e.message); }
    finally { setPairBusy(false); }
  }
  async function chooseCaptureScreen(value) {
    setSwitchingScreen(true);
    setError('');
    try { setCaptureScreens(await window.desktop.setCaptureDisplay(value === '' ? null : Number(value))); }
    catch (error) { setError(error.message); }
    finally { setSwitchingScreen(false); }
  }

  const currentModel = config?.providers?.[config.defaultProvider];
  const visionReady = Boolean(config?.visionReady);
  const screens = captureScreens?.displays || [];
  const selectedScreen = captureScreens?.selected ?? '';
  const screenMissing = selectedScreen !== '' && !screens.some(screen => screen.id === selectedScreen);
  const answers = <Answers tasks={tasks} mobile={mobile} busy={busy} connected={connected} retry={task => runTask(`tasks/${task.id}/retry`, {})} />;
  return <div className={mobile ? 'app mobile' : 'app'}>
    <header>
      <div className="brand"><b className="logo">答</b><div><strong>答桥 <small>AnswerBridge</small></strong><p>{mobile ? '同步答案' : '桌面工作台'}</p></div></div>
      <span className="pill"><i className={connected ? 'dot' : 'dot gray'} />{connected ? (mobile ? '已连接电脑' : '会话已连接') : '连接中'}</span>
    </header>
    {error && <div role="alert" className="error">{error}<button aria-label="关闭错误提示" onClick={() => setError('')}>×</button></div>}
    {notice && <div role="status" className="saved-banner">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></div>}
    {mobile ? <>
      <section className="mobile-heading">
        <h1>查看答案</h1>
        <button className="primary full remote-capture" disabled={!connected || !visionReady || busy || batch} onClick={() => runTask('capture', {})}>{busy ? '正在截取电脑屏幕…' : '截取电脑全屏并回答'}</button>
        <button className="secondary full multi-trigger" disabled={!connected || !visionReady || busy || batch} onClick={() => setBatch(true)}>多图提问</button>
        <p className="hint">{connected && !visionReady ? '请先在电脑端配置支持图片的回答模型。' : '使用电脑端选定的截图屏幕。'}</p>
      </section>
      {batch && <MultiCapture credentials={session.current} connected={connected} onClose={() => setBatch(false)} onSubmitted={count => {
        setBatch(false); setNotice(`已提交 ${count} 张截图。`);
      }} />}
      {answers}<div className="mobile-footer">本次会话最多保留 100 条记录</div>
    </> : <main>
      <aside><Pairing connected={connected} online={online} config={config} base={base} refresh={refreshPair} pair={pair} busy={pairBusy} clear={() => setPair(null)} /></aside>
      <div className="workspace">
        <div className="panel workspace-toolbar">
          <div><h1>提问工作台</h1><p className={`model-indicator ${currentModel?.ready ? 'ready' : ''}`}>{currentModel?.ready ? `${providerNames[config.defaultProvider]} · ${currentModel.model}` : '回答模型待配置'}</p></div>
          <div className="workspace-actions">
            <button className="primary" title={info?.status.answer ? '召回快捷键：Alt+Shift+A' : undefined} onClick={() => window.desktop.openAnswerWindow().catch(e => setError(e.message))}>打开答案小窗</button>
            <button className="secondary" onClick={() => setSettings('voice')}>软件设置</button>
          </div>
        </div>
        <div className="input-grid">
          <section className="panel screenshot-panel">
            <div className="section-title"><h2>截图提问</h2><span className="muted">Home 收起主窗</span></div>
            {(screens.length > 1 || screenMissing) && <label className="capture-screen-picker">截图屏幕
              <select aria-label="截图屏幕" value={selectedScreen} disabled={switchingScreen} onChange={event => void chooseCaptureScreen(event.target.value)}>
                <option value="">跟随鼠标</option>
                {screens.map(screen => <option key={screen.id} value={screen.id}>{screen.label} · {screen.size}</option>)}
                {screenMissing && <option value={selectedScreen} disabled>原屏幕已断开</option>}
              </select>
            </label>}
            <div className="screenshot-actions">{['full', 'region'].map(kind => <button key={kind} className="capture-button" disabled={!connected || switchingScreen} onClick={() => {
              if (!visionReady) setSettings('model');
              else void window.desktop.capture(kind).catch(e => setError(e.message));
            }}><span>{kind === 'full' ? '▣ 全屏截图' : '⌗ 框选截图'}</span><kbd>{info?.shortcuts[kind]?.replace('CommandOrControl', 'Ctrl') || '—'}</kbd>
              {info?.status[kind] === false && <small className="error-inline">快捷键未注册，可点击截图</small>}
            </button>)}</div>
            {!visionReady && connected && <p className="hint setup-tip">首次截图前，请配置支持图片的模型。</p>}
          </section>
          <section className="panel composer">
            <h2>文字提问</h2>
            <textarea aria-label="输入问题" placeholder="输入你想问的问题…" value={question} onChange={event => setQuestion(event.target.value)} maxLength={10000} />
            <div><span>{online && '答案将同步到手机'}</span><button className="primary"
              disabled={!connected || busy || (currentModel?.ready && !question.trim())}
              onClick={() => currentModel?.ready ? runTask('tasks', { question }) : setSettings('model')}>
              {currentModel?.ready ? '发送问题 ↗' : '配置回答模型'}
            </button></div>
          </section>
        </div>
        <SessionRecords tasks={tasks} localImages={captureImages} busy={busy} connected={connected} retry={task => runTask(`tasks/${task.id}/retry`, {})}/>
      </div>
    </main>}
    {settings && <Settings initialSection={settings} onClose={() => setSettings(null)} onSaved={async () => {
      setConfig(await request('/api/config')); setNotice('设置已保存');
    }} />}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
