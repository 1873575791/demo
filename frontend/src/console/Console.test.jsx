import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import Console from "./Console";
import { prepareAvatar } from "./avatar";

jest.mock("./avatar", () => ({ ...jest.requireActual("./avatar"), prepareAvatar: jest.fn() }));

jest.mock("./MarkdownViewer", () => ({
  __esModule: true,
  default: () => <h1>Markdown 预览工作区</h1>,
}));

function open(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {["/login", "/subscription", "/markdown"].map((route) => (
          <Route key={route} path={route} element={<Console />} />
        ))}
      </Routes>
    </MemoryRouter>,
  );
}

const profile = {
  csrf: "fixture-csrf",
  username: "18000000001",
  avatarUrl: null,
};

const subscription = {
  subscriptionUrl: "https://example.test/sub/fixture/clash.yaml",
  version: 1,
  server: "example.test",
  downloads: 0,
};

function mockDashboard(usage = { sources: [] }) {
  const responses = { "/api/user": profile, "/api/subscription": subscription, "/api/usage": usage };
  global.fetch = jest.fn(async (path) => ({
    ok: Boolean(responses[path]),
    json: async () => responses[path],
  }));
}

test("protects direct Markdown entry and returns there after login", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValue({ ok: true, json: async () => profile });
  open("/markdown");
  await screen.findByRole("heading", { name: "登录订阅管理台" });
  expect(
    screen.queryByRole("navigation", { name: "平台导航" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Markdown 预览工作区" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "fixture-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录管理台" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  const navigation = screen.getByRole("navigation", { name: "平台导航" });
  const account = within(navigation).getByRole("button", { name: "管理员账号菜单" });
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(within(navigation).getByText("180****0001")).not.toBeVisible();
  fireEvent.click(account);
  expect(within(navigation).getByText("180****0001")).toBeVisible();
  expect(navigation.innerHTML).not.toContain(profile.username);
  expect(global.fetch).toHaveBeenCalledWith("/api/user", expect.objectContaining({ method: "GET" }));
  expect(global.fetch).not.toHaveBeenCalledWith("/api/subscription", expect.anything());
  expect(screen.getByRole("link", { name: "Markdown 预览" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("navigates between Markdown and the existing subscription dashboard", async () => {
  mockDashboard();
  open("/subscription");
  await screen.findByRole("heading", { name: "专属订阅链接" });
  expect(global.fetch).toHaveBeenCalledWith("/api/subscription", expect.objectContaining({ method: "GET" }));
  await screen.findByText("服务端尚未接入节点统计。");
  fireEvent.click(screen.getByRole("link", { name: "Markdown 预览" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  fireEvent.click(screen.getByRole("link", { name: "订阅管理" }));
  await screen.findByRole("heading", { name: "专属订阅链接" });
  await screen.findByText("服务端尚未接入节点统计。");
});

test("dismisses the account menu with Escape or a click outside", async () => {
  mockDashboard();
  open("/subscription");
  const heading = await screen.findByRole("heading", { name: "专属订阅链接" });
  await screen.findByText("服务端尚未接入节点统计。");
  const account = screen.getByRole("button", { name: "管理员账号菜单" });

  fireEvent.click(account);
  expect(account).toHaveAttribute("aria-expanded", "true");
  const logout = screen.getByRole("button", { name: "退出登录" });
  logout.focus();
  fireEvent.keyDown(logout, { key: "Escape" });
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(account).toHaveFocus();

  fireEvent.click(account);
  expect(account).toHaveAttribute("aria-expanded", "true");
  fireEvent.pointerDown(heading);
  expect(account).toHaveAttribute("aria-expanded", "false");
});

test("updates both account avatars through the authenticated profile endpoint", async () => {
  const avatarUrl = "/api/user/avatar?v=fixture";
  const image = new Blob(["prepared avatar"], { type: "image/png" });
  prepareAvatar.mockResolvedValue(image);
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => profile })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...profile, avatarUrl }) });
  open("/markdown");
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  const navigation = screen.getByRole("navigation", { name: "平台导航" });
  fireEvent.click(within(navigation).getByRole("button", { name: "管理员账号菜单" }));
  expect(within(navigation).getByRole("button", { name: "更换头像" })).toBeEnabled();

  const file = new File(["source"], "avatar.jpg", { type: "image/jpeg" });
  fireEvent.change(within(navigation).getByLabelText("选择头像图片"), { target: { files: [file] } });
  expect(await within(navigation).findByText("头像已更新。")).toBeVisible();
  expect(prepareAvatar).toHaveBeenCalledWith(file);
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/user/avatar",
    expect.objectContaining({
      method: "POST",
      body: image,
      headers: { "Content-Type": "image/png", "X-CSRF-Token": profile.csrf },
    }),
  );
  expect(navigation.querySelectorAll(`img[src="${avatarUrl}"]`)).toHaveLength(2);
});

test("signs out from the Markdown page's navigation", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => profile })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
  open("/markdown");
  const navigation = await screen.findByRole("navigation", { name: "平台导航" });
  fireEvent.click(within(navigation).getByRole("button", { name: "管理员账号菜单" }));
  fireEvent.click(within(navigation).getByRole("button", { name: "退出登录" }));

  await screen.findByRole("heading", { name: "登录订阅管理台" });
  expect(screen.queryByText("180****0001")).not.toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/logout",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": profile.csrf }),
    }),
  );
});

test("shows account usage and distinguishes offline from unreadable metrics", async () => {
  const usage = {
    sources: [
      { protocol: "hysteria2", onlineCount: 0, uploadBytes: 1024, downloadBytes: 3072 },
      { protocol: "xray", onlineCount: null, uploadBytes: null, downloadBytes: null },
    ],
    observedAt: 1700000000,
  };
  mockDashboard(usage);
  open("/subscription");

  const panel = await screen.findByRole("region", { name: "连接与流量" });
  expect(await within(panel).findByText("0 台客户端")).toBeInTheDocument();
  expect(within(panel).getByText("暂不可用")).toBeInTheDocument();
  expect(within(panel).getByText("4 KiB")).toBeInTheDocument();
  expect(within(panel).getByText(/部分节点暂无数据/)).toBeInTheDocument();
});
