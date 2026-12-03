import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useRoutes } from "react-router-dom";
import { ConfigProvider } from "antd";
import Console, { consolePageRoutes } from "./Console";
import { MessageProvider } from "./MessageProvider";
import { prepareAvatar } from "./avatar";

jest.mock("./avatar", () => ({
  ...jest.requireActual("./avatar"),
  prepareAvatar: jest.fn(),
}));

jest.mock("./MarkdownViewer", () => ({
  __esModule: true,
  default: () => <h1>Markdown 预览工作区</h1>,
}));

function open(path) {
  function TestRoutes() {
    return useRoutes([
      {
        path: "/",
        element: <Console />,
        children: [
          ...consolePageRoutes,
          { path: "login", element: <></> },
          { path: "examples/regular", element: <h1>文本效果示例</h1> },
        ],
      },
    ]);
  }
  render(
    <ConfigProvider theme={{ zeroRuntime: true, token: { motion: false } }}>
      <MessageProvider>
        <MemoryRouter initialEntries={[path]}>
          <TestRoutes />
        </MemoryRouter>
      </MessageProvider>
    </ConfigProvider>,
  );
}

const profile = {
  csrf: "fixture-csrf",
  username: "18000000001",
  avatarUrl: null,
  role: "admin",
};

const subscription = {
  subscriptionUrl: "https://example.test/sub/fixture/clash.yaml",
  version: 1,
  server: "example.test",
  downloads: 0,
};

const browserSocket = global.WebSocket;
let sockets;
beforeEach(() => {
  sockets = [];
  global.WebSocket = class {
    constructor(url) {
      this.url = url;
      this.close = jest.fn();
      sockets.push(this);
    }
  };
});
afterEach(() => {
  global.WebSocket = browserSocket;
});

function mockDashboard() {
  const responses = { "/api/user": profile, "/api/subscription": subscription };
  global.fetch = jest.fn(async (path) => ({
    ok: Boolean(responses[path]),
    json: async () => responses[path],
  }));
}

function pushSnapshot(socket, snapshot) {
  act(() => socket.onmessage({ data: JSON.stringify(snapshot) }));
}

// The socket opens in a passive effect after the page commits; wait for it
// instead of assuming it exists as soon as the heading is visible.
async function socketAt(index) {
  await waitFor(() => expect(sockets[index]).toBeDefined());
  return sockets[index];
}

test.each([
  "/users",
  "/subscription",
  "/markdown",
  "/chat",
  "/examples/regular",
])(
  "redirects a teacher from %s and exposes only the teaching pages",
  async (path) => {
    global.fetch = jest.fn(async (url) => ({
      ok: true,
      json: async () =>
        url === "/api/user"
          ? { ...profile, role: "teacher" }
          : { students: [] },
    }));
    open(path);
    await screen.findByText("暂无学生。");
    const navigation = within(
      screen.getByRole("navigation", { name: "平台导航" }),
    );
    expect(
      navigation.getAllByRole("link").map((link) => link.textContent),
    ).toEqual(["点名", "学生管理"]);
    expect(
      navigation.getByRole("button", { name: "教师账号菜单" }),
    ).toBeInTheDocument();
    expect(
      global.fetch.mock.calls
        .map(([url]) => url)
        .every(
          (url) => url === "/api/user" || url.startsWith("/api/attendance?"),
        ),
    ).toBe(true);
  },
);

test.each(["teacher", "admin"])(
  "opens the same student management actions for %s",
  async (role) => {
    global.fetch = jest.fn(async (url) => ({
      ok: true,
      json: async () =>
        url === "/api/user"
          ? { ...profile, role }
          : {
              classes: ["一班"],
              students: [{ id: 1, name: "张三", className: "一班" }],
            },
    }));
    open("/students");
    await screen.findByRole("rowheader", { name: "张三" });
    for (const name of [
      "新建班级",
      "删除班级",
      "添加学生",
      "导入学生",
      "编辑 张三",
      "删除 张三",
    ]) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }
  },
);

