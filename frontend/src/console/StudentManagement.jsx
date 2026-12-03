import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { CollectionState, Notice, useCollection } from "./Management";

const primary = "ui-button ui-button-primary";
const secondary = "ui-button ui-button-secondary";
const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function ClassTabs({ classes, active, onChange }) {
  function moveFocus(event) {
    const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'));
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    let next;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = tabs.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    onChange(classes[next]);
    tabs[next].focus();
  }

  return (
    <div className="site-tabs roster-tabs" role="tablist" aria-label="班级" onKeyDown={moveFocus}>
      {classes.map((name, index) => (
        <button
          className="site-tab"
          key={name}
          id={`student-class-${index}`}
          type="button"
          role="tab"
          aria-selected={name === active}
          aria-controls="student-class-roster"
          tabIndex={name === active ? 0 : -1}
          onClick={() => onChange(name)}
        >
          {name || "未分班学生"}
        </button>
      ))}
    </div>
  );
}

function RosterDialog({ mode, student, classes, activeClass, csrf, onClose, onSaved, onSessionExpired }) {
  const dialog = useRef(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const isImport = mode === "import";
  const isClass = mode === "class";
  const title = isClass ? "新建班级" : isImport ? "导入学生" : student ? "编辑学生" : "添加学生";

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const name = (form.get("name") ?? "").trim();
    const className = form.get("className");
    setPending(true);
    setError(null);
    try {
      if (isClass) {
        const created = await request("/api/students/classes", { data: { name }, csrf });
        onSaved(created.name, `已创建班级「${created.name}」。`);
      } else if (isImport) {
        const file = event.currentTarget.elements.namedItem("file").files[0];
        const type = /\.xlsx$/i.test(file?.name) ? xlsxType : /\.csv$/i.test(file?.name) ? "text/csv" : null;
        if (!type) throw new Error("请选择 Excel（.xlsx）或 CSV 文件。");
        if (!file.size || file.size > 1024 * 1024) throw new Error("请选择非空且不超过 1 MB 的表格文件。");
        const query = new URLSearchParams({ className });
        const result = await request(`/api/students/import?${query}`, { file: file.slice(0, file.size, type), csrf });
        onSaved(className, result.alreadyImported
          ? `该文件已导入「${className}」，共 ${result.count} 名学生。`
          : `已导入 ${result.count} 名学生到「${className}」。`);
      } else {
        const saved = await request("/api/students", { data: { id: student?.id, name, className }, csrf });
        onSaved(saved.className, student ? "学生信息已更新。" : "学生已添加。");
      }
    } catch (failure) {
      if (failure.status === 401) onSessionExpired();
      else setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="ui-panel confirm-dialog"
      aria-labelledby="roster-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}
    >
      <h2 id="roster-dialog-title" className="ui-section-title">{title}</h2>
      <form className="roster-dialog-fields" onSubmit={submit}>
        {!isImport && (
          <label>
            <span className="ui-label">{isClass ? "班级名称" : "姓名"}</span>
            <input className="ui-input" name="name" required maxLength={60} defaultValue={student?.name} disabled={pending} />
          </label>
        )}
        {!isClass && (
          <label>
            <span className="ui-label">{isImport ? "导入到班级" : "班级"}</span>
            <select className="ui-input" name="className" required defaultValue={student ? student.className : activeClass} disabled={pending}>
              <option value="" disabled>请选择班级</option>
              {classes.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        )}
        {isImport && (
          <div>
            <label className="ui-label" htmlFor="roster-import-file">表格文件</label>
            <input className="ui-input" id="roster-import-file" name="file" type="file" accept=".xlsx,.csv" required disabled={pending} aria-describedby="roster-file-format" />
            <span className="roster-file-format" id="roster-file-format">支持 .xlsx 和 .csv，首行需有「姓名」列。Excel 仅读取第一个工作表。每次最多导入 1,000 人，文件上限 1 MB。</span>
          </div>
        )}
        {error && <Notice notice={{ text: error, error: true }} />}
        <div className="roster-toolbar">
          <button className={secondary} type="button" disabled={pending} onClick={onClose}>取消</button>
          <button className={primary} type="submit" disabled={pending}>{pending ? "处理中…" : isImport ? "确认导入" : "保存"}</button>
        </div>
      </form>
    </dialog>
  );
}

export default function StudentManagement({ csrf, onSessionExpired }) {
  const roster = useCollection("/api/students", null, onSessionExpired);
  const [selected, setSelected] = useState(null);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState(null);
  const [notice, setNotice] = useState(null);
  const classes = roster.items?.classes ?? [];
  const tabs = roster.items?.students.some((student) => !student.className) ? [...classes, ""] : classes;
  const activeClass = tabs.includes(selected) ? selected : tabs[0];
  const hasClasses = classes.length > 0;
  const keyword = search.trim().toLowerCase();
  const visible = roster.items?.students.filter(({ name, className }) => (
    className === activeClass && name.toLowerCase().includes(keyword)
  ));

  function selectClass(className) {
    setSelected(className);
    setSearch("");
    setNotice(null);
  }

  function saved(className, text) {
    setSelected(className);
    setSearch("");
    setEditor(null);
    setNotice({ text });
    roster.retry();
  }

  const createClassButton = (
    <button className={hasClasses ? secondary : primary} type="button" onClick={() => setEditor({ mode: "class" })}>
      新建班级
    </button>
  );

  return (
    <section aria-labelledby="students-heading">
      <h1 className="ui-title ui-page-heading" id="students-heading">学生管理</h1>
      <Notice notice={notice} />
      <div className="ui-panel management-table-wrap">
        {tabs.length > 0 && (
          <div className="roster-class-bar" role="group" aria-label="班级切换">
            <ClassTabs classes={tabs} active={activeClass} onChange={selectClass} />
            {hasClasses && createClassButton}
          </div>
        )}
        <div
          id="student-class-roster"
          role={tabs.length ? "tabpanel" : undefined}
          aria-labelledby={tabs.length ? `student-class-${tabs.indexOf(activeClass)}` : undefined}
          tabIndex={tabs.length ? 0 : undefined}
        >
          {hasClasses && (
            <form className="roster-search" role="search" aria-label="学生搜索" onSubmit={(event) => event.preventDefault()}>
              <input
                className="ui-input"
                type="search"
                name="q"
                aria-label="按姓名搜索"
                placeholder="按姓名搜索"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="roster-toolbar">
                <button className={secondary} type="button" onClick={() => setEditor({ mode: "import" })}>导入学生</button>
                <button className={primary} type="button" onClick={() => setEditor({ mode: "student" })}>添加学生</button>
              </div>
            </form>
          )}
          {roster.items && !hasClasses && (
            <div className="ui-state roster-empty">
              <p>{tabs.length ? "请先新建班级，再为历史学生分班。" : "请先新建班级，再添加或导入学生。"}</p>
              {createClassButton}
            </div>
          )}
          {(!roster.items || tabs.length > 0) && (
            <CollectionState collection={{ ...roster, items: visible }} empty={keyword ? "没有找到匹配的学生。" : "该班级暂无学生。"}>
              <table className="management-table" aria-label="学生名册">
                <thead><tr><th scope="col">姓名</th><th scope="col">操作</th></tr></thead>
                <tbody>
                  {visible?.map((student) => (
                    <tr key={student.id}>
                      <th scope="row">{student.name}</th>
                      <td>
                        <button className={secondary} type="button" disabled={!hasClasses} aria-label={`编辑 ${student.name}`} onClick={() => setEditor({ mode: "student", student })}>编辑</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CollectionState>
          )}
        </div>
      </div>
      {editor && (
        <RosterDialog
          {...editor}
          activeClass={activeClass || classes[0] || ""}
          classes={classes}
          csrf={csrf}
          onClose={() => setEditor(null)}
          onSaved={saved}
          onSessionExpired={onSessionExpired}
        />
      )}
    </section>
  );
}
