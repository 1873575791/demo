import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfigProvider } from "antd";
import StudentManagement from "./StudentManagement";
import { MessageProvider } from "./MessageProvider";

function open() {
  render(
    <ConfigProvider theme={{ zeroRuntime: true, token: { motion: false } }}>
      <MessageProvider>
        <StudentManagement csrf="test-csrf" onSessionExpired={jest.fn()} />
      </MessageProvider>
    </ConfigProvider>,
  );
}

test("requires a class before opening student entry and shows new students in their class tab", async () => {
  const roster = { classes: [], students: [] };
  global.fetch = jest.fn(async (path, options) => {
    let result = roster;
    if (path === "/api/students/classes") {
      result = JSON.parse(options.body);
      roster.classes.push(result.name);
    } else if (options.method === "POST") {
      result = { id: 1, ...JSON.parse(options.body) };
      roster.students.push(result);
    }
    return { ok: true, json: async () => ({ ...result }) };
  });
  open();
  const emptyHint = await screen.findByText("请先新建班级，再添加或导入学生。");
  expect(
    screen.queryByRole("search", { name: "学生搜索" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "添加学生" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "导入学生" }),
  ).not.toBeInTheDocument();

  fireEvent.click(
    within(emptyHint.closest(".ant-empty")).getByRole("button", {
      name: "新建班级",
    }),
  );
  let dialog = within(screen.getByRole("dialog", { name: "新建班级" }));
  fireEvent.change(dialog.getByLabelText("班级名称"), {
    target: { value: "一班" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  const classBar = within(
    await screen.findByRole("group", { name: "班级操作" }),
  );
  expect(screen.getByRole("tab", { name: "一班" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(classBar.getByRole("button", { name: "新建班级" })).toBeEnabled();
  const search = within(screen.getByRole("search", { name: "学生搜索" }));
  expect(
    search.queryByRole("button", { name: "导入学生" }),
  ).not.toBeInTheDocument();
  expect(classBar.getByRole("button", { name: "导入学生" })).toBeEnabled();
  const addStudent = classBar.getByRole("button", { name: "添加学生" });
  expect(addStudent).toHaveClass(
    "ant-btn-color-primary",
    "ant-btn-variant-solid",
  );
  fireEvent.click(addStudent);
  dialog = within(screen.getByRole("dialog", { name: "添加学生" }));
  expect(dialog.getByText("一班")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("姓名"), {
    target: { value: "张三" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  expect(
    await screen.findByRole("rowheader", { name: "张三" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("switches class rosters and assigns an imported file to the selected class", async () => {
  const roster = {
    classes: ["一班", "二班"],
    students: [
      { id: 1, name: "张三", className: "一班" },
      { id: 2, name: "李四", className: "二班" },
      { id: 3, name: "王五", className: "一班" },
    ],
  };
  const uploads = new Map();
  global.fetch = jest.fn(async (path, options) => {
    if (path === "/api/students") return { ok: true, json: async () => roster };
    const payload = JSON.parse(options.body);
    if (path === "/api/students/import/start") {
      const chunks = Math.ceil(payload.size / 2880);
      uploads.set("upload-1", { chunks, parts: new Set() });
      return {
        ok: true,
        json: async () => ({ uploadId: "upload-1", chunks, chunkBytes: 2880 }),
      };
    }
    if (path === "/api/students/import/chunk") {
      const upload = uploads.get(payload.uploadId);
      upload.parts.add(payload.index);
      return {
        ok: true,
        json: async () => ({
          received: upload.parts.size,
          total: upload.chunks,
        }),
      };
    }
    if (path === "/api/students/import/finish") {
      const upload = uploads.get(payload.uploadId);
      return upload.parts.size === upload.chunks
        ? { ok: true, json: async () => ({ count: 1, alreadyImported: false }) }
        : {
            ok: false,
            status: 400,
            json: async () => ({ error: "表格分片不完整，请重新导入" }),
          };
    }
    return { ok: true, json: async () => ({}) };
  });
  open();
  expect(
    await screen.findByRole("rowheader", { name: "张三" }),
  ).toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "按姓名搜索" });
  fireEvent.change(search, { target: { value: "李" } });
  expect(screen.getByText("没有找到匹配的学生。")).toBeInTheDocument();
  fireEvent.change(search, { target: { value: " 王 " } });
  expect(screen.getByRole("rowheader", { name: "王五" })).toBeInTheDocument();
  expect(screen.queryByText("张三")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "二班" }));
  expect(screen.getByRole("tab", { name: "二班" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("searchbox", { name: "按姓名搜索" })).toHaveValue("");
  expect(screen.getByRole("rowheader", { name: "李四" })).toBeInTheDocument();
  expect(screen.queryByText("张三")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "导入学生" }));
  const modal = screen.getByRole("dialog", { name: "导入学生" });
  const dialog = within(modal);
  expect(dialog.getByText("二班")).toBeInTheDocument();
  const file = new File(["姓名\n王五\n"], "students.csv", { type: "text/csv" });
  await act(async () =>
    userEvent.upload(modal.querySelector('input[type="file"]'), file),
  );
  await dialog.findByText("students.csv");
  fireEvent.click(dialog.getByRole("button", { name: "确认导入" }));
  expect(
    (await screen.findByText("已导入 1 名学生到「二班」。")).closest(
      ".ant-message",
    ),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "二班" })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/students/import/finish",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ uploadId: "upload-1" }),
      headers: expect.objectContaining({ "X-CSRF-Token": "test-csrf" }),
    }),
  );
  // Every write must stay under the production gateway's 4 KB body cap.
  for (const [, options] of global.fetch.mock.calls) {
    if (options?.method === "POST") {
      expect(options.body.length).toBeLessThanOrEqual(4096);
    }
  }
});

test("splits large rosters into gateway-safe chunks and completes the import", async () => {
  const roster = { classes: ["一班"], students: [] };
  const lines = ["姓名"];
  for (let i = 0; i < 1200; i += 1)
    lines.push(`学生${String(i).padStart(4, "0")}`);
  const received = new Set();
  let chunks = 0;
  global.fetch = jest.fn(async (path, options) => {
    if (path === "/api/students") return { ok: true, json: async () => roster };
    const payload = JSON.parse(options.body);
    if (path === "/api/students/import/start") {
      chunks = Math.ceil(payload.size / 2880);
      return {
        ok: true,
        json: async () => ({ uploadId: "big", chunks, chunkBytes: 2880 }),
      };
    }
    if (path === "/api/students/import/chunk") {
      expect(options.body.length).toBeLessThanOrEqual(4096);
      received.add(payload.index);
      return {
        ok: true,
        json: async () => ({ received: received.size, total: chunks }),
      };
    }
    return {
      ok: true,
      json: async () => ({ count: 1200, alreadyImported: false }),
    };
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "导入学生" }));
  const modal = screen.getByRole("dialog", { name: "导入学生" });
  const file = new File([lines.join("\n")], "big.csv", { type: "text/csv" });
  await act(async () =>
    userEvent.upload(modal.querySelector('input[type="file"]'), file),
  );
  fireEvent.click(within(modal).getByRole("button", { name: "确认导入" }));
  expect(
    await screen.findByText("已导入 1200 名学生到「一班」。"),
  ).toBeInTheDocument();
  expect(chunks).toBeGreaterThan(1);
  expect(received.size).toBe(chunks);
});

test("uses a message for the server error and keeps the form open", async () => {
  global.fetch = jest.fn(async (path) =>
    path === "/api/students"
      ? {
          ok: true,
          json: async () => ({ classes: ["一班"], students: [] }),
        }
      : {
          ok: false,
          status: 409,
          json: async () => ({ error: "该班级已存在" }),
        },
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: "新建班级" }));
  const dialog = screen.getByRole("dialog", { name: "新建班级" });
  fireEvent.change(within(dialog).getByLabelText("班级名称"), {
    target: { value: "一班" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  const error = await screen.findByText("该班级已存在");
  expect(error.closest(".ant-message")).toBeInTheDocument();
  expect(within(dialog).getByLabelText("班级名称")).toHaveValue("一班");
});

test("requires confirmation before deleting a class and displays its students as unassigned", async () => {
  const roster = {
    classes: ["一班"],
    students: [{ id: 1, name: "张三", className: "一班" }],
  };
  global.fetch = jest.fn(async (path) => {
    if (path === "/api/students/classes/delete") {
      roster.classes = [];
      roster.students[0].className = "";
      return {
        ok: true,
        json: async () => ({ name: "一班", unassignedCount: 1 }),
      };
    }
    return { ok: true, json: async () => roster };
  });
  open();
  const remove = await screen.findByRole("button", { name: "删除班级" });
  fireEvent.click(remove);
  let dialog = within(screen.getByRole("dialog", { name: "删除班级" }));
  expect(dialog.getByText(/已有课堂抽人记录会保留/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(global.fetch).not.toHaveBeenCalledWith(
    "/api/students/classes/delete",
    expect.anything(),
  );

  fireEvent.click(remove);
  dialog = within(screen.getByRole("dialog", { name: "删除班级" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认删除" }));
  const unassigned = await screen.findByRole("tab", { name: "未分班学生" });
  expect(unassigned).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("rowheader", { name: "张三" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "一班" })).not.toBeInTheDocument();
});

test("deletes only the selected student after confirmation from the unassigned roster", async () => {
  const roster = {
    classes: [],
    students: [
      { id: 1, name: "张三", className: "" },
      { id: 2, name: "李四", className: "" },
    ],
  };
  global.fetch = jest.fn(async (path, options) => {
    if (path === "/api/students/delete") {
      const { id } = JSON.parse(options.body);
      roster.students = roster.students.filter((student) => student.id !== id);
      return { ok: true, json: async () => ({ id }) };
    }
    return { ok: true, json: async () => roster };
  });
  open();
  const remove = await screen.findByRole("button", { name: "删除 张三" });
  fireEvent.click(remove);
  let dialog = within(screen.getByRole("dialog", { name: "删除学生" }));
  expect(dialog.getByText(/已有课堂抽人记录会保留/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(global.fetch).not.toHaveBeenCalledWith(
    "/api/students/delete",
    expect.anything(),
  );

  fireEvent.click(remove);
  dialog = within(screen.getByRole("dialog", { name: "删除学生" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认删除" }));
  await screen.findByText("已删除学生「张三」。");
  expect(
    await screen.findByRole("rowheader", { name: "李四" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("rowheader", { name: "张三" }),
  ).not.toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(
    "/api/students/delete",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ id: 1 }),
      headers: expect.objectContaining({ "X-CSRF-Token": "test-csrf" }),
    }),
  );
});

test("paginates long rosters and keeps the table body within a max height", async () => {
  const roster = {
    classes: ["一班"],
    students: Array.from({ length: 25 }, (_, index) => ({
      id: index + 1,
      name: `学生${String(index + 1).padStart(2, "0")}`,
      className: "一班",
    })),
  };
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => roster }));
  open();
  expect(
    await screen.findByRole("rowheader", { name: "学生01" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("rowheader", { name: "学生11" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("第 1-10 名 · 共 25 名")).toBeInTheDocument();
  const body = document.querySelector(".roster-table .ant-table-body");
  expect(body.style.maxHeight).toBe("min(26rem, 60vh)");

  fireEvent.click(screen.getByRole("button", { name: "页 2" }));
  expect(screen.getByRole("rowheader", { name: "学生11" })).toBeInTheDocument();
  expect(
    screen.queryByRole("rowheader", { name: "学生01" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("第 11-20 名 · 共 25 名")).toBeInTheDocument();

  // Filtering jumps back to the first page of the narrowed result set.
  fireEvent.change(screen.getByRole("searchbox", { name: "按姓名搜索" }), {
    target: { value: "1" },
  });
  expect(screen.getByRole("rowheader", { name: "学生01" })).toBeInTheDocument();
  expect(
    screen.queryByRole("rowheader", { name: "学生19" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("第 1-10 名 · 共 12 名")).toBeInTheDocument();

  // Growing the page size restarts from page one and can hide the pager.
  const changer = document.querySelector(
    ".ant-pagination-options-size-changer",
  );
  await userEvent.click(within(changer).getByRole("combobox"));
  fireEvent.click(await screen.findByRole("option", { name: "20 条/页" }));
  expect(screen.getByRole("rowheader", { name: "学生21" })).toBeInTheDocument();
  expect(screen.queryByText(/第 1-10 名/)).not.toBeInTheDocument();
});