test("lets an administrator list accounts and save a role change", async () => {
  const teacher = { username: "18000000002", role: "admin" };
  global.fetch = jest.fn(async (url) => ({
    ok: true,
    json: async () =>
      ({
        "/api/user": profile,
        "/api/users": { users: [profile, teacher] },
        "/api/users/role": { ...teacher, role: "teacher" },
      })[url],
  }));
  open("/users");
  const row = within(await screen.findByRole("row", { name: /18000000002/ }));
  fireEvent.change(row.getByRole("combobox"), { target: { value: "teacher" } });
  fireEvent.click(row.getByRole("button", { name: "保存角色" }));
  expect(
    (await screen.findByText(/角色更新为教师/)).closest(".ant-message"),
  ).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/users/role",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ username: teacher.username, role: "teacher" }),
      headers: expect.objectContaining({ "X-CSRF-Token": profile.csrf }),
    }),
  );
  expect(
    within(screen.getByRole("row", { name: /18000000002/ })).getByRole("cell", {
      name: "教师",
    }),
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("navigation", { name: "平台导航" })).getAllByRole(
      "link",
    ),
  ).toHaveLength(7);
});

test("updates an open administration page when the account becomes a teacher", async () => {
  let role = "admin";
  global.fetch = jest.fn(async (url) => ({
    ok: true,
    json: async () =>
      url === "/api/user" ? { ...profile, role } : { students: [] },
  }));
  open("/examples/regular");
  await screen.findByRole("heading", { name: "文本效果示例" });
  role = "teacher";
  fireEvent.focus(window);
  await screen.findByText("暂无学生。");
  expect(screen.getByRole("heading", { name: "点名" })).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "用户管理" }),
  ).not.toBeInTheDocument();
});

test("records attendance from the student roster", async () => {
  const student = { id: 1, name: "张三", className: "一班", status: null };
  global.fetch = jest.fn(async (url, { method }) => ({
    ok: true,
    json: async () =>
      url === "/api/user"
        ? { ...profile, role: "teacher" }
        : method === "POST"
          ? { studentId: student.id, status: "present" }
          : { students: [student] },
  }));
  open("/attendance");
  const status = await screen.findByLabelText("张三 的出勤状态");
  const selectedDate = screen.getByLabelText("点名日期").value;
  fireEvent.change(status, { target: { value: "present" } });
  await waitFor(() => expect(status).toHaveValue("present"));
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/attendance",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        date: selectedDate,
        studentId: student.id,
        status: "present",
      }),
    }),
  );
});

