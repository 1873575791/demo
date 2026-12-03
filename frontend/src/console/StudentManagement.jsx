import { useState } from "react";
import {
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Progress,
  Select,
  Spin,
  Table,
  Tabs,
  Upload,
} from "antd";
import { request } from "./api";
import { useCollection } from "./Management";
import { useAppMessage } from "./MessageProvider";

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_FILE_SIZE = 1024 * 1024;
// The gateway limits request bodies to 4 KiB. Older servers accept JSON chunks.
const GATEWAY_BODY_BYTES = 4096;
const CHUNK_BYTES = 2880;
const UPLOAD_CONCURRENCY = 6;
const tabKey = (name) => `class:${name}`;

function spreadsheetType(name) {
  if (/\.xlsx$/i.test(name)) return XLSX_TYPE;
  if (/\.csv$/i.test(name)) return "text/csv";
  return null;
}

async function sendChunk(path, options) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await request(path, options);
    } catch (error) {
      if (attempt >= 2 || (error.status && error.status < 500)) throw error;
    }
  }
}

async function readBytes(file) {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  // Older engines (and jsdom) lack Blob.arrayBuffer; FileReader covers them.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

async function uploadRoster(file, className, csrf, onProgress) {
  const contentType = spreadsheetType(file.name);
  if (file.size <= GATEWAY_BODY_BYTES) {
    const query = new URLSearchParams({ className });
    try {
      return await request(`/api/students/import?${query}`, {
        file: file.slice(0, file.size, contentType),
        csrf,
      });
    } catch (error) {
      if (error.status !== 413) throw error;
    }
  }

  const kind = contentType === XLSX_TYPE ? "xlsx" : "csv";
  const session = await request("/api/students/import/start", {
    data: { className, size: file.size, kind, binary: true },
    csrf,
  });
  const bytes = session.binary ? null : await readBytes(file);
  const chunkBytes = session.chunkBytes || CHUNK_BYTES;
  const path = "/api/students/import/chunk";
  let next = 0;
  let received = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < session.chunks) {
      const index = next++;
      const offset = index * chunkBytes;
      try {
        if (session.binary) {
          const query = new URLSearchParams({ uploadId: session.uploadId, index });
          const chunk = file.slice(offset, offset + chunkBytes, "application/octet-stream");
          await sendChunk(`${path}?${query}`, { file: chunk, csrf });
        } else {
          const chunk = bytes.subarray(offset, offset + chunkBytes);
          await sendChunk(path, {
            data: { uploadId: session.uploadId, index, data: btoa(String.fromCharCode(...chunk)) },
            csrf,
          });
        }
      } catch (error) {
        failed = true;
        throw error;
      }
      received += 1;
      if (!failed) onProgress(Math.round((received / session.chunks) * 100));
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(UPLOAD_CONCURRENCY, session.chunks) },
      worker,
    ),
  );
  return request("/api/students/import/finish", {
    data: { uploadId: session.uploadId },
    csrf,
  });
}

