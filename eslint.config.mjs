import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores([
    "main.js",
    "node_modules/**",
    "dist/**",
    "playwright-report/**",
    "test-results/**",
    "tests/e2e/.harness.bundle.js",
    "esbuild.config.mjs",
    "playwright.config.ts",
    "vitest.config.ts",
    "tests/e2e/serve.mjs"
  ]),
  ...obsidianmd.configs.recommended,
  {
    // The first file that ESLint parses sets these options for the whole run, so every file needs the same ones.
    files: ["**/*.{ts,mts,cts}", "eslint.config.mjs"],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"]
        }
      }
    }
  },
  {
    files: ["**/*.{ts,mts,cts}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }]
    }
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "obsidianmd/no-static-styles-assignment": "error",
      "obsidianmd/prefer-create-el": "error",
      "obsidianmd/ui/sentence-case": [
        "error",
        {
          enforceCamelCaseLower: true
        }
      ]
    }
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      "no-restricted-globals": "off"
    }
  }
]);
