import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Image } from "antd";
import { request } from "./api";
import { useAppMessage } from "./MessageProvider";

const messagesPath = "/api/chat/messages";
const imagesPath = "/api/chat/images";
const imageTypes = ["image/png", "image/jpeg", "image/webp"];
const imageLimit = 5 * 1024 * 1024;
const imagesPerMessage = 9;
const draftImageSelector = "[data-chat-draft-image]";
const handshakeTimeout = 5000;
const messageLimit = 500;
const timestamp = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
});
const connectionLabels = {
  connecting: "正在连接",
  connected: "实时连接",
  retrying: "正在重连",
};

function mergeMessages(current, incoming) {
  const messages = new Map(current.map((message) => [message.id, message]));
  incoming.forEach((message) => messages.set(message.id, message));
  return Array.from(messages.values()).sort(
    (left, right) => left.id - right.id,
  );
}

async function uploadImage(file, options, onProgress) {
  const { uploadId, chunkBytes } = await request(`${imagesPath}/start`, {
    ...options,
    data: { size: file.size, contentType: file.type },
  });
  const total = Math.ceil(file.size / chunkBytes);
  let next = 0;
  let completed = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < total) {
      const index = next++;
      const offset = index * chunkBytes;
      const chunk = file.slice(offset, offset + chunkBytes, "application/octet-stream");
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            await request(`${imagesPath}/chunk?uploadId=${uploadId}&index=${index}`, {
              ...options,
              file: chunk,
            });
            break;
          } catch (error) {
            if (options.signal.aborted || attempt === 2 || (error.status && error.status < 500)) throw error;
          }
        }
        if (!failed && !options.signal.aborted) {
          completed += 1;
          onProgress(Math.round((completed / total) * 100));
        }
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(total, 6) }, worker));
  return uploadId;
}

function ChatImage({ image }) {
  const scale = Math.min(1, 320 / image.width, 224 / image.height);
  return (
    <Image
      src={image.url}
      alt="聊天图片"
      aria-label="预览图片"
      width={Math.max(1, Math.round(image.width * scale))}
      height={Math.max(1, Math.round(image.height * scale))}
      loading="lazy"
      classNames={{ root: "admin-chat-image" }}
      styles={{ root: { height: "auto" }, image: { height: "auto" } }}
    />
  );
}

function messageContent(text, images) {
  if (!images.length) return text;
  const characters = Array.from(text);
  let previous = 0;
  return (
    <Image.PreviewGroup
      items={images.map(({ url }) => url)}
      preview={{ getContainer: "#root", alt: "聊天图片大图" }}
      classNames={{ popup: { root: "admin-chat-image-preview" } }}
    >
      {images.map((image) => {
        const position = image.position ?? 0;
        const before = characters.slice(previous, position).join("");
        previous = position;
        return (
          <Fragment key={image.url}>
            {before}
            <ChatImage image={image} />
            {image.position == null && text && "\n"}
          </Fragment>
        );
      })}
      {characters.slice(previous).join("")}
    </Image.PreviewGroup>
  );
}

function draftAttachments(editor, files) {
  const range = document.createRange();
  return Array.from(editor.querySelectorAll(draftImageSelector), (node) => {
    range.selectNodeContents(editor);
    range.setEndBefore(node);
    return { entry: files.get(node), position: Array.from(range.toString()).length };
  }).filter(({ entry }) => entry);
}

function editorRange(editor, savedRange) {
  const selection = window.getSelection();
  if (selection.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    return selection.getRangeAt(0);
  }
  if (savedRange && editor.contains(savedRange.commonAncestorContainer)) return savedRange;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  return range;
}