function RosterDialog({
  editor,
  classes,
  activeClass,
  csrf,
  onClose,
  onSaved,
  onSessionExpired,
}) {
  const { mode, student, className: deletedClass } = editor;
  const message = useAppMessage();
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState(null);
  const isClass = mode === "class";
  const isImport = mode === "import";
  const isClassDeletion = mode === "delete-class";
  const isStudentDeletion = mode === "delete-student";
  const isDelete = isClassDeletion || isStudentDeletion;
  const title =
    {
      class: "新建班级",
      import: "导入学生",
      "delete-class": "删除班级",
      "delete-student": "删除学生",
    }[mode] ?? (student ? "编辑学生" : "添加学生");

  async function submit({ name, className, files } = {}) {
    if (pending) return;
    setPending(true);
    try {
      if (isStudentDeletion) {
        await request("/api/students/delete", {
          data: { id: student.id },
          csrf,
        });
        onSaved(student.className, `已删除学生「${student.name}」。`);
      } else if (isClassDeletion) {
        const removed = await request("/api/students/classes/delete", {
          data: { name: deletedClass },
          csrf,
        });
        const moved = removed.unassignedCount;
        onSaved(
          moved ? "" : null,
          moved
            ? `已删除「${removed.name}」，${moved} 名学生已移至未分班。`
            : `已删除班级「${removed.name}」。`,
        );
      } else if (isClass) {
        const created = await request("/api/students/classes", {
          data: { name: name.trim() },
          csrf,
        });
        onSaved(created.name, `已创建班级「${created.name}」。`);
      } else if (isImport) {
        const file = files[0].originFileObj ?? files[0];
        setProgress(0);
        const result = await uploadRoster(file, className, csrf, setProgress);
        if (result.alreadyImported) {
          onSaved(
            className,
            `该文件已导入「${className}」，共 ${result.count} 名学生。`,
            "info",
          );
        } else {
          onSaved(
            className,
            `已导入 ${result.count} 名学生到「${className}」。`,
          );
        }
      } else {
        const saved = await request("/api/students", {
          data: { id: student?.id, name: name.trim(), className },
          csrf,
        });
        onSaved(saved.className, student ? "学生信息已更新。" : "学生已添加。");
      }
    } catch (error) {
      if (error.status === 401) onSessionExpired();
      else message.error(error.message);
    } finally {
      setPending(false);
      setProgress(null);
    }
  }

  function selectFile(file) {
    if (!spreadsheetType(file.name)) {
      message.warning("请选择 Excel（.xlsx）或 CSV 文件。");
      return Upload.LIST_IGNORE;
    }
    if (!file.size || file.size > MAX_FILE_SIZE) {
      message.warning("请选择非空且不超过 1 MB 的表格文件。");
      return Upload.LIST_IGNORE;
    }
    return false;
  }

  return (
    <Modal
      open
      centered
      title={title}
      width={480}
      getContainer={false}
      confirmLoading={pending}
      closable={!pending}
      mask={{ closable: !pending }}
      keyboard={!pending}
      cancelButtonProps={{ disabled: pending }}
      okButtonProps={
        isDelete
          ? { danger: true }
          : { htmlType: "submit", form: "student-roster-form" }
      }
      okText={
        isDelete
          ? "确认删除"
          : isImport
            ? progress === null
              ? "确认导入"
              : `上传中 ${progress}%`
            : "保存"
      }
      cancelText="取消"
      onOk={isDelete ? () => submit() : undefined}
      onCancel={() => {
        if (!pending) onClose();
      }}
    >
      {isDelete ? (
        <div className="roster-delete-copy">
          {isStudentDeletion ? (
            <>
              <p>确定从名册中删除学生「{student.name}」吗？</p>
              <p>已有课堂抽人记录会保留。</p>
            </>
          ) : (
            <>
              <p>确定删除班级「{deletedClass}」吗？</p>
              <p>该班学生会移到「未分班学生」，已有课堂抽人记录会保留。</p>
            </>
          )}
        </div>
      ) : (
        <Form
          className="roster-entry-form"
          id="student-roster-form"
          layout="vertical"
          disabled={pending}
          initialValues={{
            name: student?.name,
            className: student
              ? student.className || undefined
              : activeClass || undefined,
          }}
          onFinish={submit}
        >
          {!isImport && (
            <Form.Item
              name="name"
              label={isClass ? "班级名称" : "姓名"}
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: isClass ? "请输入班级名称" : "请输入学生姓名",
                },
              ]}
            >
              <Input
                maxLength={60}
                placeholder={isClass ? "输入班级名称" : "输入姓名"}
              />
            </Form.Item>
          )}
          {!isClass && (
            <Form.Item
              name="className"
              label={isImport ? "导入到班级" : "班级"}
              rules={[{ required: true, message: "请选择班级" }]}
            >
              <Select
                options={classes.map((label) => ({ value: label, label }))}
                placeholder="请选择班级"
              />
            </Form.Item>
          )}
          {isImport && (
            <Form.Item
              name="files"
              label="表格文件"
              valuePropName="fileList"
              getValueFromEvent={({ fileList }) => fileList}
              rules={[
                {
                  required: true,
                  type: "array",
                  min: 1,
                  message: "请选择要导入的表格",
                },
              ]}
              extra="支持 .xlsx 和 .csv，首行需有「姓名」列。Excel 仅读取第一个工作表。每次最多导入 1,000 人，文件上限 1 MB。"
            >
              <Upload
                accept=".xlsx,.csv"
                maxCount={1}
                beforeUpload={selectFile}
                aria-label="表格文件"
              >
                <Button>选择表格文件</Button>
              </Upload>
            </Form.Item>
          )}
          {isImport && progress !== null && (
            <Progress percent={progress} size="small" status="active" />
          )}
        </Form>
      )}
    </Modal>
  );
}

