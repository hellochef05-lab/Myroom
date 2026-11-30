import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [
    react(),

    VitePWA({
      registerType: "prompt",
      injectRegister: "script-defer",

      includeAssets: [
        "favicon.ico",
        "apple-touch-icon.png",
        "admin-manifest.webmanifest",
        "admin-apple-touch-icon.png",
        "admin-favicon-32x32.png",
        "admin-favicon.ico",
        "admin-pwa-192x192.png",
        "admin-pwa-512x512.png",
        "pwa-192x192.png",
        "pwa-512x512.png",
      ],

      manifest: {
        name: "SayUp",
        short_name: "SayUp",
        description:
          "SayUp conversations, calls, media sharing and support.",

        theme_color: "#075e54",
        background_color: "#efeae2",

        display: "standalone",
        orientation: "portrait-primary",

        start_url: "/",
        scope: "/",

        icons: [
          {
            src: "/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },

      workbox: {
        // Send every document navigation to the server-side Engine switch.
        globIgnores: [
          "**/*.html",
          "assets/{admin-dashboard,chat-core-vendor,chat-ui-vendor,stream-runtime,FullReactionPicker,deferredPicker,stream-chat-icons}-*",
        ],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,

        // API requests must bypass Workbox. Wrapping Render requests in a
        // NetworkOnly route turns a temporary cold start into noisy rejected
        // worker promises and duplicates the application's own retry logic.
        // These hashed files are safe to cache after a feature loads them.
        runtimeCaching: [{
          urlPattern: ({ sameOrigin, url }) => sameOrigin
            && /^\/assets\/(?:admin-dashboard|chat-core-vendor|chat-ui-vendor|stream-runtime|FullReactionPicker|deferredPicker|stream-chat-icons)-/.test(url.pathname),
          handler: "CacheFirst",
          options: {
            cacheName: "sayup-feature-assets",
            cacheableResponse: { statuses: [200] },
            expiration: { maxEntries: 32, maxAgeSeconds: 30 * 24 * 60 * 60 },
          },
        }],
      },

devOptions: {
  enabled: false,
},
    }),
    {
      name: "admin-manifest-isolation",
      enforce: "post",
      transformIndexHtml: {
        order: "post",
        handler(html, context) {
          if (!context.filename?.endsWith("/admin/index.html")) return html;
          return html.replace(
            '<link rel="manifest" href="/manifest.webmanifest">',
            ""
          );
        },
      },
    },
  ],
  build: {
    // Keep React available to the startup screen without pulling in Stream.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        admin: fileURLToPath(new URL("./admin/index.html", import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (/\/src\/(appRequests\.js|App\.css)$/.test(id)) return "app-shared";
          if (id.endsWith("/src/AdminDashboard.jsx")) return "admin-dashboard";
          if (id.endsWith("/src/streamRuntime.js")) return "stream-runtime";
          if (id.includes("vite/preload-helper")) return "preload-helper";
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-vendor";
          if (id.includes("stream-chat-react")) return "chat-ui-vendor";
          if (id.includes("/node_modules/stream-chat/")) return "chat-core-vendor";
          if (id.includes("@daily-co")) return "call-vendor";
          return undefined;
        },
      },
    },
  },
});
