import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StudentManagement from "./StudentManagement";

beforeEach(() => {
  // jsdom has the dialog element but does not implement its modal methods.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

function open() {
  render(<StudentManagement csrf="test-csrf" onSessionExpired={jest.fn()} />);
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
  expect(screen.queryByRole("search", { name: "学生搜索" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "添加学生" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "导入学生" })).not.toBeInTheDocument();

  fireEvent.click(within(emptyHint.parentElement).getByRole("button", { name: "新建班级" }));
  let dialog = within(screen.getByRole("dialog", { name: "新建班级" }));
  fireEvent.change(dialog.getByLabelText("班级名称"), { target: { value: "一班" } });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  const classBar = within(await screen.findByRole("group", { name: "班级切换" }));
  expect(classBar.getByRole("tab", { name: "一班" })).toHaveAttribute("aria-selected", "true");
  expect(classBar.getByRole("button", { name: "新建班级" })).toBeEnabled();

  const search = within(screen.getByRole("search", { name: "学生搜索" }));
  expect(search.getByRole("button", { name: "导入学生" })).toBeEnabled();
  fireEvent.click(search.getByRole("button", { name: "添加学生" }));
  dialog = within(screen.getByRole("dialog", { name: "添加学生" }));
  expect(dialog.getByLabelText("班级")).toHaveValue("一班");
  fireEvent.change(dialog.getByLabelText("姓名"), { target: { value: "张三" } });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("rowheader", { name: "张三" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("switches class rosters and assigns an imported file to the selected class", async () => {
  const roster = { classes: ["一班", "二班"], students: [
    { id: 1, name: "张三", className: "一班" },
    { id: 2, name: "李四", className: "二班" },
    { id: 3, name: "王五", className: "一班" },
  ] };
  global.fetch = jest.fn(async (path) => ({
    ok: true,
    json: async () => path === "/api/students" ? roster : { count: 1, alreadyImported: false },
  }));
  open();
  expect(await screen.findByRole("rowheader", { name: "张三" })).toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "按姓名搜索" });
  fireEvent.change(search, { target: { value: "李" } });
  expect(screen.getByText("没有找到匹配的学生。")).toBeInTheDocument();
  fireEvent.change(search, { target: { value: " 王 " } });
  expect(screen.getByRole("rowheader", { name: "王五" })).toBeInTheDocument();
  expect(screen.queryByText("张三")).not.toBeInTheDocument();
  const first = screen.getByRole("tab", { name: "一班" });
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "二班" })).toHaveAttribute("aria-selected", "true");
  expect(search).toHaveValue("");
  expect(screen.getByRole("rowheader", { name: "李四" })).toBeInTheDocument();
  expect(screen.queryByText("张三")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "导入学生" }));
  const dialog = within(screen.getByRole("dialog", { name: "导入学生" }));
  expect(dialog.getByLabelText("导入到班级")).toHaveValue("二班");
  const file = new File(["姓名\n王五\n"], "students.csv", { type: "text/csv" });
  userEvent.upload(dialog.getByLabelText("表格文件"), file);
  fireEvent.click(dialog.getByRole("button", { name: "确认导入" }));
  await screen.findByText("已导入 1 名学生到「二班」。");
  await waitFor(() => expect(screen.getByRole("tab", { name: "二班" })).toHaveAttribute("aria-selected", "true"));
  expect(global.fetch).toHaveBeenCalledWith(`/api/students/import?className=${encodeURIComponent("二班")}`, expect.objectContaining({
    method: "POST",
    headers: expect.objectContaining({ "Content-Type": "text/csv", "X-CSRF-Token": "test-csrf" }),
  }));
});
