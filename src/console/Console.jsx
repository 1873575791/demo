import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { request } from "./api";

const MarkdownViewer = lazy(() => import("./MarkdownViewer"));

const date = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
const formatDate = (seconds) =>
  seconds ? date.format(new Date(seconds * 1000)) : "尚无记录";
const primary =
  "inline-flex min-h-[48px] items-center justify-center rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white transition hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-wait disabled:opacity-50";
const secondary =
  "inline-flex min-h-[48px] items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-700 transition hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50";
const input =
  "min-h-[50px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100";

function Mark() {
  return (
    <img
      src="/static/brand/zml-symbol-v1.png"
      alt=""
      aria-hidden="true"
      width="64"
      height="64"
      className="h-16 w-16 object-contain"
    />
  );
}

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
    <section
      className="mx-auto w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/40 sm:p-9"
      aria-labelledby="login-title"
    >
      <span className="mb-6 block h-16 w-16">
        <Mark />
      </span>
      <h1
        id="login-title"
        className="text-2xl font-bold tracking-tight text-slate-950"
      >
        登录订阅管理台
      </h1>
      <p className="mt-3 text-base leading-7 text-slate-500">
        管理你的 zml-proxy 订阅，随时复制或重置链接。
      </p>
      <form onSubmit={submit} className="mt-8 space-y-5">
        <div>
          <label
            htmlFor="username"
            className="mb-2 block text-sm font-semibold text-slate-700"
          >
            管理员账号
          </label>
          <input
            id="username"
            name="username"
            autoComplete="username"
            defaultValue="18735755791"
            readOnly
            className={`${input} bg-slate-50`}
          />
        </div>
        <div>
          <label
            htmlFor="password"
            className="mb-2 block text-sm font-semibold text-slate-700"
          >
            登录密码
          </label>
          <div className="relative">
            <input
              id="password"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              required
              maxLength={256}
              className={`${input} pr-20`}
            />
            <button
              type="button"
              onClick={() => setVisible(!visible)}
              aria-pressed={visible}
              className="absolute inset-y-0 right-1 px-4 text-sm font-semibold text-indigo-600"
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
      <p className="mt-6 text-sm leading-6 text-slate-400">
        仅限管理员访问。请在自己的设备上使用。
      </p>
    </section>
  );
}

