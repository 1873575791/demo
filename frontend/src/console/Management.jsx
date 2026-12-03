import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { request } from "./api";

const primary = "ui-button ui-button-primary";
const secondary = "ui-button ui-button-secondary";
const roles = { admin: "管理员", teacher: "教师" };
const attendanceOptions = [
  { value: "present", label: "到课" },
  { value: "absent", label: "缺席" },
  { value: "leave", label: "请假" },
  { value: null, label: "未点名" },
];

function useCollection(path, key, onSessionExpired) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, attempt, items: data[key] });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else setResult({ path, attempt, error: error.message });
      });
    return () => controller.abort();
  }, [path, key, attempt, onSessionExpired]);

  const current = result?.path === path && result.attempt === attempt ? result : null;
  return {
    items: current?.items,
    error: current?.error,
    retry: () => setAttempt((value) => value + 1),
    updateItems: (update) => setResult((previous) => (
      previous?.path === path && previous.attempt === attempt && previous.items
        ? { ...previous, items: update(previous.items) } : previous
    )),
  };
}

function Notice({ notice }) {
  return notice && (
    <p className={`ui-notice${notice.error ? " ui-notice-error" : ""}`} role={notice.error ? "alert" : "status"}>
      {notice.text}
    </p>
  );
}

function CollectionState({ collection, empty, children }) {
  if (collection.error) {
    return (
      <div className="ui-state">
        <p role="alert">{collection.error}</p>
        <button type="button" className={`${secondary} mt-4`} onClick={collection.retry}>重新加载</button>
      </div>
    );
  }
  if (!collection.items) return <p className="ui-state" role="status">正在加载…</p>;
  if (!collection.items.length) return <div className="ui-state text-slate-600">{empty}</div>;
  return children;
}

