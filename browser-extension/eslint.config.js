// Lint gate: type-aware typescript-eslint rules plus React's official hooks rules.
// Existing violations are frozen in eslint-suppressions.json; new code must pass.
// After fixing old violations, run `npm run lint:prune` so the baseline only shrinks.
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [".output/**", ".wxt/**", ".local/**", "design-extract-output/**", "prototypes/**", "public/**"],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked, reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Mostly method references passed as callbacks; noise outweighs the rare `this` bug.
      "@typescript-eslint/unbound-method": "off",
      // Hooks dependency gaps are bugs here, not hints: fail like the other hooks rules.
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: ["**/*.{js,mjs}"],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    // Browser tests run inside the extension and call extension APIs directly.
    files: ["tests/**/*.browser.js"],
    languageOptions: { globals: globals.webextensions },
  },
);
