import { Component, lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import PublicEngineGate from "./PublicEngineGate.jsx";
import { reportAppError, startAppErrorReporting } from "./appErrorReporter.js";

const isStandaloneApp =
  window.matchMedia?.("(display-mode: standalone)")?.matches ||
  window.navigator.standalone === true;
document.documentElement.classList.toggle("sayup-standalone", isStandaloneApp);

const isAdminHostname = window.location.hostname === "sayup-admin.vercel.app";
const isAdminRoute =
  isAdminHostname ||
  window.location.pathname.replace(/\/+$/, "") === "/admin";

if (isAdminRoute) {
  document.documentElement.classList.add("private-room-admin-active");
  document.body.classList.add("private-room-admin-active");
  document.title = "SayUp Admin";

  const manifestLink =
    document.querySelector('link[rel="manifest"]') ||
    document.head.appendChild(document.createElement("link"));
  manifestLink.setAttribute("rel", "manifest");
  manifestLink.setAttribute("href", "/admin-manifest.webmanifest");

  const appTitle = document.querySelector(
    'meta[name="apple-mobile-web-app-title"]'
  );
  appTitle?.setAttribute("content", "SayUp Admin");

  document
    .querySelector('link[rel="apple-touch-icon"]')
    ?.setAttribute("href", "/admin-apple-touch-icon.png");
  document
    .querySelector('link[rel="icon"]')
    ?.setAttribute("href", "/admin-favicon-32x32.png");
  document
    .querySelector('link[rel="shortcut icon"]')
    ?.setAttribute("href", "/admin-favicon.ico");

  const themeColor = document.querySelector('meta[name="theme-color"]');
  themeColor?.setAttribute("content", "#0f766e");
}

if (!isAdminRoute) {
  startAppErrorReporting();
  document.addEventListener("invalid", () => reportAppError("visibleValidation"), true);
}

class PublicAppBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { reportAppError("appCrash"); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="sayup-launch-status" role="alert">
      <h1>SayUp couldn't load this page.</h1>
      <a href="/">Try again</a>
    </main>;
  }
}

// Start downloading the app while the lightweight Engine gate connects.
const screenModule = isAdminRoute ? import("./AdminDashboard.jsx") : import("./App.jsx");
const Screen = lazy(() => screenModule);
const apiBase = import.meta.env.VITE_API_BASE_URL || "http://localhost:4000";
const loading = (
  <main className="sayup-launch-brand" aria-busy="true" aria-label={isAdminRoute ? "SayUp Admin" : "SayUp"}>
    <img src="/pwa-192x192.png" alt="" width="74" height="74" />
  </main>
);

if ("serviceWorker" in navigator) {
  // Never reload an active document when a worker takes control. New versions
  // wait until all app windows close; chats, calls and drafts keep their state.
  const checkForSavedAppUpdate = () => {
    navigator.serviceWorker
      .getRegistration()
      .then((registration) => registration?.update())
      .catch(() => {});
  };

  window.addEventListener("pageshow", checkForSavedAppUpdate);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForSavedAppUpdate();
  });
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    {isAdminRoute ? (
      <Suspense fallback={loading}>
        <Screen API_BASE={apiBase} onBack={() => {
          window.location.href = isAdminHostname ? "https://sayup-chat.vercel.app/" : "/";
        }} />
      </Suspense>
    ) : (
      <PublicAppBoundary>
        <PublicEngineGate apiBase={apiBase}>
          <Suspense fallback={loading}><Screen /></Suspense>
        </PublicEngineGate>
      </PublicAppBoundary>
    )}
  </StrictMode>
);
