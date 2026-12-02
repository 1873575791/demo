import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import Brand from "../Brand";
import { request } from "./api";
import SubscriptionUsage from "./SubscriptionUsage";

const MarkdownViewer = lazy(() => import("./MarkdownViewer"));

const date = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
const formatDate = (seconds) =>
  seconds ? date.format(new Date(seconds * 1000)) : "尚无记录";
const primary = "ui-button ui-button-primary";
const secondary = "ui-button ui-button-secondary";

export function Login({ onLogin, notify }) {
  const [pending, setPending] = useState(false);
  const [visible, setVisible] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setPending(true);
    notify(null);
    try {
      const session = await request("/api/session", {
        data: {
          username: values.get("username"),
          password: values.get("password"),
        },
      });
      form.reset();
      onLogin(session);
    } catch (error) {
      notify({ text: error.message, error: true });
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="login-layout ui-panel" aria-labelledby="login-title">
      <div className="login-art" aria-hidden="true">
        <img
          src="/static/brand/console-ribbon.jpg"
          alt=""
          width="880"
          height="1320"
        />
      </div>
      <div className="login-content">
        <h1 id="login-title" className="ui-title">
          登录订阅管理台
        </h1>
        <p className="ui-description">使用管理员手机号和密码登录，管理你的私人订阅。</p>
        <form onSubmit={submit} className="mt-8 space-y-5">
          <div>
            <label htmlFor="username" className="ui-label">
              管理员账号
            </label>
            <input
              id="username"
              name="username"
              autoComplete="username"
              defaultValue="18735755791"
              required
              inputMode="numeric"
              pattern="[0-9]{11}"
              maxLength={11}
              className="ui-input ui-input-muted"
            />
          </div>
          <div>
            <label htmlFor="password" className="ui-label">
              登录密码
            </label>
            <div className="ui-input-group">
              <input
                id="password"
                name="password"
                type={visible ? "text" : "password"}
                autoComplete="current-password"
                required
                maxLength={256}
                className="ui-input"
              />
              <button
                type="button"
                onClick={() => setVisible(!visible)}
                aria-pressed={visible}
                className="ui-input-action"
              >
                {visible ? "隐藏" : "显示"}
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={pending}
            className={`${primary} w-full`}
          >
            {pending ? "正在登录…" : "登录管理台"}
          </button>
        </form>
      </div>
    </section>
  );
}

function Dashboard({ session, setSession, notify, pending, setPending }) {
  const [revealed, setRevealed] = useState(false);
  const [resetError, setResetError] = useState("");
  const dialog = useRef(null);
  const link = useRef(null);
  const [selectLink, setSelectLink] = useState(false);
  useEffect(() => {
    if (selectLink) {
      link.current?.focus();
      link.current?.select();
      setSelectLink(false);
    }
  }, [selectLink]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(session.subscriptionUrl);
      notify({ text: "订阅链接已复制。" });
    } catch {
      setRevealed(true);
      setSelectLink(true);
      notify({ text: "请复制已选中的订阅链接。" });
    }
  }
  async function resetSubscription() {
    if (pending) return;
    setPending("reset");
    setResetError("");
    notify(null);
    try {
      const value = await request("/api/reset", {
        data: { confirm: true },
        csrf: session.csrf,
      });
      setSession(value);
      setRevealed(false);
      dialog.current?.close();
      notify({ text: "订阅链接已重置，请将新链接更新到 Clash Verge。" });
    } catch (error) {
      if (error.status === 401) {
        setSession(null);
        notify({ text: "登录已过期，请重新登录。", error: true });
      } else setResetError(error.message);
    } finally {
      setPending(null);
    }
  }
  return (
    <div className="dashboard">
      <div className="ui-page-heading">
        <h1 className="ui-title">订阅管理</h1>
        <p className="ui-description">
          复制订阅链接，在 Clash Verge 中导入配置。
        </p>
      </div>
      <div className="dashboard-grid">
        <section
          className="ui-panel subscription-panel"
          aria-labelledby="subscription-title"
        >
          <div className="subscription-content">
            <h2 id="subscription-title" className="ui-section-title">
              专属订阅链接
            </h2>
            <p id="subscription-hint" className="subscription-hint">
              持有链接即可获取节点配置，请妥善保管。
            </p>
            <div className="ui-input-group">
              <input
                id="subscription-url"
                ref={link}
                readOnly
                autoComplete="off"
                type={revealed ? "text" : "password"}
                value={session.subscriptionUrl}
                aria-label="专属订阅链接"
                aria-describedby="subscription-hint"
                className="ui-input subscription-input font-mono"
              />
              <button
                type="button"
                aria-pressed={revealed}
                onClick={() => setRevealed(!revealed)}
                className="ui-input-action"
              >
                {revealed ? "隐藏" : "显示"}
              </button>
            </div>
            <div className="subscription-actions">
              <button
                type="button"
                onClick={copy}
                disabled={Boolean(pending)}
                className={primary}
              >
                复制订阅链接
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetError("");
                  dialog.current.showModal();
                }}
                disabled={Boolean(pending)}
                className={secondary}
              >
                重置订阅链接
              </button>
            </div>
          </div>
        </section>
        <section
          className="ui-panel dashboard-details"
          aria-labelledby="details-title"
        >
          <h2 id="details-title" className="ui-section-title">
            订阅详情
          </h2>
          <dl className="details-list">
            <div>
              <dt>服务端</dt>
              <dd>{session.server}</dd>
            </div>
            <div>
              <dt>当前版本</dt>
              <dd>v{session.version}</dd>
            </div>
            <div>
              <dt>配置拉取</dt>
              <dd>{session.downloads} 次</dd>
            </div>
            <div>
              <dt>最近拉取</dt>
              <dd>{formatDate(session.lastDownload)}</dd>
            </div>
            <div>
              <dt>最近重置</dt>
              <dd>{formatDate(session.updatedAt)}</dd>
            </div>
          </dl>
        </section>
      </div>
      <SubscriptionUsage />
      <section
        className="ui-panel dashboard-guide"
        aria-labelledby="guide-title"
      >
        <h2 id="guide-title" className="ui-section-title">
          在 Clash Verge 中使用
        </h2>
        <ol className="guide-steps">
          <li>
            <strong>复制链接</strong>
            <span>点击上方的「复制订阅链接」。</span>
          </li>
          <li>
            <strong>导入订阅</strong>
            <span>打开 Clash Verge 的「订阅」，粘贴链接并导入。</span>
          </li>
          <li>
            <strong>开启代理</strong>
            <span>选中 zml-proxy 配置，开启系统代理。</span>
          </li>
        </ol>
      </section>
      <dialog
        ref={dialog}
        aria-labelledby="reset-title"
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        className="ui-panel confirm-dialog"
      >
        <h2 id="reset-title" className="ui-section-title">
          重置订阅链接？
        </h2>
        <p className="mt-4 text-base leading-7 text-slate-600">
          旧链接会立即失效。重置后，请在 Clash Verge
          中换成新链接。已下载的节点配置仍然有效。
        </p>
        {resetError ? (
          <p role="alert" className="mt-4 text-sm text-red-600">
            {resetError}
          </p>
        ) : null}
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => dialog.current.close()}
            disabled={Boolean(pending)}
            className={secondary}
          >
            保留当前链接
          </button>
          <button
            type="button"
            onClick={resetSubscription}
            disabled={Boolean(pending)}
            className={primary}
          >
            {pending === "reset" ? "正在重置…" : "确认重置"}
          </button>
        </div>
      </dialog>
    </div>
  );
}

