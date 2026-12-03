import React from "react";
import ReactDOM from "react-dom/client";
import { Provider } from "react-redux";
import { RouterProvider } from "react-router-dom";
import { MessageProvider } from "./console/MessageProvider";
import store from "@/store";
import router from "@/routes/index";
import "./index.css";

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <Provider store={store}>
      <MessageProvider>
        <RouterProvider router={router} />
      </MessageProvider>
    </Provider>
  </React.StrictMode>,
);
