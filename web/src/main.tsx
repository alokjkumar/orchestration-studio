import { ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TooltipLayer } from "./components/TooltipLayer";
import "./lib/sources";
import "./styles.css";
import { browserStorage } from "./browserStorage";
import { applyThemePreference, readThemePreference } from "./lib/theme";

// Before the first render, so an explicit choice never flashes the other theme.
applyThemePreference(document.documentElement, readThemePreference(browserStorage()));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReactFlowProvider>
      <App />
      <TooltipLayer />
    </ReactFlowProvider>
  </StrictMode>,
);
