import { NavLink, Outlet } from "react-router-dom";
import "./App.scss";

const demoNavigation = [
  { path: "/examples", name: "Context 状态" },
  { path: "/examples/imageList", name: "图片列表" },
  { path: "/examples/text3D", name: "3D 文字" },
  { path: "/examples/regular", name: "文本效果" },
];

export default function App() {
  return (
    <>
      <h1 className="ui-title ui-page-heading">交互示例</h1>
      <nav className="ui-panel site-tabs example-tabs" aria-label="原有示例">
        {demoNavigation.map(({ path, name }) => (
          <NavLink key={path} to={path} end className="site-tab">{name}</NavLink>
        ))}
      </nav>
      <div className="ui-panel example-stage">
        <Outlet />
      </div>
    </>
  );
}