export default function Console() {
  const [session, setSession] = useState(undefined);
  const [pending, setPending] = useState(null);
  const [notice, notify] = useState(null);
  const [failure, setFailure] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const isMarkdown = location.pathname === "/markdown";
  useEffect(() => {
    const controller = new AbortController();
    request("/api/state", { signal: controller.signal })
      .then(setSession)
      .catch((error) => {
        if (error.name === "AbortError") return;
        if (error.status === 401) setSession(null);
        else {
          setFailure(true);
          notify({ text: error.message, error: true });
        }
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (session === undefined) return;
    if (!session && location.pathname !== "/login") {
      navigate("/login", { replace: true, state: { from: location.pathname } });
    } else if (
      session &&
      (location.pathname === "/" || location.pathname === "/login")
    ) {
      navigate(
        location.state?.from === "/markdown" ? "/markdown" : "/subscription",
        { replace: true },
      );
    }
  }, [session, location.pathname, location.state, navigate]);

  async function logout() {
    if (pending) return;
    setPending("logout");
    notify(null);
    try {
      await request("/api/logout", { data: {}, csrf: session.csrf });
      setSession(null);
      notify({ text: "已退出登录。" });
    } catch (error) {
      if (error.status === 401) {
        setSession(null);
        notify({ text: "登录已过期，请重新登录。", error: true });
      } else notify({ text: error.message, error: true });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="site-shell">
      <header className="site-header">
        <div
          className={`ui-container site-header-inner${session ? " site-header-signed-in" : ""}`}
        >
          <Brand />
          {session ? (
            <nav aria-label="平台导航" className="site-navigation">
              <div className="site-tabs">
                {[
                  { to: "/subscription", label: "订阅管理" },
                  { to: "/markdown", label: "Markdown 预览" },
                ].map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className="site-tab"
                    onClick={() => notify(null)}
                  >
                    {item.label}
                  </NavLink>
                ))}
              </div>
              <button
                type="button"
                disabled={Boolean(pending)}
                onClick={logout}
                className={`${secondary} site-logout`}
              >
                退出登录
              </button>
            </nav>
          ) : null}
        </div>
      </header>
      <main
        className={`ui-container site-main${session === null ? " site-main-login" : ""}`}
      >
        {notice ? (
          <p
            role={notice.error ? "alert" : "status"}
            className={`ui-notice${notice.error ? " ui-notice-error" : ""}`}
          >
            {notice.text}
          </p>
        ) : null}
        {failure ? (
          <div className="ui-panel ui-state">
            <h1 className="ui-section-title">暂时无法连接管理服务</h1>
            <button
              type="button"
              className={`${secondary} mt-5`}
              onClick={() => window.location.reload()}
            >
              重新连接
            </button>
          </div>
        ) : session === undefined ? (
          <p role="status" className="ui-panel ui-state">
            正在连接管理台…
          </p>
        ) : session && isMarkdown ? (
          <Suspense
            fallback={
              <p role="status" className="ui-panel ui-state">
                正在载入 Markdown 预览…
              </p>
            }
          >
            <MarkdownViewer />
          </Suspense>
        ) : session ? (
          <Dashboard
            session={session}
            setSession={setSession}
            notify={notify}
            pending={pending}
            setPending={setPending}
          />
        ) : (
          <Login onLogin={setSession} notify={notify} />
        )}
      </main>
      <footer className="ui-container site-footer">
        <span>zml-proxy</span>
        <Link to="/examples">
          查看示例 <span aria-hidden="true">↗</span>
        </Link>
      </footer>
    </div>
  );
}