export default function AdminChat({ csrf, onSessionExpired }) {
  const feedback = useAppMessage();
  const [messages, setMessages] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [connection, setConnection] = useState("connecting");
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [hasImage, setHasImage] = useState(false);
  const [progress, setProgress] = useState(null);
  const [sending, setSending] = useState(false);
  const controller = useRef(null);
  const composer = useRef(null);
  const imagePicker = useRef(null);
  const draftImages = useRef(new WeakMap());
  const savedCaret = useRef(null);
  const log = useRef(null);
  const followsLatest = useRef(true);
  const historyScrollHeight = useRef(null);
  const sendAttempt = useRef(null);

  useEffect(() => {
    composer.current.querySelectorAll(".admin-chat-draft-remove").forEach((button) => {
      button.disabled = sending;
    });
  }, [sending]);

  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    const { signal } = active;
    let latest = null;
    let socket;
    let handshakeTimer;
    let reconnectTimer;
    let reconnectDelay = 1000;

    function receivePage(page) {
      const initial = latest === null;
      const incoming = page.messages;
      if (initial) {
        setHasOlder(page.hasMore);
        setLoaded(true);
      }
      if (incoming.length)
        setMessages((current) => mergeMessages(current, incoming));
      // A POST can arrive before earlier messages. Only move the cursor for received pages.
      latest = Math.max(latest ?? 0, incoming[incoming.length - 1]?.id ?? 0);
    }

    // History loads once over HTTP; every later update comes from the WebSocket.
    async function loadHistory() {
      try {
        const page = await request(messagesPath, { signal });
        if (!signal.aborted) receivePage(page);
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else feedback.error(error.message);
      }
    }

    function reconnect(event) {
      clearTimeout(handshakeTimer);
      if (socket) socket.onmessage = null;
      if (signal.aborted) return;
      if (event?.code === 1008) {
        onSessionExpired();
        return;
      }
      setConnection("retrying");
      reconnectTimer = setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    }

    function connect() {
      const url = new URL("/api/chat/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      if (latest !== null) url.searchParams.set("after", latest);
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
        reconnectDelay = 1000;
        receivePage(page);
        setConnection("connected");
      };
    }

    loadHistory();
    connect();
    return () => {
      active.abort();
      clearTimeout(handshakeTimer);
      clearTimeout(reconnectTimer);
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.close();
      }
    };
  }, [feedback, onSessionExpired]);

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
    try {
      const page = await request(`${messagesPath}?before=${messages[0].id}`, {
        signal,
      });
      if (signal.aborted) return;
      if (page.messages.length) {
        historyScrollHeight.current = log.current.scrollHeight;
        setMessages((current) => mergeMessages(current, page.messages));
      }
      setHasOlder(page.hasMore);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) onSessionExpired();
      else feedback.error(error.message);
    } finally {
      if (!signal.aborted) setLoadingOlder(false);
    }
  }

  function syncDraft() {
    const editor = composer.current;
    setDraft(editor.textContent);
    setHasImage(Array.from(editor.querySelectorAll(draftImageSelector)).some(
      (node) => draftImages.current.has(node),
    ));
  }

  function rememberCaret(event) {
    savedCaret.current = editorRange(event.currentTarget, savedCaret.current).cloneRange();
  }

  function insertDraftNode(node) {
    const editor = composer.current;
    const range = editorRange(editor, savedCaret.current);
    editor.focus();
    range.deleteContents();
    const last = node.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? node.lastChild : node;
    range.insertNode(node);
    range.setStartAfter(last);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    savedCaret.current = range.cloneRange();
    syncDraft();
  }

  function removeImage(node) {
    node.remove();
    syncDraft();
    composer.current.focus();
  }

  function selectImages(files) {
    if (!files.length || sending) return;
    if (files.some((file) => !imageTypes.includes(file.type))) {
      feedback.error("请选择 PNG、JPG 或 WebP 图片");
      return;
    }
    if (files.some((file) => !file.size || file.size > imageLimit)) {
      feedback.error("请选择非空且不超过 5 MB 的图片");
      return;
    }
    if (composer.current.querySelectorAll(draftImageSelector).length + files.length > imagesPerMessage) {
      feedback.error(`每条消息最多发送 ${imagesPerMessage} 张图片`);
      return;
    }
    const fragment = document.createDocumentFragment();
    files.forEach((file) => {
      const image = document.createElement("img");
      image.className = "admin-chat-draft-image";
      image.alt = "待发送图片预览";
      image.title = file.name || "剪贴板图片";
      image.draggable = false;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "admin-chat-draft-remove";
      button.setAttribute("aria-label", `移除图片 ${image.title}`);
      const node = document.createElement("span");
      node.className = "admin-chat-draft-attachment";
      node.setAttribute("contenteditable", "false");
      node.setAttribute("data-chat-draft-image", "");
      node.append(image, button);
      draftImages.current.set(node, { file });
      fragment.append(node);
      const reader = new FileReader();
      reader.onload = () => { image.src = reader.result; };
      reader.onerror = () => {
        if (composer.current?.contains(node)) {
          removeImage(node);
          feedback.error("无法读取图片，请重新选择");
        }
      };
      reader.readAsDataURL(file);
    });
    insertDraftNode(fragment);
  }

  function pasteDraft(event) {
    event.preventDefault();
    if (sending) return;
    const { files, items } = event.clipboardData;
    const imageFiles = Array.from(files ?? []).filter((file) => file.type.startsWith("image/"));
    const images = imageFiles.length ? imageFiles : Array.from(items ?? [])
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (images.length) {
      selectImages(images);
      return;
    }
    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (text) insertDraftNode(document.createTextNode(text));
  }

  async function send(event) {
    event.preventDefault();
    const editor = composer.current;
    const attachments = draftAttachments(editor, draftImages.current);
    const text = attachments.length ? editor.textContent : editor.textContent.trim();
    if ((!text && !attachments.length) || sending) return;
    if (Array.from(text).length > messageLimit) return;
    const { signal } = controller.current;
    setSending(true);
    try {
      const previous = sendAttempt.current;
      if (!previous || previous.text !== text || previous.attachments.length !== attachments.length
          || attachments.some(({ entry, position }, index) =>
            entry !== previous.attachments[index].entry || position !== previous.attachments[index].position,
          )) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const clientId = Array.from(bytes, (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        sendAttempt.current = { text, clientId, attachments };
      }
      if (attachments.some(({ entry }) => !entry.uploadId)) {
        const total = attachments.reduce((sum, { entry }) => sum + entry.file.size, 0);
        let uploaded = attachments.reduce((sum, { entry }) => sum + (entry.uploadId ? entry.file.size : 0), 0);
        setProgress(Math.round(uploaded / total * 100));
        for (const { entry } of attachments) {
          if (entry.uploadId) continue;
          const uploadedBefore = uploaded;
          entry.uploadId = await uploadImage(entry.file, { csrf, signal }, (percent) => {
            setProgress(Math.round((uploadedBefore + entry.file.size * percent / 100) / total * 100));
          });
          uploaded += entry.file.size;
        }
        setProgress(null);
      }
      const message = await request(messagesPath, {
        data: {
          text, clientId: sendAttempt.current.clientId,
          ...(attachments.length ? {
            attachments: attachments.map(({ entry, position }) => ({ uploadId: entry.uploadId, position })),
          } : {}),
        },
        csrf,
        signal,
      });
      if (signal.aborted) return;
      sendAttempt.current = null;
      followsLatest.current = true;
      setMessages((current) => mergeMessages(current, [message]));
      editor.replaceChildren();
      draftImages.current = new WeakMap();
      savedCaret.current = null;
      syncDraft();
      editor.focus();
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 409) {
        attachments.forEach(({ entry }) => { delete entry.uploadId; });
      }
      if (error.status === 401) onSessionExpired();
      else feedback.error(error.message);
    } finally {
      if (!signal.aborted) {
        setSending(false);
        setProgress(null);
      }
    }
  }

  const characterCount = Array.from(draft).length;
  const overLimit = characterCount > messageLimit;

  return (
    <section className="ui-panel admin-chat" aria-labelledby="chat-title">
      <header className="admin-chat-header">
        <h1 id="chat-title" className="ui-section-title">
          管理员聊天室
        </h1>
        <span
          role="status"
          className="admin-chat-connection"
          data-state={connection}
        >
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
          followsLatest.current =
            currentTarget.scrollHeight -
              currentTarget.scrollTop -
              currentTarget.clientHeight <
            48;
        }}
      >
        {hasOlder && (
          <div className="admin-chat-history">
            <button
              type="button"
              className="ui-button ui-button-secondary"
              onClick={loadOlder}
              disabled={loadingOlder}
            >
              {loadingOlder ? "正在加载…" : "加载更早消息"}
            </button>
          </div>
        )}
        {messages.length ? (
          <ol className="admin-chat-messages">
            {messages.map(({ id, sender, own, text, image, images, sentAt }) => {
              const sent = new Date(sentAt * 1000);
              return (
                <li
                  key={id}
                  className={`admin-chat-message${own ? " admin-chat-own-message" : ""}`}
                >
                  <div className="admin-chat-message-meta">
                    <span>{own ? "我" : sender}</span>
                    <time dateTime={sent.toISOString()}>
                      {timestamp.format(sent)}
                    </time>
                  </div>
                  <div className="admin-chat-message-body">
                    {messageContent(text, images ?? (image ? [image] : []))}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="admin-chat-empty">
            {loaded ? "暂无消息" : "正在读取消息…"}
          </p>
        )}
      </div>
      <form className="admin-chat-composer" onSubmit={send}>
        <div className="admin-chat-compose-box">
          <div
            className="admin-chat-input"
            ref={composer}
            role="textbox"
            aria-label="消息"
            aria-multiline="true"
            aria-placeholder="给其他管理员留言"
            aria-describedby="chat-paste-hint chat-shortcuts"
            aria-readonly={sending}
            aria-invalid={overLimit}
            data-placeholder="给其他管理员留言"
            data-empty={!draft && !hasImage}
            contentEditable={!sending}
            tabIndex={0}
            onInput={syncDraft}
            onSelect={rememberCaret}
            onBlur={rememberCaret}
            onPaste={pasteDraft}
            onDrop={(event) => event.preventDefault()}
            onClick={(event) => {
              const button = event.target.closest(".admin-chat-draft-remove");
              if (button && !sending) removeImage(button.closest(draftImageSelector));
            }}
            onKeyDown={(event) => {
              if (sending || event.target.closest("button") || event.key !== "Enter"
                  || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.shiftKey) {
                event.preventDefault();
                insertDraftNode(document.createTextNode("\n"));
              } else {
                send(event);
              }
            }}
          />
          <input
            type="file"
            aria-label="图片文件"
            accept={imageTypes.join(",")}
            multiple
            ref={imagePicker}
            disabled={sending}
            hidden
            onChange={(event) => {
              selectImages(Array.from(event.target.files));
              event.target.value = "";
            }}
          />
          <div className="admin-chat-actions">
            <div className="admin-chat-tools">
              <button
                className="admin-chat-tool"
                type="button"
                disabled={sending}
                onClick={() => imagePicker.current.click()}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <circle cx="9" cy="9" r="1.4" />
                  <path d="m4 17 4-4 3 3 4-5 5 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                选择图片
              </button>
              <span className="admin-chat-paste-hint" aria-hidden="true">可粘贴截图</span>
              <span className="sr-only" id="chat-paste-hint">可在输入区直接粘贴截图</span>
            </div>
            <div className="admin-chat-submit">
              <span className="sr-only" id="chat-shortcuts">Enter 发送 · Shift + Enter 换行</span>
              {characterCount > 0 && (
                <span className={overLimit ? "admin-chat-over-limit" : undefined}>
                  {characterCount} / {messageLimit}
                </span>
              )}
              <button
                className="ui-button ui-button-primary admin-chat-send"
                type="submit"
                title="Enter 发送 · Shift + Enter 换行"
                disabled={(!draft.trim() && !hasImage) || sending || overLimit}
              >
                {progress !== null ? `上传 ${progress}%` : sending ? "发送中…" : "发送"}
              </button>
            </div>
          </div>
        </div>
      </form>
    </section>
  );
}
