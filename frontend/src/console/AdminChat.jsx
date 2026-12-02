import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { request } from "./api";

const messagesPath = "/api/chat/messages";
const pollInterval = 2000;
const handshakeTimeout = 5000;
const messageLimit = 500;
const timestamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const connectionLabels = {
  connecting: "正在连接",
  connected: "实时连接",
  fallback: "备用同步",
  retrying: "正在重连",
};

function mergeMessages(current, incoming) {
  const messages = new Map(current.map((message) => [message.id, message]));
  incoming.forEach((message) => messages.set(message.id, message));
  return Array.from(messages.values()).sort((left, right) => left.id - right.id);
}

export default function AdminChat({ csrf, onSessionExpired }) {
  const [messages, setMessages] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [connection, setConnection] = useState("connecting");
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const controller = useRef(null);
  const composer = useRef(null);
  const log = useRef(null);
  const followsLatest = useRef(true);
  const historyScrollHeight = useRef(null);
  const sendAttempt = useRef(null);

  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    const { signal } = active;
    let latest = null;
    let socket;
    let handshakeTimer;
    let reconnectTimer;
    let reconnectDelay = 1000;
    let fallback;
    let fallbackTimer;

    function receivePage(page) {
      const initial = latest === null;
      const incoming = page.messages;
      if (initial) {
        setHasOlder(page.hasMore);
        setLoaded(true);
      }
      if (incoming.length) setMessages((current) => mergeMessages(current, incoming));
      // A POST can arrive before earlier messages. Only move the cursor for received pages.
      latest = Math.max(latest ?? 0, incoming[incoming.length - 1]?.id ?? 0);
      return !initial && page.hasMore;
    }

    async function poll(pollSignal) {
      let delay = pollInterval;
      try {
        const page = await request(latest === null ? messagesPath : `${messagesPath}?after=${latest}`, { signal: pollSignal });
        if (pollSignal.aborted) return;
        if (receivePage(page)) delay = 0;
        setConnection("fallback");
      } catch (error) {
        if (pollSignal.aborted) return;
        if (error.status === 401) {
          onSessionExpired();
          return;
        }
        setConnection("retrying");
      }
      fallbackTimer = setTimeout(() => poll(pollSignal), delay);
    }

    function stopFallback() {
      fallback?.abort();
      fallback = null;
      clearTimeout(fallbackTimer);
    }

    function reconnect(event) {
      clearTimeout(handshakeTimer);
      if (socket) socket.onmessage = null;
      if (signal.aborted) return;
      if (event?.code === 1008) {
        stopFallback();
        onSessionExpired();
        return;
      }
      if (!fallback) {
        setConnection("retrying");
        fallback = new AbortController();
        poll(fallback.signal);
      }
      reconnectTimer = setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    }

    function connect() {
      const url = new URL("/api/chat/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const cursor = latest;
      if (cursor !== null) url.searchParams.set("after", cursor);
      try {
        socket = new WebSocket(url);
      } catch {
        reconnect();
        return;
      }
      handshakeTimer = setTimeout(() => socket.close(), handshakeTimeout);
      socket.onclose = reconnect;
      socket.onmessage = (event) => {
        if (signal.aborted) return;
        let page;
        try {
          page = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!Array.isArray(page?.messages)) return;
        clearTimeout(handshakeTimer);
        if (cursor === null && latest !== null && fallback) {
          // The fallback loaded history during this handshake. Resume from its cursor.
          socket.onclose = null;
          socket.onmessage = null;
          socket.close();
          connect();
          return;
        }
        stopFallback();
        reconnectDelay = 1000;
        receivePage(page);
        setConnection("connected");
      };
    }

    connect();
    return () => {
      active.abort();
      stopFallback();
      clearTimeout(handshakeTimer);
      clearTimeout(reconnectTimer);
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.close();
      }
    };
  }, [onSessionExpired]);

  useLayoutEffect(() => {
    const viewport = log.current;
    if (historyScrollHeight.current !== null) {
      viewport.scrollTop += viewport.scrollHeight - historyScrollHeight.current;
      historyScrollHeight.current = null;
    } else if (followsLatest.current) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [messages]);

  async function loadOlder() {
    if (loadingOlder || !hasOlder || !messages.length) return;
    const { signal } = controller.current;
    setLoadingOlder(true);
    setHistoryError("");
    try {
      const page = await request(`${messagesPath}?before=${messages[0].id}`, { signal });
      if (signal.aborted) return;
      if (page.messages.length) {
        historyScrollHeight.current = log.current.scrollHeight;
        setMessages((current) => mergeMessages(current, page.messages));
      }
      setHasOlder(page.hasMore);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) onSessionExpired();
      else setHistoryError(error.message);
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    const { signal } = controller.current;
    setSending(true);
    setSendError("");
    try {
      if (sendAttempt.current?.text !== text) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const clientId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
        sendAttempt.current = { text, clientId };
      }
      const message = await request(messagesPath, { data: sendAttempt.current, csrf, signal });
      if (signal.aborted) return;
      sendAttempt.current = null;
      followsLatest.current = true;
      setMessages((current) => mergeMessages(current, [message]));
      setDraft("");
      composer.current.focus();
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) onSessionExpired();
      else setSendError(error.message);
    } finally {
      if (!signal.aborted) setSending(false);
    }
  }

  return (
    <section className="ui-panel admin-chat" aria-labelledby="chat-title">
      <header className="admin-chat-header">
        <h1 id="chat-title" className="ui-section-title">管理员聊天室</h1>
        <span role="status" className="admin-chat-connection" data-state={connection}>
          {connectionLabels[connection]}
        </span>
      </header>
      <div
        className="admin-chat-log"
        role="log"
        aria-label="聊天消息"
        tabIndex={0}
        ref={log}
        onScroll={({ currentTarget }) => {
          followsLatest.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 48;
        }}
      >
        {hasOlder && (
          <div className="admin-chat-history">
            <button type="button" className="ui-button ui-button-secondary" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? "正在加载…" : "加载更早消息"}
            </button>
            {historyError && <p role="alert" className="admin-chat-error">{historyError}</p>}
          </div>
        )}
        {messages.length ? (
          <ol className="admin-chat-messages">
            {messages.map(({ id, sender, own, text, sentAt }) => {
              const sent = new Date(sentAt * 1000);
              return (
                <li key={id} className={`admin-chat-message${own ? " admin-chat-own-message" : ""}`}>
                  <div className="admin-chat-message-meta">
                    <span>{own ? "我" : sender}</span>
                    <time dateTime={sent.toISOString()}>{timestamp.format(sent)}</time>
                  </div>
                  <p>{text}</p>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="admin-chat-empty">{loaded ? "暂无消息" : "正在读取消息…"}</p>
        )}
      </div>
      <form className="admin-chat-composer" onSubmit={send}>
        <label className="ui-label" htmlFor="chat-message">消息</label>
        <textarea
          id="chat-message"
          className="ui-input"
          ref={composer}
          rows={2}
          maxLength={messageLimit}
          placeholder="给其他管理员留言"
          value={draft}
          readOnly={sending}
          onChange={(event) => setDraft(event.target.value)}
        />
        {sendError && <p role="alert" className="admin-chat-error">{sendError}</p>}
        <div className="admin-chat-actions">
          <span>{draft.length} / {messageLimit}</span>
          <button className="ui-button ui-button-primary" type="submit" disabled={!draft.trim() || sending}>
            {sending ? "发送中…" : "发送"}
          </button>
        </div>
      </form>
    </section>
  );
}
