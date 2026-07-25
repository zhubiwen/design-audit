/**
 * Fetch a design-system package from the npm registry for `init --ds <name>`.
 *
 * Uses `npm pack`, which downloads the published tarball WITHOUT running any
 * install scripts — the package's code is read, never executed. Extracted into
 * a fresh temp dir; callers treat it as disposable (detection bakes everything
 * into the generated config, so the files aren't needed after init).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** @param spec an npm spec: "@mui/material", "@mui/material@5", "antd@latest" */
export function fetchPackage(spec) {
  const dir = mkdtempSync(join(tmpdir(), "design-audit-ds-"));
  const out = execFileSync("npm", ["pack", spec, "--pack-destination", dir], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tarball = join(dir, out.trim().split("\n").pop());
  execFileSync("tar", ["-xzf", tarball, "-C", dir]);

  // npm tarballs conventionally extract to "package/"; fall back to the one
  // directory that appeared, for the rare package with a custom root.
  const conventional = join(dir, "package");
  if (existsSync(conventional)) return conventional;
  const dirs = readdirSync(dir).filter((e) => statSync(join(dir, e)).isDirectory());
  if (dirs.length === 1) return join(dir, dirs[0]);
  throw new Error(`unexpected tarball layout for ${spec}`);
}

/** Heuristic: does this --ds value look like an npm spec rather than a path? */
export function looksLikeNpmSpec(value) {
  return /^(@[a-z0-9~][\w.-]*\/)?[a-z0-9~][\w.-]*(@[\w^~<>=*. -]+)?$/i.test(value) && !value.includes("\\");
}
