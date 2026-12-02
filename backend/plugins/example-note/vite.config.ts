import { moonPluginWeb } from "../../../packages/plugin-sdk/vite.mjs"

export default {
  root: import.meta.dirname,
  plugins: [
    moonPluginWeb({
      id: "example-note",
      entry: "web.tsx",
      application: "app.mjs",
    }),
  ],
}
