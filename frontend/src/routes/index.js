import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";
import Console, { consolePageRoutes, legacyExamplePaths } from "@/console/Console";

const App = lazy(() => import("@/App"));
const Context = lazy(() => import("@/components/Context"));
const ImageList = lazy(() => import("@/components/ImageList"));
const Text3D = lazy(() => import("@/components/Text3D"));
const Regular = lazy(() => import("@/components/Regular"));
const example = (element) => (
  <Suspense fallback={<p>正在载入示例…</p>}>{element}</Suspense>
);

export const routes = [
  {
    path: "/",
    element: <Console />,
    children: [
      { path: "login", element: <></> },
      ...consolePageRoutes,
      ...legacyExamplePaths.map((path) => ({ path, element: <Navigate to={`/examples/${path}`} replace /> })),
      {
        path: "examples",
        element: example(<App />),
        children: [
          { index: true, element: example(<Context />) },
          { path: "imageList", element: example(<ImageList />) },
          { path: "text3D", element: example(<Text3D />) },
          { path: "regular", element: example(<Regular />) },
        ],
      },
    ],
  },
];

export default createBrowserRouter(routes);
