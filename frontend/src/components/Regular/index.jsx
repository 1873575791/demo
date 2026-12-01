import "./index.scss";

export default function Regular() {
  return (
    <section aria-labelledby="text-demo-title">
      <h2 id="text-demo-title" className="ui-section-title">图文环绕与下划线</h2>
      <div className="text-effect">
        <img src="/static/brand/zml-symbol-v1.png" alt="zml-proxy 标志" width="104" height="104" />
        <p>
          <span tabIndex={0}>将指针移到这一段文字上，或用键盘聚焦，查看渐变下划线。</span>
          图片左浮动时，段落会贴合图片周围。圆形轮廓由 CSS 的 shape-outside 属性控制，
          正文仍然保留正常的阅读顺序。
        </p>
      </div>
    </section>
  );
}
