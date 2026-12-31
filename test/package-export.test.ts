import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveSubscriptionSidecarPath } from "../dist/sidecar.js";

const root = fileURLToPath(new URL("..", import.meta.url));

const PANEL_FILES = [
  "plugins/subscription-fallback/plugin.toml",
  "plugins/subscription-fallback/init.tsx",
  "plugins/subscription-fallback/locales/en.json",
  "plugins/subscription-fallback/locales/ru.json",
  "plugins/subscription-fallback/icons/priority-list.svg",
];

test("Пакет экспортирует страницу OpenCode и включает все файлы панели", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.exports["./gui-experimental"], "./plugins/subscription-fallback/plugin.toml");
  assert.ok(pkg.files.includes("plugins/subscription-fallback"));
  for (const name of ["build", "prepare", "prepack", "install", "preinstall", "postinstall"]) {
    assert.equal(pkg.scripts[name], undefined);
  }
  for (const file of PANEL_FILES) {
    assert.ok(existsSync(new URL("../" + file, import.meta.url)), file);
  }
  const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
    cwd: new URL("..", import.meta.url),
  }));
  const paths = packed[0].files.map((file: { path: string }) => file.path);
  for (const file of PANEL_FILES) assert.ok(paths.includes(file), file);
  // OpenCode ставит тег без сборки: без программы этой платформы плагин не загрузится.
  assert.ok(paths.includes(relative(root, resolveSubscriptionSidecarPath()).replaceAll("\\", "/")));
});
