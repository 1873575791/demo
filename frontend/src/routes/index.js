import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";
import Console from "@/console/Console";

const App = lazy(() => import("@/App"));
const Context = lazy(() => import("@/components/Context"));
const ImageList = lazy(() => import("@/components/ImageList"));
const Text3D = lazy(() => import("@/components/Text3D"));
const Regular = lazy(() => import("@/components/Regular"));
const example = (element) => (
  <Suspense fallback={<p>正在载入示例…</p>}>{element}</Suspense>
);

export const demoNavigation = [
  { path: "/examples", name: "Context 状态" },
  { path: "/examples/imageList", name: "图片列表" },
  { path: "/examples/text3D", name: "3D 文字" },
  { path: "/examples/regular", name: "文本效果" },
];

export const routes = [
  { path: "/", element: <Console /> },
  { path: "/login", element: <Console /> },
  { path: "/subscription", element: <Console /> },
  { path: "/markdown", element: <Console /> },
  { path: "/chat", element: <Console /> },
  {
    path: "/imageList",
    element: <Navigate to="/examples/imageList" replace />,
  },
  { path: "/text3D", element: <Navigate to="/examples/text3D" replace /> },
  { path: "/regular", element: <Navigate to="/examples/regular" replace /> },
  {
    path: "/examples",
    element: example(<App />),
    children: [
      { index: true, element: example(<Context />) },
      { path: "imageList", element: example(<ImageList />) },
      { path: "text3D", element: example(<Text3D />) },
      { path: "regular", element: example(<Regular />) },
    ],
  },
];

export default createBrowserRouter(routes);