test("protects direct Markdown entry and returns there after login", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValue({ ok: true, json: async () => profile });
  open("/markdown");
  await screen.findByRole("heading", { name: "登录管理台" });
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
  const account = within(navigation).getByRole("button", {
    name: "管理员账号菜单",
  });
  expect(account).toHaveAttribute("aria-expanded", "false");
  expect(within(navigation).getByText("180****0001")).not.toBeVisible();
  fireEvent.click(account);
  expect(within(navigation).getByText("180****0001")).toBeVisible();
  expect(navigation.innerHTML).not.toContain(profile.username);
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/user",
    expect.objectContaining({ method: "GET" }),
  );
  expect(global.fetch).not.toHaveBeenCalledWith(
    "/api/subscription",
    expect.anything(),
  );
  expect(screen.getByRole("link", { name: "Markdown 预览" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("navigates between Markdown and the existing subscription dashboard", async () => {
  mockDashboard();
  open("/subscription");
  await screen.findByRole("heading", { name: "专属订阅链接" });
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/subscription",
    expect.objectContaining({ method: "GET" }),
  );
  pushSnapshot(await socketAt(0), { sources: [], devices: [] });
  expect(screen.getByText("服务端尚未接入节点统计。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "Markdown 预览" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  expect(sockets[0].close).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "订阅管理" }));
  await screen.findByRole("heading", { name: "专属订阅链接" });
  pushSnapshot(await socketAt(1), { sources: [], devices: [] });
  expect(screen.getByText("服务端尚未接入节点统计。")).toBeInTheDocument();
});

test("opens the admin chat after signing in and receives live messages without duplicates", async () => {
  jest.useFakeTimers();
  const browserCrypto = global.crypto;
  global.crypto = { getRandomValues: (bytes) => bytes.fill(42) };
  const path = "/api/chat/messages";
  const earlier = {
    id: 1,
    sender: "180****0002",
    own: false,
    text: "早上好",
    sentAt: 1700000000,
  };
  const recent = { ...earlier, id: 2, text: "今天的连接正常" };
  const reply = { ...earlier, id: 3, own: true, text: "收到" };
  const newest = { ...earlier, id: 4, text: "晚点再确认" };
  const missed = { ...earlier, id: 5, text: "重连时收到的消息" };
  const ok = (data) => ({ ok: true, json: async () => data });

  let attempt;
  global.fetch = jest.fn(async (url, { method, body }) => {
    if (url === "/api/user")
      return { ok: false, status: 401, json: async () => ({}) };
    if (url === "/api/session") return ok(profile);
    if (url === path && method === "POST") {
      if (!attempt) {
        attempt = JSON.parse(body).clientId;
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "发送失败，请重试" }),
        };
      }
      expect(JSON.parse(body)).toEqual({ text: "收到", clientId: attempt });
      return ok(reply);
    }
    if (url === `${path}?before=2`)
      return ok({ messages: [earlier], hasMore: false });
    if (url === path) return ok({ messages: [recent], hasMore: true });
    return ok({ messages: [], hasMore: false });
  });

  try {
    open("/chat");
    await screen.findByRole("heading", { name: "登录管理台" });
    expect(global.fetch).not.toHaveBeenCalledWith(path, expect.anything());
    fireEvent.change(screen.getByLabelText("登录密码"), {
      target: { value: "fixture-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录管理台" }));
    await screen.findByRole("heading", { name: "管理员聊天室" });
    expect(screen.getByRole("link", { name: "聊天室" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const log = screen.getByRole("log", { name: "聊天消息" });
    const socket = await socketAt(0);
    expect(socket.url.href).toBe("ws://localhost/api/chat/ws");
    // History arrives once over HTTP; the WebSocket snapshot must not duplicate it.
    await within(log).findByText(recent.text);
    pushSnapshot(socket, { messages: [recent], hasMore: true });
    expect(within(log).getAllByText(recent.text)).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("实时连接");
    fireEvent.click(within(log).getByRole("button", { name: "加载更早消息" }));
    await within(log).findByText(earlier.text);

    const composer = screen.getByLabelText("消息");
    const send = screen.getByRole("button", { name: "发送" });
    fireEvent.change(composer, { target: { value: reply.text } });
    fireEvent.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "发送失败，请重试",
    );
    expect(composer).toHaveValue(reply.text);
    fireEvent.click(send);
    await within(log).findByText(reply.text);
    expect(composer).toHaveValue("");
    expect(global.fetch).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-CSRF-Token": profile.csrf }),
      }),
    );
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("?after="),
      expect.anything(),
    );
    pushSnapshot(socket, { messages: [reply, newest], hasMore: false });
    expect(within(log).getByText(newest.text)).toBeInTheDocument();
    expect(within(log).getAllByText(reply.text)).toHaveLength(1);

    await act(async () => {
      socket.onclose({ code: 1006 });
    });
    expect(screen.getByRole("status")).toHaveTextContent("正在重连");
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("?after="),
      expect.anything(),
    );
    act(() => jest.advanceTimersByTime(1000));
    expect(sockets[1].url.href).toBe("ws://localhost/api/chat/ws?after=4");
    pushSnapshot(sockets[1], { messages: [missed], hasMore: false });
    expect(within(log).getByText(missed.text)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("实时连接");
    const historyGets = global.fetch.mock.calls.filter(
      ([url, options]) => url === path && options.method === "GET",
    );
    expect(historyGets).toHaveLength(1);
  } finally {
    global.crypto = browserCrypto;
    jest.useRealTimers();
  }
});

