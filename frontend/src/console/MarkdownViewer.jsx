import { useCallback, useDeferredValue, useRef, useState } from "react";
import Markdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import "highlight.js/styles/github-dark.css";

const sampleMarkdown = `# Markdown 文档

在左侧输入 Markdown，右侧会实时展示渲染结果。

## 常用格式

- **粗体文本**与*斜体文本*
- [链接](https://www.example.com)
- 行内代码 \`const ready = true\`

> 这是一段引用内容。

| 功能 | 状态 |
| --- | --- |
| 实时预览 | 已开启 |
| GFM 表格 | 已支持 |
| 代码高亮 | 已支持 |

\`\`\`javascript
function greet(name) {
  return \`Hello, \${name}!\`;
}
\`\`\`
`;

const remarkPlugins = [remarkGfm];
const rehypePlugins = [[rehypeHighlight, { ignoreMissing: true }]];
const components = {
  a: ({ node, children, ...props }) => (
    <a {...props} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  table: ({ node, children, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props}>{children}</table>
    </div>
  ),
};
const action = "ui-button ui-button-secondary";

export default function MarkdownViewer() {
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [activePane, setActivePane] = useState("editor");
  const [error, setError] = useState("");
  const preview = useDeferredValue(content);
  const fileInputRef = useRef(null);

  const loadFile = useCallback((file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".md")) {
      setError("请选择 .md 格式的文件。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setContent(String(reader.result ?? ""));
      setFileName(file.name);
      setActivePane("preview");
      setError("");
    };
    reader.onerror = () => setError("文件读取失败，请重新选择。");
    reader.readAsText(file);
  }, []);

  return (
    <section aria-labelledby="markdown-title">
      <div className="ui-page-heading flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 id="markdown-title" className="ui-title">
            Markdown 预览
          </h1>
          <p className="ui-description">
            在浏览器内编辑、导入和预览 Markdown。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={action}
            onClick={() => {
              setContent(sampleMarkdown);
              setFileName("");
              setError("");
            }}
          >
            载入示例
          </button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            导入 .md
          </button>
          <button
            type="button"
            className={`${action} ui-button-danger`}
            disabled={!content}
            onClick={() => {
              setContent("");
              setFileName("");
              setActivePane("editor");
              setError("");
            }}
          >
            清空
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,text/markdown"
            aria-label="导入 Markdown 文件"
            hidden
            onChange={(event) => {
              loadFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="ui-notice ui-notice-error">
          {error}
        </p>
      ) : null}
      <div className="ui-panel markdown-workbench">
        <div
          className="markdown-tabs grid grid-cols-2 gap-2 md:hidden"
          aria-label="视图切换"
        >
          {[
            { id: "editor", label: "编辑" },
            { id: "preview", label: "预览" },
          ].map((pane) => (
            <button
              key={pane.id}
              type="button"
              aria-pressed={activePane === pane.id}
              onClick={() => setActivePane(pane.id)}
              className="site-tab justify-center"
            >
              {pane.label}
            </button>
          ))}
        </div>
        <div className="grid min-h-[445px] md:h-[min(68vh,800px)] md:grid-cols-2">
          <section
            aria-label="Markdown 输入"
            className={`${activePane === "editor" ? "flex" : "hidden"} markdown-editor min-h-0 min-w-0 flex-col md:flex`}
            onDrop={(event) => {
              event.preventDefault();
              loadFile(event.dataTransfer.files?.[0]);
            }}
            onDragOver={(event) => event.preventDefault()}
          >
            <div className="markdown-pane-header">
              <span title={fileName || undefined}>{fileName || "Markdown 源文档"}</span>
              <span className="shrink-0 font-mono">
                {content ? content.split("\n").length : 0} 行 · {content.length}{" "}
                字符
              </span>
            </div>
            <textarea
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setFileName("");
              }}
              placeholder={
                "输入 Markdown，或将 .md 文件拖到此处…"
              }
              aria-label="Markdown 内容"
              spellCheck="false"
              className="markdown-textarea min-h-[390px] w-full min-w-0 flex-1 resize-none p-5 font-mono text-base leading-7 md:min-h-0"
            />
          </section>
          <section
            aria-label="文档预览"
            className={`${activePane === "preview" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col md:flex`}
          >
            <div className="markdown-pane-header">
              <span>实时预览</span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-5 sm:p-7">
              {preview.trim() ? (
                <article className="prose prose-sm prose-slate max-w-none break-words md:prose-base prose-headings:tracking-tight prose-a:text-blue-800 prose-pre:bg-slate-950 prose-pre:text-slate-100 prose-code:before:content-none prose-code:after:content-none [&_pre_code.hljs]:bg-transparent [&_pre_code.hljs]:p-0 [&_th]:min-w-[100px] [&_td]:min-w-[100px] [&_th]:px-3 [&_td]:px-3">
                  <Markdown
                    remarkPlugins={remarkPlugins}
                    rehypePlugins={rehypePlugins}
                    components={components}
                  >
                    {preview}
                  </Markdown>
                </article>
              ) : (
                <div className="markdown-empty">
                  <strong>
                    暂无可预览内容
                  </strong>
                  <p>
                    开始输入，或从工具栏载入一份文档。
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}
