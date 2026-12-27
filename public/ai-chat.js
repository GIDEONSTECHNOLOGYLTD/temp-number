/* TempSMS Pro AI assistant widget.
 * Self-contained: injects its own HTML/CSS. Only renders for logged-in users
 * (requires a JWT in localStorage). Talks to /api/ai/chat.
 */
(function () {
  'use strict';

  function getToken() {
    return localStorage.getItem('token') || localStorage.getItem('accessToken');
  }

  async function refreshToken() {
    const rt = localStorage.getItem('refreshToken');
    if (!rt) return null;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.accessToken) {
        localStorage.setItem('token', data.accessToken);
        localStorage.setItem('accessToken', data.accessToken);
        if (data.refreshToken) localStorage.setItem('refreshToken', data.refreshToken);
        return data.accessToken;
      }
    } catch (_) { /* ignore */ }
    return null;
  }

  if (!getToken()) return; // guests don't see the assistant

  const css = `
    #ai-chat-btn{position:fixed;bottom:calc(20px + env(safe-area-inset-bottom,0px));right:calc(20px + env(safe-area-inset-right,0px));width:56px;height:56px;border-radius:50%;
      background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;border:none;cursor:pointer;
      font-size:22px;box-shadow:0 4px 20px rgba(99,102,241,.45);z-index:9998;
      display:flex;align-items:center;justify-content:center;transition:transform .2s}
    #ai-chat-btn:hover{transform:scale(1.08)}
    #ai-chat-panel{position:fixed;bottom:calc(88px + env(safe-area-inset-bottom,0px));right:calc(20px + env(safe-area-inset-right,0px));width:340px;max-width:calc(100vw - 32px);
      height:440px;max-height:calc(100dvh - 120px);background:#14141f;border:1px solid #2a2a3d;
      border-radius:16px;display:none;flex-direction:column;overflow:hidden;z-index:9999;
      box-shadow:0 12px 40px rgba(0,0,0,.5)}
    #ai-chat-panel.open{display:flex}
    .ai-head{padding:12px 16px;background:#1e1e2e;border-bottom:1px solid #2a2a3d;
      display:flex;align-items:center;gap:10px}
    .ai-head .dot{width:8px;height:8px;border-radius:50%;background:#22c55e}
    .ai-head b{color:#e5e7eb;font-size:14px}
    .ai-head span{color:#8b8b9e;font-size:11px}
    .ai-close{margin-left:auto;background:none;border:none;color:#8b8b9e;font-size:18px;cursor:pointer}
    .ai-msgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
    .ai-msg{max-width:85%;padding:9px 12px;border-radius:12px;font-size:13px;line-height:1.45;
      white-space:pre-wrap;word-wrap:break-word}
    .ai-msg.user{align-self:flex-end;background:#6366f1;color:#fff;border-bottom-right-radius:4px}
    .ai-msg.bot{align-self:flex-start;background:#26263a;color:#d4d4e0;border-bottom-left-radius:4px}
    .ai-msg.err{align-self:flex-start;background:#3a1f24;color:#fca5a5}
    .ai-typing{align-self:flex-start;color:#8b8b9e;font-size:12px;padding:4px 12px}
    .ai-input{display:flex;gap:8px;padding:10px;border-top:1px solid #2a2a3d;background:#1a1a28}
    .ai-input input{flex:1;background:#0f0f1a;border:1px solid #2a2a3d;border-radius:10px;
      padding:9px 12px;color:#e5e7eb;font-size:16px;outline:none}
    .ai-input input:focus{border-color:#6366f1}
    .ai-input button{background:#6366f1;color:#fff;border:none;border-radius:10px;
      padding:0 14px;cursor:pointer;font-size:15px}
    .ai-input button:disabled{opacity:.5;cursor:default}
    @media (max-width:480px){
      #ai-chat-panel{right:12px;bottom:calc(80px + env(safe-area-inset-bottom,0px));width:calc(100vw - 24px)}
    }
  `;

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'ai-chat-panel';
  panel.innerHTML = `
    <div class="ai-head">
      <span class="dot"></span><b>TempSMS Assistant</b><span>AI support</span>
      <button class="ai-close" aria-label="Close">×</button>
    </div>
    <div class="ai-msgs" id="ai-msgs"></div>
    <div class="ai-input">
      <input id="ai-input" placeholder="Ask about numbers, deposits, API…" maxlength="1000">
      <button id="ai-send" aria-label="Send">➤</button>
    </div>`;
  document.body.appendChild(panel);

  const btn = document.createElement('button');
  btn.id = 'ai-chat-btn';
  btn.innerHTML = '✦';
  btn.setAttribute('aria-label', 'Open AI assistant');
  document.body.appendChild(btn);

  const msgs = panel.querySelector('#ai-msgs');
  const input = panel.querySelector('#ai-input');
  const sendBtn = panel.querySelector('#ai-send');
  const history = [];
  let busy = false;

  function addMsg(text, cls) {
    const d = document.createElement('div');
    d.className = 'ai-msg ' + cls;
    d.textContent = text;
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
    return d;
  }

  btn.addEventListener('click', () => panel.classList.toggle('open'));
  panel.querySelector('.ai-close').addEventListener('click', () => panel.classList.remove('open'));

  async function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    busy = true;
    sendBtn.disabled = true;
    input.value = '';
    addMsg(text, 'user');
    history.push({ role: 'user', content: text });
    const typing = document.createElement('div');
    typing.className = 'ai-typing';
    typing.textContent = 'Assistant is typing…';
    msgs.appendChild(typing);
    msgs.scrollTop = msgs.scrollHeight;

    try {
      let token = getToken();
      let res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ message: text, history: history.slice(-6) }),
      });
      // Token may have rotated — refresh once on 401
      if (res.status === 401) {
        token = await refreshToken();
        if (token) {
          res = await fetch('/api/ai/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ message: text, history: history.slice(-6) }),
          });
        }
      }
      const data = await res.json().catch(() => ({}));
      typing.remove();
      if (res.ok && data.reply) {
        addMsg(data.reply, 'bot');
        history.push({ role: 'assistant', content: data.reply });
      } else {
        addMsg(data.error || 'Something went wrong. Please try again.', 'err');
      }
    } catch (_) {
      typing.remove();
      addMsg('Network error — please try again.', 'err');
    }
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
})();
