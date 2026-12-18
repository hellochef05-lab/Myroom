# React + Vite

## SayUp call relay

To enable Turnix managed TURN credentials, set `TURNIX_API_TOKEN` as a secret
environment variable on the backend (Render), not on the Vite client or in Git.
The existing authenticated call ICE endpoint issues short-lived credentials for
active devices and returns their expiry time. Turnix is the managed relay.
After deployment, check `/api/health` for `managedCallRelayCheck: "ready"`.
The public relay is used only when fresh Turnix credentials are unavailable.
Expired credentials are never selected for a new negotiation or ICE restart.
No automatic paid plan changes are made.

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

