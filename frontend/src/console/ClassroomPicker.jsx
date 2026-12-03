import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Button,
  ConfigProvider,
  Empty,
  InputNumber,
  Select,
  Spin,
  Switch,
} from "antd";
import { useCollection } from "./Management";
import { useAppMessage } from "./MessageProvider";

const STORE_KEY = "classroom-picker-drawn-v1";
const SPIN_MS = 2200;
const MAX_DRAW = 5;
const confettiHues = [
  "#f5b83d",
  "#264cc9",
  "#0d9488",
  "#d33f8d",
  "#7048e8",
  "#e8590c",
];

// antd v6 paints the Select root through CSS variables, so a scoped dark theme
// keeps the class switcher inside the night stage instead of a white box.
const classSelectTheme = {
  token: {
    colorBgContainer: "#0d1737",
    colorBgContainerDisabled: "#1a2750",
    colorBgElevated: "#16244e",
    colorBorder: "#40599f",
    colorBorderDisabled: "#33477f",
    colorText: "#f4f7ff",
    colorTextPlaceholder: "#8fa2d4",
    colorTextDisabled: "#8fa2d4",
    colorTextQuaternary: "#c9d6f6",
    hoverBorderColor: "#6f8bd8",
    activeBorderColor: "#f5b83d",
    controlOutline: "#f5b83d33",
    controlItemBgHover: "#24386f",
    controlItemBgActive: "#f5b83d24",
    colorSplit: "#33477f",
    borderRadius: 10,
  },
  components: {
    Select: {
      optionSelectedColor: "#ffd97a",
      optionSelectedBg: "#f5b83d24",
      optionActiveBg: "#24386f",
    },
  },
};

function loadDrawn() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) ?? {};
  } catch {
    return {};
  }
}

function saveDrawn(map) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(map));
  } catch {
    // Private browsing modes may refuse storage; the session still works.
  }
}

function reducedMotion() {
  return (
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false
  );
}

// Synthesized drumroll ticks and a reveal fanfare; no audio assets needed.
function useStageSound() {
  const [muted, setMuted] = useState(false);
  const engine = useRef(null);
  useEffect(() => () => engine.current?.close(), []);

  function blip(freq, duration, type, gain, when = 0) {
    if (muted) return;
    const Ctor = window.AudioContext ?? window.webkitAudioContext;
    if (!Ctor) return;
    engine.current ??= new Ctor();
    const ctx = engine.current;
    if (ctx.state === "suspended") ctx.resume();
    const at = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.exponentialRampToValueAtTime(gain, at + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(amp).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
  }

  return {
    muted,
    toggle: () => setMuted((value) => !value),
    tick: (progress) => blip(520 + progress * 480, 0.05, "square", 0.035),
    fanfare: () =>
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, index) =>
        blip(freq, 0.34, "triangle", 0.09, index * 0.09),
      ),
  };
}

function useConfetti(canvasRef) {
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return function burst() {
    const canvas = canvasRef.current;
    if (!canvas || reducedMotion()) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);
    const pieces = Array.from({ length: 140 }, () => ({
      x: width / 2,
      y: height * 0.42,
      vx: (Math.random() - 0.5) * 9,
      vy: -Math.random() * 8 - 2,
      size: Math.random() * 5 + 3,
      spin: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      hue: confettiHues[(Math.random() * confettiHues.length) | 0],
      life: 1,
    }));
    cancelAnimationFrame(frame.current);
    let last = performance.now();
    function step(now) {
      const dt = Math.min(32, now - last) / 16.7;
      last = now;
      ctx.clearRect(0, 0, width, height);
      let alive = false;
      for (const piece of pieces) {
        piece.life -= 0.012 * dt;
        if (piece.life <= 0) continue;
        alive = true;
        piece.vy += 0.22 * dt;
        piece.x += piece.vx * dt;
        piece.y += piece.vy * dt;
        piece.spin += piece.vr * dt;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, piece.life));
        ctx.translate(piece.x, piece.y);
        ctx.rotate(piece.spin);
        ctx.fillStyle = piece.hue;
        ctx.fillRect(
          -piece.size / 2,
          -piece.size / 4,
          piece.size,
          piece.size / 2,
        );
        ctx.restore();
      }
      if (alive) frame.current = requestAnimationFrame(step);
      else ctx.clearRect(0, 0, width, height);
    }
    frame.current = requestAnimationFrame(step);
  };
}