test("sends the draft on Enter and keeps Shift+Enter as a newline", async () => {
  const browserCrypto = global.crypto;
  global.crypto = { getRandomValues: (bytes) => bytes.fill(42) };
  const ok = (data) => ({ ok: true, json: async () => data });
  const sent = {
    id: 9,
    sender: "180****0001",
    own: true,
    text: "第一行\n第二行",
    sentAt: 1700000000,
  };
  let posts = 0;
  global.fetch = jest.fn(async (url, { method, body } = {}) => {
    if (url === "/api/user") return ok(profile);
    if (url === "/api/chat/messages" && method === "POST") {
      posts += 1;
      expect(JSON.parse(body).text).toBe("第一行\n第二行");
      return ok(sent);
    }
    return ok({ messages: [], hasMore: false });
  });
  open("/chat");
  const composer = await screen.findByLabelText("消息");
  expect(composer).toHaveAttribute("rows", "4");
  expect(
    screen.getByText("Enter 发送 · Shift + Enter 换行"),
  ).toBeInTheDocument();
  fireEvent.change(composer, { target: { value: "第一行" } });
  fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
  expect(posts).toBe(0);
  fireEvent.change(composer, { target: { value: "第一行\n第二行" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  try {
    const log = screen.getByRole("log", { name: "聊天消息" });
    await within(log).findByText("第一行 第二行");
    expect(posts).toBe(1);
    expect(composer).toHaveValue("");
  } finally {
    global.crypto = browserCrypto;
  }
});

test("dismisses the account menu with Escape or a click outside", async () => {
  mockDashboard();
  open("/subscription");
  const heading = await screen.findByRole("heading", { name: "专属订阅链接" });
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
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => profile })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...profile, avatarUrl }),
    });
  open("/markdown");
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  const navigation = screen.getByRole("navigation", { name: "平台导航" });
  fireEvent.click(
    within(navigation).getByRole("button", { name: "管理员账号菜单" }),
  );
  expect(
    within(navigation).getByRole("button", { name: "更换头像" }),
  ).toBeEnabled();

  const file = new File(["source"], "avatar.jpg", { type: "image/jpeg" });
  fireEvent.change(within(navigation).getByLabelText("选择头像图片"), {
    target: { files: [file] },
  });
  expect(
    (await screen.findByText("头像已更新。")).closest(".ant-message"),
  ).toBeInTheDocument();
  expect(prepareAvatar).toHaveBeenCalledWith(file);
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/user/avatar",
    expect.objectContaining({
      method: "POST",
      body: image,
      headers: { "Content-Type": "image/png", "X-CSRF-Token": profile.csrf },
    }),
  );
  expect(navigation.querySelectorAll(`img[src="${avatarUrl}"]`)).toHaveLength(
    2,
  );
});

test("signs out from the Markdown page's navigation", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => profile })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
  open("/markdown");
  const navigation = await screen.findByRole("navigation", {
    name: "平台导航",
  });
  fireEvent.click(
    within(navigation).getByRole("button", { name: "管理员账号菜单" }),
  );
  fireEvent.click(within(navigation).getByRole("button", { name: "退出登录" }));

  await screen.findByRole("heading", { name: "登录管理台" });
  expect(screen.queryByText("180****0001")).not.toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/logout",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-CSRF-Token": profile.csrf }),
    }),
  );
});

