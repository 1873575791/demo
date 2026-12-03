import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Login } from "./console/Console";
import { MessageProvider } from "./console/MessageProvider";

test("submits the administrator login without placing credentials in a URL", async () => {
  const onLogin = jest.fn();
  global.fetch = jest
    .fn()
    .mockResolvedValue({
      ok: true,
      json: async () => ({ csrf: "fixture-csrf" }),
    });
  render(<MessageProvider><Login onLogin={onLogin} /></MessageProvider>);
  expect(screen.getByLabelText("手机号")).toHaveValue("18735755791");
  fireEvent.change(screen.getByLabelText("手机号"), {
    target: { value: "18000000001" },
  });
  fireEvent.change(screen.getByLabelText("登录密码"), {
    target: { value: "fixture-password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录管理台" }));
  await waitFor(() =>
    expect(onLogin).toHaveBeenCalledWith({ csrf: "fixture-csrf" }),
  );
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/session",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      body: JSON.stringify({
        username: "18000000001",
        password: "fixture-password",
      }),
    }),
  );
});

test("uses an Ant Design message to report a declined login", async () => {
  const styleNonce = document.createElement("meta");
  styleNonce.name = "style-nonce";
  styleNonce.nonce = "fixture-style-nonce";
  document.head.append(styleNonce);
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 401,
    json: async () => ({ error: "账号或密码不正确" }),
  });
  render(<MessageProvider><Login onLogin={jest.fn()} /></MessageProvider>);
  fireEvent.change(screen.getByLabelText("登录密码"), { target: { value: "wrong-password" } });
  fireEvent.click(screen.getByRole("button", { name: "登录管理台" }));
  try {
    expect((await screen.findByText("账号或密码不正确")).closest(".ant-message")).toBeInTheDocument();
    const messageStyle = [...document.head.querySelectorAll("style")].find((style) => style.textContent.includes(".ant-message"));
    expect(messageStyle.nonce).toBe("fixture-style-nonce");
  } finally {
    styleNonce.remove();
  }
});
