import eslint from "@eslint/js";
import importX from "eslint-plugin-import-x";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [".superpowers/**", "coverage/**", "dist/**", "node_modules/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts"],
  })),
  ...tseslint.configs.stylisticTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts"],
  })),
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "import-x": importX,
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-confusing-void-expression": "off",
      "@typescript-eslint/no-empty-function": "off",
      "import-x/no-cycle": "error",
    },
  },
  {
    files: ["packages/contracts/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:sqlite",
              message:
                "node:sqlite is private to the infrastructure SQLite adapter.",
            },
          ],
          patterns: [
            {
              group: [
                "**/connectors/**",
                "**/infrastructure/**",
                "@us-market-news/connectors*",
                "@us-market-news/infrastructure*",
              ],
              message:
                "Canonical contracts cannot depend on connectors or infrastructure.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/**/*.ts", "packages/connectors/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:sqlite",
              message:
                "node:sqlite is private to the infrastructure SQLite adapter.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/infrastructure/src/sqlite/database.ts"],
    rules: {
      // Query result types are caller-selected at this private adapter boundary.
      "@typescript-eslint/no-unnecessary-type-parameters": "off",
    },
  },
);