test("updates usage and the open device table from WebSocket snapshots", async () => {
  const usage = {
    sources: [
      {
        protocol: "hysteria2",
        onlineCount: 0,
        uploadBytes: 1024,
        downloadBytes: 3072,
      },
      {
        protocol: "xray",
        onlineCount: null,
        uploadBytes: null,
        downloadBytes: null,
      },
    ],
    devices: [],
    observedAt: 1700000000,
  };
  mockDashboard();
  open("/subscription");

  const panel = await screen.findByRole("region", { name: "连接与流量" });
  const socket = await socketAt(0);
  expect(socket.url.href).toBe("ws://localhost/api/usage/ws");
  pushSnapshot(socket, usage);
  expect(within(panel).getByText("0 台客户端")).toBeInTheDocument();
  expect(within(panel).getByText("暂不可用")).toBeInTheDocument();
  expect(within(panel).getByText("4 KiB")).toBeInTheDocument();
  expect(within(panel).getByText("累计流量")).toBeInTheDocument();
  expect(
    within(panel).getByRole("img", { name: "节点上传下载速度曲线" }),
  ).toBeInTheDocument();
  expect(within(panel).getByText(/部分节点暂无数据/)).toBeInTheDocument();
  expect(global.fetch).not.toHaveBeenCalledWith(
    "/api/usage",
    expect.anything(),
  );

  const dialog = panel.querySelector("dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  fireEvent.click(within(panel).getByRole("button", { name: "查看详情" }));
  expect(screen.getByRole("dialog", { name: "设备流量详情" })).toBeVisible();
  expect(within(dialog).getByText("当前没有在线设备。")).toBeInTheDocument();

  const laptop = {
    deviceId: "laptop",
    protocol: "xray",
    name: "笔记本",
    ips: ["192.0.2.1"],
    online: true,
    uploadBytes: 2048,
    downloadBytes: 4096,
  };
  const phone = {
    deviceId: "phone",
    protocol: "hysteria2",
    name: "手机",
    ips: [],
    online: false,
    uploadBytes: 0,
    downloadBytes: null,
  };
  const liveUsage = {
    ...usage,
    observedAt: 1700000001,
    sources: [
      {
        protocol: "hysteria2",
        onlineCount: 0,
        uploadBytes: 2048,
        downloadBytes: 3072,
      },
      {
        protocol: "xray",
        onlineCount: 1,
        uploadBytes: 2048,
        downloadBytes: 4096,
      },
    ],
    devices: [laptop, phone],
  };
  pushSnapshot(socket, liveUsage);
  expect(within(panel).getByText("1 个来源 IP")).toBeInTheDocument();
  // Speed = counter delta over elapsed seconds, in the chart header and cards.
  expect(within(panel).getByText("↑ 1 KiB/s")).toBeInTheDocument();
  expect(within(panel).getByText("↓ 0 B/s")).toBeInTheDocument();
  const speedCard = within(panel).getByText("上传速度").closest(".usage-card");
  expect(within(speedCard).getByText("1 KiB/s")).toBeInTheDocument();
  const table = within(dialog).getByRole("table");
  const laptopRow = within(table).getByRole("row", { name: /笔记本/ });
  expect(within(laptopRow).getByText("192.0.2.1")).toBeInTheDocument();
  expect(within(laptopRow).getByText("6 KiB")).toBeInTheDocument();
  // Offline devices stay out of the details table.
  expect(
    within(table).queryByRole("row", { name: /手机/ }),
  ).not.toBeInTheDocument();
  expect(within(table).getAllByRole("row")).toHaveLength(2);

  pushSnapshot(socket, {
    ...liveUsage,
    observedAt: 1700000002,
    devices: [phone, { ...laptop, ips: ["192.0.2.2"], downloadBytes: 8192 }],
  });
  expect(within(table).getByRole("row", { name: /笔记本/ })).toBe(laptopRow);
  expect(within(laptopRow).getByText("192.0.2.2")).toBeInTheDocument();
  expect(within(laptopRow).getByText("8 KiB")).toBeInTheDocument();
  expect(within(laptopRow).getByText("10 KiB")).toBeInTheDocument();

  // Hovering the curve reads the hovered sample back out via the crosshair tip.
  const area = panel.querySelector(".usage-chart-area");
  const rect = jest.spyOn(area, "getBoundingClientRect").mockReturnValue({
    left: 0,
    width: 640,
    top: 0,
    height: 220,
    right: 640,
    bottom: 220,
    x: 0,
    y: 0,
    toJSON: () => {},
  });
  fireEvent.mouseMove(area, { clientX: 0 });
  const tip = panel.querySelector(".usage-chart-tip");
  expect(within(tip).getByText("↑ 1 KiB/s")).toBeInTheDocument();
  expect(within(tip).getByText("↓ 0 B/s")).toBeInTheDocument();
  expect(panel.querySelector(".usage-chart-cursor")).not.toBeNull();
  fireEvent.mouseLeave(area);
  expect(panel.querySelector(".usage-chart-tip")).toBeNull();
  rect.mockRestore();

  jest.useFakeTimers();
  try {
    await act(() => socket.onclose({ code: 1006 }));
    expect(
      within(dialog).getByText("实时连接已断开，正在重连。"),
    ).toBeInTheDocument();
    expect(within(table).getByText("笔记本")).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(1000));
    expect(sockets).toHaveLength(2);
    pushSnapshot(sockets[1], usage);
    expect(within(dialog).queryByRole("table")).not.toBeInTheDocument();
    expect(within(panel).getByText(/实时更新/)).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