function Dashboard({ session, setSession, notify }) {
  const [revealed, setRevealed] = useState(false);
  const [pending, setPending] = useState(null);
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
  async function action(kind) {
    if (pending) return;
    setPending(kind);
    setResetError("");
    notify(null);
    try {
      const value = await request(`/api/${kind}`, {
        data: kind === "reset" ? { confirm: true } : {},
        csrf: session.csrf,
      });
      if (kind === "reset") {
        setSession(value);
        setRevealed(false);
        dialog.current.close();
        notify({ text: "订阅链接已重置，请将新链接更新到 Clash Verge。" });
      } else {
        setSession(null);
        notify({ text: "已退出登录。" });
      }
    } catch (error) {
      if (error.status === 401) {
        setSession(null);
        notify({ text: "登录已过期，请重新登录。", error: true });
      } else if (kind === "reset") setResetError(error.message);
      else notify({ text: error.message, error: true });
    } finally {
      setPending(null);
    }
  }
  return (
    <div className="mx-auto w-full max-w-5xl">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-indigo-600">私人订阅管理</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
            你的连接，由你掌握
          </h1>
          <p className="mt-3 text-base text-slate-500">
            复制订阅即可导入 Clash Verge，配置随订阅同步。
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(pending)}
          onClick={() => action("logout")}
          className={secondary}
        >
          退出登录
        </button>
      </div>
      <section
        className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
        aria-labelledby="subscription-title"
      >
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h2
            id="subscription-title"
            className="text-xl font-bold text-slate-900"
          >
            专属订阅链接
          </h2>
          <span className="rounded-lg bg-indigo-50 px-3 py-1.5 text-sm font-semibold text-indigo-700">
            zml-proxy · Clash
          </span>
        </div>
        <label
          htmlFor="subscription-url"
          className="mb-2 block text-sm font-medium text-slate-600"
        >
          请妥善保管此链接，持有链接即可获取节点配置
        </label>
        <div className="relative">
          <input
            id="subscription-url"
            ref={link}
            readOnly
            autoComplete="off"
            type={revealed ? "text" : "password"}
            value={session.subscriptionUrl}
            className={`${input} pr-20 font-mono text-sm`}
          />
          <button
            type="button"
            aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}
            className="absolute inset-y-0 right-1 px-4 text-sm font-semibold text-indigo-600"
          >
            {revealed ? "隐藏" : "显示"}
          </button>
        </div>
        <div className="mt-5 grid gap-3 sm:flex">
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
        <div className="mt-7 flex flex-wrap gap-x-8 gap-y-2 border-t border-slate-100 pt-5 text-sm text-slate-500">
          <span>
            当前版本{" "}
            <strong className="ml-2 text-slate-800">v{session.version}</strong>
          </span>
          <span>
            最近重置{" "}
            <strong className="ml-2 font-medium text-slate-800">
              {formatDate(session.updatedAt)}
            </strong>
          </span>
        </div>
      </section>
      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8">
          <h2 className="text-lg font-bold text-slate-900">美国 · 硅谷</h2>
          <p className="mt-2 break-all text-base text-slate-500">
            {session.server}
          </p>
          <dl className="mt-6 space-y-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">配置拉取</dt>
              <dd className="font-medium text-slate-800">
                {session.downloads} 次
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-3">
              <dt className="text-slate-500">最近拉取</dt>
              <dd className="font-medium text-slate-800">
                {formatDate(session.lastDownload)}
              </dd>
            </div>
          </dl>
        </section>
        <section className="rounded-3xl border border-slate-200 bg-slate-900 p-6 text-white sm:p-8">
          <h2 className="text-lg font-bold">在 Clash Verge 中使用</h2>
          <ol className="mt-5 list-inside list-decimal space-y-3 text-base text-slate-200">
            <li>复制上方订阅链接</li>
            <li>在「订阅」中粘贴链接并导入</li>
            <li>启用 zml-proxy，开启系统代理</li>
          </ol>
          <p className="mt-5 text-sm leading-6 text-slate-400">
            已有订阅可直接更新，无需手动编写配置。
          </p>
        </section>
      </div>
      <dialog
        ref={dialog}
        aria-labelledby="reset-title"
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        className="w-[calc(100%_-_2rem)] max-w-md rounded-3xl p-6 shadow-2xl backdrop:bg-slate-950/50 sm:p-8"
      >
        <h2 id="reset-title" className="text-xl font-bold text-slate-900">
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
            onClick={() => action("reset")}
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
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex min-h-[80px] max-w-6xl items-center justify-between gap-3 px-5 sm:px-8">
          <img
            src="/static/brand/zml-symbol-v1.png"
            alt="zml-proxy"
            width="64"
            height="64"
            className="h-16 w-16 shrink-0 object-contain"
          />
          {session ? (
            <nav
              aria-label="平台导航"
              className="flex flex-wrap justify-end gap-2"
            >
              {[
                { to: "/subscription", label: "订阅管理" },
                { to: "/markdown", label: "Markdown 预览" },
              ].map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `inline-flex min-h-[44px] items-center rounded-xl px-3 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 ${isActive ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-50"}`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
          ) : (
            <span className="text-sm text-slate-500">订阅管理台</span>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-10 sm:px-8 sm:py-16">
        {notice ? (
          <p
            role={notice.error ? "alert" : "status"}
            className={`mx-auto mb-6 max-w-5xl rounded-xl border px-4 py-3 text-base ${notice.error ? "border-red-200 bg-red-50 text-red-700" : "border-indigo-200 bg-indigo-50 text-indigo-700"}`}
          >
            {notice.text}
          </p>
        ) : null}
        {failure ? (
          <div className="text-center">
            <p className="mb-5 text-base text-slate-600">
              暂时无法连接管理服务
            </p>
            <button
              type="button"
              className={secondary}
              onClick={() => window.location.reload()}
            >
              重新连接
            </button>
          </div>
        ) : session === undefined ? (
          <p
            role="status"
            className="py-16 text-center text-base text-slate-500"
          >
            正在连接管理台…
          </p>
        ) : session && isMarkdown ? (
          <Suspense
            fallback={
              <p role="status" className="py-16 text-center text-slate-500">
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
          />
        ) : (
          <Login onLogin={setSession} notify={notify} />
        )}
      </main>
      <footer className="px-5 pb-8 text-center text-sm text-slate-400">
        zml-proxy · 私人连接管理
      </footer>
    </div>
  );
}
