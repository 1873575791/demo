import { Link, NavLink, Outlet } from "react-router-dom";
import { demoNavigation } from "@/routes/index";
import Brand from "./Brand";
import "./App.scss";

export default function App() {
  return (
    <div className="site-shell">
      <header className="site-header">
        <div className="ui-container site-header-inner">
          <Brand />
          <Link to="/" className="site-return">返回管理台 <span aria-hidden="true">↗</span></Link>
        </div>
      </header>
      <main className="ui-container site-main">
        <h1 className="ui-title ui-page-heading">交互示例</h1>
        <nav className="ui-panel site-tabs example-tabs" aria-label="原有示例">
          {demoNavigation.map(({ path, name }) => (
            <NavLink key={path} to={path} end className="site-tab">{name}</NavLink>
          ))}
        </nav>
        <div className="ui-panel example-stage">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
