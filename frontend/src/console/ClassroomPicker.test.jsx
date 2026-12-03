import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";
import ClassroomPicker from "./ClassroomPicker";
import { MessageProvider } from "./MessageProvider";

const roster = {
  classes: ["一班", "二班"],
  students: [
    { id: 1, name: "张三", className: "一班" },
    { id: 2, name: "李四", className: "一班" },
    { id: 3, name: "王五", className: "二班" },
  ],
};

function open() {
  render(
    <ConfigProvider theme={{ zeroRuntime: true, token: { motion: false } }}>
      <MessageProvider>
        <MemoryRouter>
          <ClassroomPicker onSessionExpired={jest.fn()} />
        </MemoryRouter>
      </MessageProvider>
    </ConfigProvider>,
  );
}

function mockStudents(data = roster) {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => data }));
}

beforeEach(() => {
  localStorage.clear();
  // Reduced motion makes the reel land immediately, keeping tests deterministic.
  window.matchMedia = jest.fn().mockImplementation((query) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
});

async function draw() {
  fireEvent.click(await screen.findByRole("button", { name: "开始抽取" }));
  return screen.getByRole("status");
}

test("draws only within the selected class", async () => {
  mockStudents();
  open();
  const reel = await draw();
  const winner = reel.textContent;
  expect(["张三", "李四"].some((name) => winner.includes(name))).toBe(true);
  expect(winner).not.toContain("王五");
  const history = within(screen.getByRole("region", { name: "抽取记录" }));
  expect(history.getByText("一班")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("combobox", { name: "抽取班级" }));
  // antd's virtual list exposes real options via title, not role="option".
  fireEvent.click(await screen.findByTitle("二班"));
  const second = await draw();
  expect(second.textContent).toContain("王五");
  expect(second.textContent).not.toContain("张三");
  expect(history.getByText("二班")).toBeInTheDocument();
});

test("exhausts the no-repeat pool, persists it, and resets per class", async () => {
  mockStudents();
  open();
  const noRepeat = await screen.findByRole("switch", { name: "不重复抽取" });
  expect(noRepeat).not.toBeChecked();
  fireEvent.click(noRepeat);
  await draw();
  await draw();
  expect(screen.getByRole("button", { name: "开始抽取" })).toBeDisabled();
  expect(
    screen.getByText("本班学生都已抽过，点「重置抽取池」再来一轮。"),
  ).toBeInTheDocument();
  const stored = JSON.parse(localStorage.getItem("classroom-picker-drawn-v1"));
  expect(stored["一班"]).toHaveLength(2);
  expect(stored["二班"]).toBeUndefined();

  fireEvent.click(screen.getByRole("button", { name: "重置抽取池" }));
  expect(
    await screen.findByText("已重置「一班」的抽取池。"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "开始抽取" })).toBeEnabled();
  expect(
    JSON.parse(localStorage.getItem("classroom-picker-drawn-v1"))["一班"],
  ).toBeUndefined();
});

test("still lands when animation frames are paused (hidden tab)", async () => {
  mockStudents();
  window.matchMedia = jest.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = () => 0;
  try {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "开始抽取" }));
    expect(screen.getByRole("button", { name: "抽取中…" })).toBeDisabled();
    await screen.findByRole("button", { name: "开始抽取" }, { timeout: 4000 });
    const reel = screen.getByRole("status");
    expect(
      ["张三", "李四"].some((name) => reel.textContent.includes(name)),
    ).toBe(true);
  } finally {
    window.requestAnimationFrame = raf;
  }
});

test("draws several students at once and lists them in the history", async () => {
  mockStudents();
  open();
  const count = await screen.findByRole("spinbutton", { name: "抽取人数" });
  fireEvent.change(count, { target: { value: "2" } });
  const reel = await draw();
  expect(reel.querySelectorAll(".picker-winner")).toHaveLength(2);
  const names = [...reel.querySelectorAll(".picker-winner-name")].map(
    (node) => node.textContent,
  );
  expect(names.every((name) => ["张三", "李四"].includes(name))).toBe(true);
  expect(
    within(screen.getByRole("region", { name: "抽取记录" })).getByText(
      names.join("、"),
    ),
  ).toBeInTheDocument();
});
