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
const action =
  "min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-40";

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
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 id="markdown-title" className="text-2xl font-bold text-slate-950">
            Markdown 预览
          </h1>
          <p className="mt-2 break-all text-sm text-slate-500">
            {fileName || "未命名文档"} · 内容仅在当前浏览器中处理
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
            className={action}
            onClick={() => fileInputRef.current?.click()}
          >
            导入 .md
          </button>
          <button
            type="button"
            className={`${action} text-red-700`}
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
        <p role="alert" className="mb-4 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div
          className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-100 p-2 md:hidden"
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
              className={`min-h-[44px] rounded-lg text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 ${activePane === pane.id ? "bg-white text-indigo-700 shadow-sm" : "text-slate-600"}`}
            >
              {pane.label}
            </button>
          ))}
        </div>
        <div className="grid min-h-[520px] md:h-[min(72vh,900px)] md:grid-cols-2">
          <section
            aria-label="Markdown 输入"
            className={`${activePane === "editor" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col bg-slate-50 md:flex md:border-r md:border-slate-200`}
            onDrop={(event) => {
              event.preventDefault();
              loadFile(event.dataTransfer.files?.[0]);
            }}
            onDragOver={(event) => event.preventDefault()}
          >
            <div className="flex min-h-[44px] items-center justify-between gap-3 border-b border-slate-200 px-4 text-xs font-semibold text-slate-500">
              <span>Markdown 输入</span>
              <span>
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
                "在这里输入 Markdown 内容，或拖入 .md 文件…\n\n# 标题\n\n开始编写你的文档。"
              }
              aria-label="Markdown 内容"
              spellCheck="false"
              className="min-h-[470px] w-full min-w-0 flex-1 resize-none bg-transparent p-5 font-mono text-base leading-7 text-slate-800 outline-none placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-300 md:min-h-0"
            />
          </section>
          <section
            aria-label="文档预览"
            className={`${activePane === "preview" ? "flex" : "hidden"} min-h-0 min-w-0 flex-col md:flex`}
          >
            <div className="flex min-h-[44px] items-center justify-between border-b border-slate-200 px-4 text-xs font-semibold text-slate-500">
              <span>文档预览</span>
              <span>实时渲染</span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-5 sm:p-7">
              {preview.trim() ? (
                <article className="prose prose-slate max-w-none break-words prose-headings:tracking-tight prose-a:text-indigo-600 prose-pre:bg-slate-950 prose-pre:text-slate-100 prose-code:before:content-none prose-code:after:content-none [&_pre_code.hljs]:bg-transparent [&_pre_code.hljs]:p-0 [&_th]:min-w-[100px] [&_td]:min-w-[100px] [&_th]:px-3 [&_td]:px-3">
                  <Markdown
                    remarkPlugins={remarkPlugins}
                    rehypePlugins={rehypePlugins}
                    components={components}
                  >
                    {preview}
                  </Markdown>
                </article>
              ) : (
                <div className="flex min-h-[400px] flex-col items-center justify-center text-center text-slate-400">
                  <span
                    aria-hidden="true"
                    className="mb-4 rounded-xl border border-slate-200 px-4 py-3 font-mono text-xl"
                  >
                    M↓
                  </span>
                  <strong className="text-base font-semibold text-slate-600">
                    预览区域
                  </strong>
                  <p className="mt-2 text-sm leading-6">
                    输入 Markdown 内容后，渲染结果会显示在这里。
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
