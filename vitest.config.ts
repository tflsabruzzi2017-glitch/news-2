import { defineConfig } from "vitest/config";

const common = {
  environment: "node" as const,
  exclude: ["**/node_modules/**", "**/live-smoke/**", "**/*.live.test.ts"],
  restoreMocks: true,
  setupFiles: ["./test/helpers/no-network.ts"],
};

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          ...common,
          name: "unit",
          include: ["packages/**/*.test.ts", "test/setup/**/*.test.ts"],
          exclude: [
            ...common.exclude,
            "packages/**/*.contract.test.ts",
            "packages/**/*.integration.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          ...common,
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          ...common,
          name: "contract",
          include: [
            "test/contract/**/*.test.ts",
            "packages/**/*.contract.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          ...common,
          name: "acceptance",
          include: ["test/acceptance/**/*.test.ts"],
        },
      },
    ],
  },
});
