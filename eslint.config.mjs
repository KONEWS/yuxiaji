import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Covers, avatars, receipts, and uploaded previews can use arbitrary URLs.
    // Native images avoid coupling those user-owned sources to Next's allowlist.
    rules: { "@next/next/no-img-element": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    ".wrangler/**",
    ".vinext/cache/**",
    "work/**",
    ".codex/**",
    ".sites-runtime/**",
    "dist/**",
    "outputs/**",
    "coverage/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
