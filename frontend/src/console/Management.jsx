import { useEffect, useState } from "react";
import { request } from "./api";
import { useAppMessage } from "./MessageProvider";

const secondary = "ui-button ui-button-secondary";
const roles = { admin: "管理员", teacher: "教师" };

export function useCollection(path, key, onSessionExpired) {
  const message = useAppMessage();
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setResult({ path, attempt, items: key ? data[key] : data });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else {
          setResult({ path, attempt, failed: true });
          message.error(error.message);
        }
      });
    return () => controller.abort();
  }, [path, key, attempt, message, onSessionExpired]);

  const current =
    result?.path === path && result.attempt === attempt ? result : null;
  return {
    items: current?.items,
    failed: current?.failed,
    retry: () => setAttempt((value) => value + 1),
    updateItems: (update) =>
      setResult((previous) =>
        previous?.path === path &&
        previous.attempt === attempt &&
        previous.items
          ? { ...previous, items: update(previous.items) }
          : previous,
      ),
  };
}

export function CollectionState({ collection, empty, children }) {
  if (collection.failed) {
    return (
      <div className="ui-state">
        <button type="button" className={secondary} onClick={collection.retry}>
          重新加载
        </button>
      </div>
    );
  }
  if (!collection.items)
    return (
      <p className="ui-state" role="status">
        正在加载…
      </p>
    );
  if (!collection.items.length)
    return <div className="ui-state text-slate-600">{empty}</div>;
  return children;
}

function RoleRow({ user, own, pending, onSave }) {
  const [role, setRole] = useState(user.role);
  return (
    <tr>
      <th scope="row">
        {user.username}
        {own && (
          <span className="ml-3 text-xs font-normal text-slate-600">
            当前账号
          </span>
        )}
      </th>
      <td>{roles[user.role]}</td>
      <td>
        <form
          className="management-row-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(user.username, role);
          }}
        >
          <select
            className="ui-input"
            aria-label={`${user.username} 的角色`}
            value={role}
            disabled={Boolean(pending)}
            onChange={(event) => setRole(event.target.value)}
          >
            {Object.entries(roles).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button
            className={secondary}
            disabled={Boolean(pending) || role === user.role}
            type="submit"
          >
            {pending === user.username ? "保存中…" : "保存角色"}
          </button>
        </form>
      </td>
    </tr>
  );
}

export function UserManagement({ profile, onRoleChange, onSessionExpired }) {
  const message = useAppMessage();
  const users = useCollection("/api/users", "users", onSessionExpired);
  const [pending, setPending] = useState(null);

  async function saveRole(username, role) {
    if (pending) return;
    setPending(username);
    try {
      const updated = await request("/api/users/role", {
        data: { username, role },
        csrf: profile.csrf,
      });
      users.updateItems((items) =>
        items.map((user) =>
          user.username === updated.username ? updated : user,
        ),
      );
      onRoleChange(updated);
      message.success(
        `已将 ${updated.username} 的角色更新为${roles[updated.role]}。`,
      );
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else message.error(error.message);
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="users-heading">
      <h1 className="ui-title ui-page-heading" id="users-heading">
        用户管理
      </h1>
      <div className="ui-panel management-table-wrap">
        <CollectionState collection={users} empty="暂无账号。">
          <table className="management-table" aria-labelledby="users-heading">
            <thead>
              <tr>
                <th scope="col">账号</th>
                <th scope="col">当前角色</th>
                <th scope="col">调整角色</th>
              </tr>
            </thead>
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
