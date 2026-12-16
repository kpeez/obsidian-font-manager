import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: "http://127.0.0.1:4173",
    permissions: ["clipboard-read", "clipboard-write"]
  },
  webServer: {
    command: "node tests/e2e/serve.mjs",
    url: "http://127.0.0.1:4173/tests/e2e/harness.html",
    reuseExistingServer: false,
    timeout: 30_000
  }
});
