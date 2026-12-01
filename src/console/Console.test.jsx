import { fireEvent, render, screen } from "@testing-library/react";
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
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => session });
  open("/subscription");
  await screen.findByRole("heading", { name: "专属订阅链接" });
  fireEvent.click(screen.getByRole("link", { name: "Markdown 预览" }));
  await screen.findByRole("heading", { name: "Markdown 预览工作区" });
  fireEvent.click(screen.getByRole("link", { name: "订阅管理" }));
  await screen.findByRole("heading", { name: "专属订阅链接" });
});
