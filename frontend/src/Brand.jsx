import { Link } from "react-router-dom";

export default function Brand() {
  return (
    <Link to="/" className="site-brand" aria-label="zml-proxy 首页">
      <span className="site-brand-icon" aria-hidden="true">
        <img src="/static/brand/zml-symbol-v1.png" alt="" width="36" height="36" />
      </span>
      <span>zml-proxy</span>
    </Link>
  );
}
