import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  NavLink,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
} from "react-router-dom";
import Brand from "../Brand";
import { request } from "./api";
import { avatarTypes, prepareAvatar, uploadAvatarToOss } from "./avatar";
import AdminChat from "./AdminChat";
import { UserManagement } from "./Management";
import { useAppMessage, useDialogMessage } from "./MessageProvider";
import SubscriptionUsage from "./SubscriptionUsage";

const MarkdownViewer = lazy(() => import("./MarkdownViewer"));
const StudentManagement = lazy(() => import("./StudentManagement"));
const ClassroomPicker = lazy(() => import("./ClassroomPicker"));

const date = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
const formatDate = (seconds) =>
  seconds ? date.format(new Date(seconds * 1000)) : "尚无记录";
const primary = "ui-button ui-button-primary";
const secondary = "ui-button ui-button-secondary";
const adminTabs = [
  { to: "/subscription", label: "订阅管理", page: Dashboard },
  { to: "/picker", label: "课堂抽人", page: ClassroomPicker, teacher: true },
  {
    to: "/students",
    label: "学生管理",
    page: StudentManagement,
    teacher: true,
  },
  { to: "/users", label: "用户管理", page: UserManagement },
  { to: "/markdown", label: "Markdown 预览", page: MarkdownPage },
  { to: "/chat", label: "聊天室", page: AdminChat },
  { to: "/examples", label: "交互示例" },
];
const teachingTabs = adminTabs.filter(({ teacher }) => teacher);
export const legacyExamplePaths = ["imageList", "text3D", "regular"];
const legacyExamples = legacyExamplePaths.map(
  (path) => `/${path.toLowerCase()}`,
);

function ConsolePage({ page: Page }) {
  const session = useOutletContext();
  return (
    <Suspense
      fallback={
        <p role="status" className="ui-panel ui-state">
          正在加载页面…
        </p>
      }
    >
      <Page {...session} />
    </Suspense>
  );
}

export const consolePageRoutes = [
  ...adminTabs
    .filter(({ page }) => page)
    .map(({ to, page }) => ({
      path: to.slice(1),
      element: <ConsolePage page={page} />,
    })),
  // Legacy bookmarks from the attendance page land on the picker.
  { path: "attendance", element: <Navigate to="/picker" replace /> },
];

function MarkdownPage() {
  return (
    <Suspense
      fallback={
        <p role="status" className="ui-panel ui-state">
          正在载入 Markdown 预览…
        </p>
      }
    >
      <MarkdownViewer />
    </Suspense>
  );
}

function normalizePath(path) {
  return path.toLowerCase().replace(/\/+$/, "") || "/";
}

function canAccess(path, tabs) {
  return tabs.some(
    ({ to }) =>
      to === path ||
      (to === "/picker" && path === "/attendance") ||
      (to === "/examples" &&
        (path.startsWith("/examples/") || legacyExamples.includes(path))),
  );
}

