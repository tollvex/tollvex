import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Published packages have their own builds.
    "packages/**/dist/**",
    // Standalone examples and templates follow their own runtime conventions.
    "templates/**",
    "examples/**",
    // Cloudflare build output
    ".open-next/**",
    ".wrangler/**",
  ]),
]);

export default eslintConfig;
