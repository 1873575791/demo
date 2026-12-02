import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Login } from "./console/Console";

test("submits the administrator login without placing credentials in a URL", async () => {
  const onLogin = jest.fn();
  const notify = jest.fn();
  global.fetch = jest
    .fn()
    .mockResolvedValue({
      ok: true,
      json: async () => ({ csrf: "fixture-csrf" }),
    });
  render(<Login onLogin={onLogin} notify={notify} />);
  expect(screen.getByLabelText("管理员账号")).toHaveValue("18735755791");
  fireEvent.change(screen.getByLabelText("管理员账号"), {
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
