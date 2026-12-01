import { createRequire } from "module";
import { dirname } from "path";
import { FlatCompat } from "@eslint/eslintrc";

const require = createRequire(import.meta.url);
const nextConfigDir = dirname(require.resolve("eslint-config-next/package.json"));

const compat = new FlatCompat({
  baseDirectory: nextConfigDir,
  resolvePluginsRelativeTo: nextConfigDir,
});

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "backend/**",
      "packages/**",
      "dist/**",
      "out/**",
      "public/**",
      "coverage/**",
      "tests/**",
    ],
  },
  ...compat.extends("next/core-web-vitals"),
];

export default eslintConfig;
