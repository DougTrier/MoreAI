// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./i18n";
import GlobalErrorBoundary from "./components/GlobalErrorBoundary";
import { installConsoleCapture } from "./lib/consoleCapture";

installConsoleCapture();

// Dismiss the HTML-level splash once React is ready to paint
const splash = document.getElementById('splash');
if (splash) requestAnimationFrame(() => splash.classList.add('hide'));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <GlobalErrorBoundary>
      <I18nProvider>
        <App />
      </I18nProvider>
    </GlobalErrorBoundary>
  </React.StrictMode>,
);
