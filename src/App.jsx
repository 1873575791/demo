import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { demoNavigation } from "@/routes/index";

export default function App() {
  const navigate = useNavigate();
  const loc = useLocation();
  const goPath = (path) => {
    navigate(path);
  };
  return (
    <div className="App">
      <nav
        className="mb-5 flex flex-wrap gap-3 border-b p-4"
        aria-label="原有示例"
      >
        {demoNavigation.map((item) => {
          return (
            <button
              type="button"
              className={
                item.path === loc.pathname
                  ? "text-indigo-600"
                  : "text-slate-700"
              }
              key={item.path}
              onClick={() => goPath(item.path)}
            >
              {item.name}
            </button>
          );
        })}
      </nav>
      <Outlet />
    </div>
  );
}
