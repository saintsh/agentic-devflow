import { StrictMode, lazy, Suspense } from "react";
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

const Product = lazy(() => import("./views/ProductDelivery"));
const Enterprise = lazy(() => import("./views/EnterpriseView"));
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {document.querySelector('meta[name="delivery-product"]') ? (
      <Suspense fallback={<p>正在加载需求工作台…</p>}><Product /></Suspense>
    ) : document.querySelector('meta[name="delivery-enterprise"]') ? (
      <Suspense fallback={<p>正在加载企业工作台…</p>}>
        <Enterprise />
      </Suspense>
    ) : (
      <RouterProvider><ToastProvider><App /></ToastProvider></RouterProvider>
    )}
  </StrictMode>
);
