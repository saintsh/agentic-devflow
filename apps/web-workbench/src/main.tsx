import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { RouterProvider } from "./lib/router";
import { ToastProvider } from "./components/Feedback";
import "./styles.css";
import "./workbench.css";
import "./delivery.css";
import "./workspace-tools.css";
import "./flow.css";
import "./presence.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider><ToastProvider><App /></ToastProvider></RouterProvider>
  </StrictMode>
);
