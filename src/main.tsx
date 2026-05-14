// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./i18n";
import GlobalErrorBoundary from "./components/GlobalErrorBoundary";
import { installConsoleCapture } from "./lib/consoleCapture";

installConsoleCapture();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <GlobalErrorBoundary>
      <I18nProvider>
        <App />
      </I18nProvider>
    </GlobalErrorBoundary>
  </React.StrictMode>,
);
