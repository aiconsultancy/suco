import { defineConfig, type OxfmtConfig } from "oxfmt";

export default defineConfig({
  semi: true,
  singleQuote: false,
  tabWidth: 2,
  useTabs: false,
  printWidth: 80,
  endOfLine: "lf",
  trailingComma: "all",
  sortPackageJson: true,
  insertFinalNewline: true,
  sortImports: {
    newlinesBetween: false,
  },
  ignorePatterns: [
    "bun.lock",
    // release-please writes it.
    "CHANGELOG.md",
    ".agents/skills/**",
    ".local/**",
    "tests/.effect-fence-tmp/**",
  ],
} satisfies OxfmtConfig);