export function Login({ onLogin }) {
  const message = useAppMessage();
  const [pending, setPending] = useState(false);
  const [visible, setVisible] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setPending(true);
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
      message.error(error.message);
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
          登录管理台
        </h1>
        <p className="ui-description">使用手机号和密码登录。</p>
        <form onSubmit={submit} className="mt-8 space-y-5">
          <div>
            <label htmlFor="username" className="ui-label">
              手机号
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

function Dashboard({ csrf, onSessionExpired, pending, setPending }) {
  const message = useAppMessage();
  const [subscription, setSubscription] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const dialog = useRef(null);
  const [dialogMessage, dialogMessageHolder] = useDialogMessage(dialog);
  const link = useRef(null);
  const [selectLink, setSelectLink] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request("/api/subscription", { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSubscription(value);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else {
          setLoadFailed(true);
          message.error(error.message);
        }
      });
    return () => controller.abort();
  }, [loadAttempt, message, onSessionExpired]);

  useEffect(() => {
    if (selectLink) {
      link.current?.focus();
      link.current?.select();
      setSelectLink(false);
    }
  }, [selectLink]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(subscription.subscriptionUrl);
      message.success("订阅链接已复制。");
    } catch {
      setRevealed(true);
      setSelectLink(true);
      message.info("请复制已选中的订阅链接。");
    }
  }
  async function resetSubscription() {
    if (pending) return;
    setPending("reset");
    dialogMessage.destroy();
    try {
      const value = await request("/api/reset", {
        data: { confirm: true },
        csrf,
      });
      setSubscription(value);
      setRevealed(false);
      dialog.current?.close();
      message.success("订阅链接已重置，请将新链接更新到 Clash Verge。");
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else dialogMessage.error(error.message);
    } finally {
      setPending(null);
    }
  }
  if (loadFailed) {
    return (
      <div className="ui-panel ui-state">
        <button
          type="button"
          className={secondary}
          onClick={() => {
            setLoadFailed(false);
            setLoadAttempt((attempt) => attempt + 1);
          }}
        >
          重新加载订阅
        </button>
      </div>
    );
  }
  if (!subscription) {
    return (
      <p role="status" className="ui-panel ui-state">
        正在加载订阅…
      </p>
    );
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
                value={subscription.subscriptionUrl}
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
                  dialogMessage.destroy();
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
              <dd>{subscription.server}</dd>
            </div>
            <div>
              <dt>当前版本</dt>
              <dd>v{subscription.version}</dd>
            </div>
            <div>
              <dt>配置拉取</dt>
              <dd>{subscription.downloads} 次</dd>
            </div>
            <div>
              <dt>最近拉取</dt>
              <dd>{formatDate(subscription.lastDownload)}</dd>
            </div>
            <div>
              <dt>最近重置</dt>
              <dd>{formatDate(subscription.updatedAt)}</dd>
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
        {dialogMessageHolder}
        <h2 id="reset-title" className="ui-section-title">
          重置订阅链接？
        </h2>
        <p className="mt-4 text-base leading-7 text-slate-600">
          旧链接会立即失效。重置后，请在 Clash Verge
          中换成新链接。已下载的节点配置仍然有效。
        </p>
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

function Avatar({ url }) {
  const [failedUrl, setFailedUrl] = useState(null);

  return url && url !== failedUrl ? (
    <img
      className="site-avatar site-avatar-image"
      src={url}
      alt=""
      onError={() => setFailedUrl(url)}
    />
  ) : (
    <span className="site-avatar" aria-hidden="true" />
  );
}

function AccountMenu({ profile, pending, onChangeAvatar, onLogout }) {
  const message = useAppMessage();
  const [open, setOpen] = useState(false);
  const account = useRef(null);
  const trigger = useRef(null);
  const fileInput = useRef(null);
  const panelId = useId();
  const { username } = profile;
  const roleName = profile.role === "teacher" ? "教师" : "管理员";
  const maskedPhone =
    typeof username === "string" && /^\d{11}$/.test(username)
      ? `${username.slice(0, 3)}****${username.slice(-4)}`
      : null;

  useEffect(() => {
    if (!open) return;

    function dismissOutside(event) {
      if (!account.current?.contains(event.target)) setOpen(false);
    }

    function dismissOnEscape(event) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setOpen(false);
      trigger.current?.focus();
    }

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  async function selectAvatar(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = "";
    if (!file) return;

    try {
      await onChangeAvatar(file);
      message.success("头像已更新。");
    } catch (error) {
      if (error.status !== 401) message.error(error.message);
    }
  }

  return (
    <div className="site-account" ref={account}>
      <button
        ref={trigger}
        type="button"
        className="site-account-trigger"
        aria-label={`${roleName}账号菜单`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <Avatar url={profile.avatarUrl} />
      </button>
      <div id={panelId} className="site-account-panel" hidden={!open}>
        <div className="site-account-profile">
          <Avatar url={profile.avatarUrl} />
          <div>
            <p className="site-account-name">{roleName}</p>
            {maskedPhone && <p className="site-admin-phone">{maskedPhone}</p>}
          </div>
          <input
            ref={fileInput}
            type="file"
            accept={avatarTypes.join(",")}
            aria-label="选择头像图片"
            onChange={selectAvatar}
            hidden
          />
          <button
            type="button"
            className="site-avatar-change"
            disabled={Boolean(pending)}
            onClick={() => fileInput.current?.click()}
          >
            {pending === "avatar" ? "上传中…" : "更换头像"}
          </button>
        </div>
        <button
          type="button"
          disabled={Boolean(pending)}
          onClick={onLogout}
          className="site-logout"
        >
          退出登录
        </button>
      </div>
    </div>
  );
}

export default function Console() {
  const message = useAppMessage();
  const [profile, setProfile] = useState(undefined);
  const [pending, setPending] = useState(null);
  const [failure, setFailure] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const path = normalizePath(location.pathname);
  const tabs = profile?.role === "admin" ? adminTabs : teachingTabs;
  const allowed = profile && canAccess(path, tabs);
  const onSessionExpired = useCallback(() => {
    setProfile(null);
    message.error({
      content: "登录已过期，请重新登录。",
      key: "session-expired",
    });
  }, [message]);

  useEffect(() => {
    const controller = new AbortController();
    request("/api/user", { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setProfile(value);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) setProfile(null);
        else {
          setFailure(true);
          message.error(error.message);
        }
      });
    return () => controller.abort();
  }, [message]);

  const csrf = profile?.csrf;
  useEffect(() => {
    if (!csrf) return;
    let controller;
    function refreshProfile() {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      request("/api/user", { signal: next.signal })
        .then((value) => {
          if (!next.signal.aborted)
            setProfile((current) => (current?.csrf === csrf ? value : current));
        })
        .catch((error) => {
          if (!next.signal.aborted && error.status === 401) onSessionExpired();
        });
    }
    window.addEventListener("focus", refreshProfile);
    const interval = window.setInterval(refreshProfile, 15_000);
    return () => {
      window.removeEventListener("focus", refreshProfile);
      window.clearInterval(interval);
      controller?.abort();
    };
  }, [csrf, profile?.role, onSessionExpired]);

  useEffect(() => {
    if (profile === undefined) return;
    if (!profile && path !== "/login") {
      navigate("/login", { replace: true, state: { from: location.pathname } });
    } else if (profile && !allowed) {
      const destination = path === "/login" ? location.state?.from : undefined;
      navigate(
        typeof destination === "string" &&
          canAccess(normalizePath(destination), tabs)
          ? destination
          : tabs[0].to,
        { replace: true },
      );
    }
  }, [
    allowed,
    profile,
    path,
    tabs,
    location.pathname,
    location.state,
    navigate,
  ]);

  function changeOwnRole(user) {
    setProfile((current) =>
      current?.username === user.username
        ? { ...current, role: user.role }
        : current,
    );
  }

  async function changeAvatar(file) {
    if (pending) return;
    setPending("avatar");
    try {
      const { avatarUpload, csrf } = profile;
      const updated =
        avatarUpload === "oss"
          ? await uploadAvatarToOss(
              await prepareAvatar(file, { oss: true }),
              csrf,
            )
          : await request("/api/user/avatar", {
              file: await prepareAvatar(file),
              csrf,
            });
      setProfile((current) =>
        current?.csrf === profile.csrf ? updated : current,
      );
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      throw error;
    } finally {
      setPending(null);
    }
  }

  async function logout() {
    if (pending) return;
    setPending("logout");
    try {
      await request("/api/logout", { data: {}, csrf: profile.csrf });
      setProfile(null);
      message.success("已退出登录。");
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else message.error(error.message);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="site-shell">
      <header className="site-header">
        <div
          className={`ui-container site-header-inner${profile ? " site-header-signed-in" : ""}`}
        >
          <Brand />
          {profile ? (
            <nav aria-label="平台导航" className="site-navigation">
              <div className="site-tabs">
                {tabs.map((item) => (
                  <NavLink key={item.to} to={item.to} className="site-tab">
                    {item.label}
                  </NavLink>
                ))}
              </div>
              <AccountMenu
                profile={profile}
                pending={pending}
                onChangeAvatar={changeAvatar}
                onLogout={logout}
              />
            </nav>
          ) : null}
        </div>
      </header>
      <main
        className={`ui-container site-main${profile === null ? " site-main-login" : ""}`}
      >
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
        ) : profile === undefined ? (
          <p role="status" className="ui-panel ui-state">
            正在连接管理台…
          </p>
        ) : profile === null ? (
          <Login onLogin={setProfile} />
        ) : allowed ? (
          <Outlet
            context={{
              profile,
              csrf,
              onSessionExpired,
              pending,
              setPending,
              onRoleChange: changeOwnRole,
            }}
          />
        ) : null}
      </main>
      <footer className="ui-container site-footer">
        <span>zml-proxy</span>
      </footer>
    </div>
  );
}