export default function ClassroomPicker({ onSessionExpired }) {
  const message = useAppMessage();
  const roster = useCollection("/api/students", null, onSessionExpired);
  const sound = useStageSound();
  const [selected, setSelected] = useState(null);
  const [count, setCount] = useState(1);
  const [noRepeat, setNoRepeat] = useState(false);
  const [drawn, setDrawn] = useState(loadDrawn);
  const [spinning, setSpinning] = useState(false);
  const [reelName, setReelName] = useState(null);
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState([]);
  const canvas = useRef(null);
  const spinFrame = useRef(0);
  const spinTimer = useRef(0);
  const burst = useConfetti(canvas);
  useEffect(
    () => () => {
      cancelAnimationFrame(spinFrame.current);
      clearTimeout(spinTimer.current);
    },
    [],
  );

  const classes = roster.items?.classes ?? [];
  const students = roster.items?.students ?? [];
  const groups = students.some(({ className }) => !className)
    ? [...classes, ""]
    : classes;
  const activeClass = groups.includes(selected) ? selected : groups[0];
  const classStudents = students.filter(
    ({ className }) => (className || "") === activeClass,
  );
  const drawnIds = drawn[activeClass] ?? [];
  const pool = noRepeat
    ? classStudents.filter(({ id }) => !drawnIds.includes(id))
    : classStudents;
  const drawSize = Math.min(
    count,
    Math.max(1, Math.min(MAX_DRAW, pool.length)),
  );

  function pick() {
    if (spinning || !pool.length) return;
    const bag = [...pool];
    for (let i = bag.length - 1; i > 0; i -= 1) {
      const j = (Math.random() * (i + 1)) | 0;
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    const winners = bag.slice(0, Math.min(count, bag.length));
    const finish = () => {
      setSpinning(false);
      setReelName(null);
      setResult({ className: activeClass, students: winners });
      setHistory((entries) =>
        [
          {
            at: Date.now(),
            className: activeClass,
            names: winners.map(({ name }) => name),
          },
          ...entries,
        ].slice(0, 30),
      );
      if (noRepeat) {
        setDrawn((previous) => {
          const next = {
            ...previous,
            [activeClass]: [
              ...(previous[activeClass] ?? []),
              ...winners.map(({ id }) => id),
            ],
          };
          saveDrawn(next);
          return next;
        });
      }
      sound.fanfare();
      burst();
    };
    if (reducedMotion()) {
      finish();
      return;
    }
    setSpinning(true);
    setResult(null);
    const started = performance.now();
    let lastSwitch = 0;
    let landed = false;
    // Hidden tabs pause rAF; a timer guarantees the reel still lands.
    const land = () => {
      if (landed) return;
      landed = true;
      clearTimeout(spinTimer.current);
      finish();
    };
    spinTimer.current = setTimeout(land, SPIN_MS + 120);
    function step(now) {
      const progress = Math.min(1, (now - started) / SPIN_MS);
      // The reel decelerates like a slot machine before landing.
      const interval = 40 + 260 * progress * progress;
      if (now - lastSwitch >= interval) {
        lastSwitch = now;
        setReelName(
          classStudents[(Math.random() * classStudents.length) | 0].name,
        );
        sound.tick(progress);
      }
      if (progress < 1) spinFrame.current = requestAnimationFrame(step);
      else land();
    }
    spinFrame.current = requestAnimationFrame(step);
  }

  function resetPool() {
    setDrawn((previous) => {
      const next = { ...previous };
      delete next[activeClass];
      saveDrawn(next);
      return next;
    });
    message.success(`已重置「${activeClass || "未分班学生"}」的抽取池。`);
  }

  return (
    <section aria-labelledby="picker-heading">
      <header className="ui-page-heading picker-heading">
        <div>
          <h1 className="ui-title" id="picker-heading">
            课堂抽人
          </h1>
          <p className="picker-sub">
            像抽奖一样从当前班级名册里随机抽人，只抽本班学生。
          </p>
        </div>
        <Button
          className="picker-sound"
          aria-pressed={!sound.muted}
          onClick={sound.toggle}
          icon={
            <span
              aria-hidden="true"
              className={`picker-sound-dot${sound.muted ? " picker-sound-dot-off" : ""}`}
            />
          }
        >
          {sound.muted ? "已静音" : "声音开"}
        </Button>
      </header>
      {roster.failed ? (
        <div className="ui-panel ui-state">
          <Button onClick={roster.retry}>重新加载</Button>
        </div>
      ) : !roster.items ? (
        <div className="ui-panel ui-state" role="status">
          <Spin /> <span>正在加载…</span>
        </div>
      ) : !groups.length ? (
        <div className="ui-panel picker-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <>
                暂无学生。
                <Link className="site-return ml-2" to="/students">
                  去添加学生
                </Link>
              </>
            }
          />
        </div>
      ) : (
        <div className="picker-layout">
          <div className="picker-stage">
            <canvas
              ref={canvas}
              className="picker-confetti"
              aria-hidden="true"
            />
            <div className="picker-stage-top">
              <label className="picker-class-label">
                <span>抽取班级</span>
                <ConfigProvider theme={classSelectTheme}>
                  <Select
                    className="picker-class-select"
                    classNames={{ popup: { root: "picker-class-dropdown" } }}
                    aria-label="抽取班级"
                    value={activeClass}
                    disabled={spinning}
                    onChange={(value) => {
                      setSelected(value);
                      setResult(null);
                    }}
                    options={groups.map((name) => ({
                      value: name,
                      label: name || "未分班学生",
                    }))}
                  />
                </ConfigProvider>
              </label>
              <p className="picker-pool-meter">
                剩余 <strong>{pool.length}</strong> / {classStudents.length} 人
                <span className="picker-meter" aria-hidden="true">
                  <span
                    style={{
                      width: `${classStudents.length ? (pool.length / classStudents.length) * 100 : 0}%`,
                    }}
                  />
                </span>
              </p>
            </div>
            <div
              className={`picker-reel${spinning ? " picker-reel-spinning" : ""}`}
              role="status"
              aria-live="polite"
            >
              {spinning ? (
                <span className="picker-reel-name">{reelName ?? "…"}</span>
              ) : result ? (
                <ul className="picker-winners">
                  {result.students.map((student) => (
                    <li key={student.id} className="picker-winner">
                      <span className="picker-medal" aria-hidden="true">
                        {student.name.slice(0, 1)}
                      </span>
                      <span className="picker-winner-name">{student.name}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="picker-reel-idle">
                  点击「开始抽取」，命运之轮启动
                </span>
              )}
            </div>
            {!classStudents.length ? (
              <p className="picker-hint">
                该班级暂无学生，请先在学生管理中添加。
              </p>
            ) : !pool.length ? (
              <p className="picker-hint">
                本班学生都已抽过，点「重置抽取池」再来一轮。
              </p>
            ) : null}
            <div className="picker-controls">
              <label className="picker-control">
                <span>抽取人数</span>
                <InputNumber
                  aria-label="抽取人数"
                  min={1}
                  max={Math.max(1, Math.min(MAX_DRAW, pool.length))}
                  value={drawSize}
                  disabled={spinning || !pool.length}
                  onChange={(value) =>
                    setCount(Math.max(1, Math.min(MAX_DRAW, value ?? 1)))
                  }
                />
              </label>
              <label className="picker-control">
                <span>不重复抽取</span>
                <Switch
                  aria-label="不重复抽取"
                  checked={noRepeat}
                  disabled={spinning}
                  onChange={setNoRepeat}
                />
              </label>
              <Button
                type="primary"
                size="large"
                className="picker-draw"
                disabled={spinning || !pool.length}
                onClick={pick}
              >
                {spinning ? "抽取中…" : "开始抽取"}
              </Button>
              <Button
                size="large"
                className="picker-reset"
                disabled={spinning || !drawnIds.length}
                onClick={resetPool}
              >
                重置抽取池
              </Button>
            </div>
          </div>
          <aside className="picker-side">
            <section
              className="ui-panel picker-panel"
              aria-labelledby="picker-history-title"
            >
              <header className="picker-panel-head">
                <h2 id="picker-history-title" className="ui-section-title">
                  抽取记录
                </h2>
                <Button
                  type="text"
                  size="small"
                  disabled={!history.length}
                  onClick={() => setHistory([])}
                >
                  清空
                </Button>
              </header>
              {history.length ? (
                <ol className="picker-history">
                  {history.map((entry, index) => (
                    <li key={`${entry.at}:${index}`}>
                      <time>
                        {new Date(entry.at).toTimeString().slice(0, 5)}
                      </time>
                      <span className="picker-history-class">
                        {entry.className || "未分班"}
                      </span>
                      <span className="picker-history-names">
                        {entry.names.join("、")}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="picker-side-empty">还没有抽取记录。</p>
              )}
            </section>
            <section
              className="ui-panel picker-panel"
              aria-labelledby="picker-pool-title"
            >
              <header className="picker-panel-head">
                <h2 id="picker-pool-title" className="ui-section-title">
                  本班名册
                </h2>
                <span className="picker-pool-count">
                  {classStudents.length} 人
                </span>
              </header>
              <ul className="picker-chips">
                {classStudents.map((student) => (
                  <li
                    key={student.id}
                    className={
                      noRepeat && drawnIds.includes(student.id)
                        ? "picker-chip picker-chip-drawn"
                        : "picker-chip"
                    }
                  >
                    {student.name}
                  </li>
                ))}
              </ul>
            </section>
          </aside>
        </div>
      )}
    </section>
  );
}
