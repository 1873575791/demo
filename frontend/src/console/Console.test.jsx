import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import Console from "./Console";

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

const session = {
  subscriptionUrl: "https://example.test/sub/fixture/clash.yaml",
  csrf: "fixture-csrf",
  version: 1,
  server: "example.test",
  downloads: 0,
};

test("protects direct Markdown entry and returns there after login", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValue({ ok: true, json: async () => session });
  open("/markdown");
  await screen.findByRole("heading", { name: "登录订阅管理台" });
  expect(
    screen.queryByRole("heading", { name: "Markdown 预览工作区" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "fixture-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录管理台" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  expect(screen.getByRole("link", { name: "Markdown 预览" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("navigates between Markdown and the existing subscription dashboard", async () => {
  global.fetch = jest.fn(async (path) => ({
    ok: true,
    json: async () => (path === "/api/usage" ? { sources: [] } : session),
  }));
  open("/subscription");
  await screen.findByRole("heading", { name: "专属订阅链接" });
  await screen.findByText("服务端尚未接入节点统计。");
  fireEvent.click(screen.getByRole("link", { name: "Markdown 预览" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  fireEvent.click(screen.getByRole("link", { name: "订阅管理" }));
  await screen.findByRole("heading", { name: "专属订阅链接" });
  await screen.findByText("服务端尚未接入节点统计。");
});

test("signs out from the Markdown page's navigation", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => session })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
  open("/markdown");
  const navigation = await screen.findByRole("navigation", { name: "平台导航" });
  fireEvent.click(within(navigation).getByRole("button", { name: "退出登录" }));

  await screen.findByRole("heading", { name: "登录订阅管理台" });
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/logout",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": session.csrf }),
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
  global.fetch = jest.fn(async (path) => ({
    ok: true,
    json: async () => (path === "/api/usage" ? usage : session),
  }));
  open("/subscription");

  const panel = await screen.findByRole("region", { name: "连接与流量" });
  expect(await within(panel).findByText("0 台客户端")).toBeInTheDocument();
  expect(within(panel).getByText("暂不可用")).toBeInTheDocument();
  expect(within(panel).getByText("4 KiB")).toBeInTheDocument();
  expect(within(panel).getByText(/部分节点暂无数据/)).toBeInTheDocument();
});