function RoleRow({ user, own, pending, onSave }) {
  const [role, setRole] = useState(user.role);
  return (
    <tr>
      <th scope="row">{user.username}{own && <span className="ml-3 text-xs font-normal text-slate-600">当前账号</span>}</th>
      <td>{roles[user.role]}</td>
      <td>
        <form className="management-row-form" onSubmit={(event) => {
          event.preventDefault();
          onSave(user.username, role);
        }}>
          <select
            className="ui-input"
            aria-label={`${user.username} 的角色`}
            value={role}
            disabled={Boolean(pending)}
            onChange={(event) => setRole(event.target.value)}
          >
            {Object.entries(roles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button className={secondary} disabled={Boolean(pending) || role === user.role} type="submit">
            {pending === user.username ? "保存中…" : "保存角色"}
          </button>
        </form>
      </td>
    </tr>
  );
}

export function UserManagement({ profile, onRoleChange, onSessionExpired }) {
  const users = useCollection("/api/users", "users", onSessionExpired);
  const [pending, setPending] = useState(null);
  const [notice, setNotice] = useState(null);

  async function saveRole(username, role) {
    if (pending) return;
    setNotice(null);
    setPending(username);
    try {
      const updated = await request("/api/users/role", { data: { username, role }, csrf: profile.csrf });
      users.updateItems((items) => items.map((user) => user.username === updated.username ? updated : user));
      onRoleChange(updated);
      setNotice({ text: `已将 ${updated.username} 的角色更新为${roles[updated.role]}。` });
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else setNotice({ text: error.message, error: true });
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="users-heading">
      <h1 className="ui-title ui-page-heading" id="users-heading">用户管理</h1>
      <Notice notice={notice} />
      <div className="ui-panel management-table-wrap">
        <CollectionState collection={users} empty="暂无账号。">
          <table className="management-table" aria-labelledby="users-heading">
            <thead><tr><th scope="col">账号</th><th scope="col">当前角色</th><th scope="col">调整角色</th></tr></thead>
            <tbody>
              {users.items?.map((user) => (
                <RoleRow
                  key={user.username}
                  user={user}
                  own={user.username === profile.username}
                  pending={pending}
                  onSave={saveRole}
                />
              ))}
            </tbody>
          </table>
        </CollectionState>
      </div>
    </section>
  );
}

const blankStudent = { name: "", className: "" };

export function StudentManagement({ csrf, onSessionExpired }) {
  const students = useCollection("/api/students", "students", onSessionExpired);
  const [draft, setDraft] = useState(blankStudent);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(null);
  const nameInput = useRef(null);

  async function saveStudent(event) {
    event.preventDefault();
    if (pending || !students.items) return;
    setPending(true);
    setNotice(null);
    try {
      const saved = await request("/api/students", { data: draft, csrf });
      students.updateItems((items) => draft.id
        ? items.map((item) => item.id === saved.id ? saved : item)
        : [...items, saved]);
      setNotice({ text: draft.id ? "学生信息已更新。" : "学生已添加。" });
      setDraft(blankStudent);
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else setNotice({ text: error.message, error: true });
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="students-heading">
      <h1 className="ui-title ui-page-heading" id="students-heading">学生管理</h1>
      <Notice notice={notice} />
      <form className="ui-panel management-editor" onSubmit={saveStudent}>
        <h2 className="ui-section-title">{draft.id ? "编辑学生" : "添加学生"}</h2>
        <div className="management-editor-fields">
          <label>
            <span className="ui-label">姓名</span>
            <input
              className="ui-input"
              ref={nameInput}
              required
              maxLength={60}
              disabled={pending}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label>
            <span className="ui-label">班级</span>
            <input
              className="ui-input"
              maxLength={60}
              disabled={pending}
              value={draft.className}
              onChange={(event) => setDraft({ ...draft, className: event.target.value })}
            />
          </label>
          <button className={primary} type="submit" disabled={pending || !students.items || !draft.name.trim()}>
            {pending ? "保存中…" : draft.id ? "保存学生" : "添加学生"}
          </button>
          {draft.id && <button className={secondary} type="button" disabled={pending} onClick={() => setDraft(blankStudent)}>取消</button>}
        </div>
      </form>
      <div className="ui-panel management-table-wrap">
        <CollectionState collection={students} empty="暂无学生。">
          <table className="management-table" aria-label="学生名册">
            <thead><tr><th scope="col">姓名</th><th scope="col">班级</th><th scope="col">操作</th></tr></thead>
            <tbody>
              {students.items?.map(({ id, name, className }) => (
                <tr key={id}>
                  <th scope="row">{name}</th><td>{className || "—"}</td>
                  <td>
                    <button className={secondary} type="button" disabled={pending} aria-label={`编辑 ${name}`} onClick={() => {
                      setDraft({ id, name, className });
                      setNotice(null);
                      nameInput.current?.focus();
                    }}>编辑</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CollectionState>
      </div>
    </section>
  );
}

function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((value) => String(value).padStart(2, "0")).join("-");
}

export function Attendance({ csrf, onSessionExpired }) {
  const [day, setDay] = useState(today);
  const [pending, setPending] = useState(null);
  const [notice, setNotice] = useState(null);
  const roster = useCollection(day ? `/api/attendance?date=${encodeURIComponent(day)}` : null, "students", onSessionExpired);

  async function mark(student, status) {
    if (pending || status === student.status) return;
    setPending(student.id);
    setNotice(null);
    try {
      const updated = await request("/api/attendance", { data: { date: day, studentId: student.id, status }, csrf });
      roster.updateItems((items) => items.map((item) => item.id === updated.studentId ? { ...item, status: updated.status } : item));
      setNotice({ text: `${student.name}的点名记录已保存。` });
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else setNotice({ text: error.message, error: true });
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="attendance-heading">
      <div className="management-heading ui-page-heading">
        <h1 className="ui-title" id="attendance-heading">点名</h1>
        <label>
          <span className="ui-label">点名日期</span>
          <input className="ui-input" type="date" min="0001-01-01" max="9999-12-31" value={day} disabled={Boolean(pending)} onChange={(event) => {
            setDay(event.target.value);
            roster.retry();
            setNotice(null);
          }} />
        </label>
      </div>
      <Notice notice={notice} />
      <div className="ui-panel management-table-wrap">
        {day ? (
          <CollectionState collection={roster} empty={<>暂无学生。<Link className="site-return ml-2" to="/students">去添加学生</Link></>}>
            <table className="management-table" aria-label={`${day} 点名名册`}>
              <thead><tr><th scope="col">姓名</th><th scope="col">班级</th><th scope="col">出勤状态</th></tr></thead>
              <tbody>
                {roster.items?.map((student) => (
                  <tr key={student.id}>
                    <th scope="row">{student.name}</th><td>{student.className || "—"}</td>
                    <td>
                      <select
                        className="ui-input"
                        aria-label={`${student.name} 的出勤状态`}
                        value={student.status ?? ""}
                        disabled={Boolean(pending)}
                        onChange={(event) => mark(student, event.target.value || null)}
                      >
                        {attendanceOptions.map(({ value, label }) => <option key={label} value={value ?? ""}>{label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CollectionState>
        ) : <p className="ui-state">请选择点名日期。</p>}
      </div>
    </section>
  );
}