export default function StudentManagement({ csrf, onSessionExpired }) {
  const message = useAppMessage();
  const roster = useCollection("/api/students", null, onSessionExpired);
  const [selected, setSelected] = useState(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [editor, setEditor] = useState(null);
  const classes = roster.items?.classes ?? [];
  const hasClasses = classes.length > 0;
  const hasUnassigned = roster.items?.students.some(
    ({ className }) => !className,
  );
  const tabs = hasUnassigned ? [...classes, ""] : classes;
  const activeClass = tabs.includes(selected) ? selected : tabs[0];
  const keyword = search.trim().toLowerCase();
  const classStudents =
    roster.items?.students.filter(
      ({ className }) => className === activeClass,
    ) ?? [];
  const visibleStudents = classStudents.filter(({ name }) =>
    name.toLowerCase().includes(keyword),
  );
  // Keep the current page inside the range after deletes or filtering.
  const pageCount = Math.max(1, Math.ceil(visibleStudents.length / pageSize));
  const current = Math.min(page, pageCount);

  function saved(className, text, type = "success") {
    setSelected(className);
    setSearch("");
    setPage(1);
    setEditor(null);
    message[type](text);
    roster.retry();
  }

  const newClass = (type = "default") => (
    <Button type={type} onClick={() => setEditor({ mode: "class" })}>
      新建班级
    </Button>
  );
  const columns = [
    { title: "姓名", dataIndex: "name", rowScope: "row" },
    {
      title: "操作",
      key: "actions",
      width: 148,
      align: "right",
      render: (_, student) => (
        <div className="roster-row-actions">
          <Button
            type="link"
            size="small"
            aria-label={`编辑 ${student.name}`}
            disabled={!hasClasses}
            onClick={() => setEditor({ mode: "student", student })}
          >
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            danger
            aria-label={`删除 ${student.name}`}
            onClick={() => setEditor({ mode: "delete-student", student })}
          >
            删除
          </Button>
        </div>
      ),
    },
  ];

  const classRoster = (
    <>
      {hasClasses ? (
        <Form className="roster-search" role="search" aria-label="学生搜索">
          <Input
            className="roster-search-field"
            type="search"
            allowClear
            aria-label="按姓名搜索"
            placeholder="按姓名搜索"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </Form>
      ) : (
        hasUnassigned && (
          <div className="roster-empty-action">
            <p>请先新建班级，再为历史学生分班。</p>
            {newClass("primary")}
          </div>
        )
      )}
      <Table
        className="roster-table"
        aria-label="学生名册"
        rowKey="id"
        columns={columns}
        dataSource={visibleStudents}
        scroll={{ y: "min(26rem, 60vh)" }}
        pagination={{
          current,
          pageSize,
          hideOnSinglePage: true,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (total, range) =>
            `第 ${range[0]}-${range[1]} 名 · 共 ${total} 名`,
          onChange: (next, size) => {
            setPageSize(size);
            setPage(size === pageSize ? next : 1);
          },
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                keyword ? "没有找到匹配的学生。" : "该班级暂无学生。"
              }
            >
              {keyword && (
                <Button
                  onClick={() => {
                    setSearch("");
                    setPage(1);
                  }}
                >
                  清空搜索
                </Button>
              )}
            </Empty>
          ),
        }}
      />
      {classStudents.length > 0 && (
        <p className="roster-count">
          {keyword
            ? `显示 ${visibleStudents.length} / ${classStudents.length} 名学生`
            : `共 ${classStudents.length} 名学生`}
        </p>
      )}
    </>
  );

  return (
    <section aria-labelledby="students-heading">
      <header className="ui-page-heading roster-heading">
        <h1 className="ui-title" id="students-heading">
          学生管理
        </h1>
        {roster.items && (
          <p className="roster-summary">
            {classes.length} 个班级 <span aria-hidden="true">·</span>{" "}
            {roster.items.students.length} 名学生
          </p>
        )}
      </header>
      <div className="ui-panel roster-panel">
        {roster.failed ? (
          <div className="ui-state">
            <Button onClick={roster.retry}>重新加载</Button>
          </div>
        ) : !roster.items ? (
          <div className="ui-state" role="status">
            <Spin /> <span>正在加载…</span>
          </div>
        ) : !tabs.length ? (
          <Empty
            className="roster-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="请先新建班级，再添加或导入学生。"
          >
            {newClass("primary")}
          </Empty>
        ) : (
          <Tabs
            className="roster-class-tabs"
            aria-label="班级切换"
            activeKey={tabKey(activeClass)}
            onChange={(key) => {
              setSelected(tabs.find((name) => tabKey(name) === key));
              setSearch("");
              setPage(1);
            }}
            renderTabBar={
              hasClasses
                ? (tabBarProps, TabBar) => (
                    <div className="roster-class-bar">
                      <TabBar {...tabBarProps} />
                      <div
                        className="roster-class-actions"
                        role="group"
                        aria-label="班级操作"
                      >
                        {activeClass && (
                          <Button
                            danger
                            type="text"
                            onClick={() =>
                              setEditor({
                                mode: "delete-class",
                                className: activeClass,
                              })
                            }
                          >
                            删除班级
                          </Button>
                        )}
                        {newClass()}
                        <Button onClick={() => setEditor({ mode: "import" })}>
                          导入学生
                        </Button>
                        <Button
                          type="primary"
                          onClick={() => setEditor({ mode: "student" })}
                        >
                          添加学生
                        </Button>
                      </div>
                    </div>
                  )
                : undefined
            }
            items={tabs.map((name) => ({
              key: tabKey(name),
              label: (
                <span className="roster-tab-name" title={name || undefined}>
                  {name || "未分班学生"}
                </span>
              ),
              children: name === activeClass ? classRoster : null,
            }))}
          />
        )}
      </div>
      {editor && (
        <RosterDialog
          editor={editor}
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
