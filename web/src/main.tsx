import { I18nProvider } from "@embra/i18n/react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { loadAppI18n, readInitialLang } from "./i18n-runtime";
import { App } from "./ui";
import "./style.css";

async function mount(): Promise<void> {
  const i18n = await loadAppI18n(readInitialLang());

  // Keep <html lang> in sync with the selected language (fires immediately for the initial lang).
  i18n.lang$.subscribe((lang) => {
    document.documentElement.lang = lang;
  });

  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </I18nProvider>,
  );
}

void mount();
