/**
 * Is the installed design-system package the latest published version?
 *
 * Reads the version from node_modules/<pkg>/package.json (the assumption is the
 * library is npm-installed) and compares against the registry's latest via
 * `npm view`. Best-effort: offline or unknown → no score penalty.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";

function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v || "");
  return m ? [+m[1], +m[2], +m[3]] : null;
}

function readVersion(pjPath) {
  try {
    return JSON.parse(readFileSync(pjPath, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** Walk up from a resolved file to the package's own package.json (name match). */
function packageJsonFor(fromFile, pkg) {
  let dir = dirname(fromFile);
  for (;;) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        if (JSON.parse(readFileSync(pj, "utf8")).name === pkg) return pj;
      } catch {
        /* keep walking */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Installed version of a package. Uses Node's real resolver first (handles pnpm
 * symlinks, workspaces, hoisting, and exports maps), then falls back to walking
 * node_modules up the directory tree.
 */
function findInstalledVersion(repoRoot, pkg) {
  // 1) Node module resolution, as seen from the repo.
  try {
    const req = createRequire(join(repoRoot, "noop.js"));
    try {
      return readVersion(req.resolve(`${pkg}/package.json`));
    } catch {
      const pj = packageJsonFor(req.resolve(pkg), pkg); // exports blocked package.json → walk up from main
      if (pj) return readVersion(pj);
    }
  } catch {
    /* not resolvable — fall through */
  }
  // 2) Plain node_modules walk up the tree.
  let dir = repoRoot;
  for (;;) {
    const pj = join(dir, "node_modules", pkg, "package.json");
    if (existsSync(pj)) return readVersion(pj);
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * @returns {{ package, installed, latest, status, score }}
 * status: latest | behind-patch | behind-minor | behind-major | ahead |
 *         not-installed | unknown | no-package. score is null when unscorable.
 */
export function checkVersion(repoRoot, pkg, { fetch = true } = {}) {
  if (!pkg) return { package: null, installed: null, latest: null, status: "no-package", score: null };

  const installed = findInstalledVersion(repoRoot, pkg);
  // Not installed is a real failure (the library isn't being used), not an
  // "unmeasurable" case — score it 0 (red), don't let it pass as green.
  if (!installed) return { package: pkg, installed: null, latest: null, status: "not-installed", score: 0 };

  let latest = null;
  if (fetch) {
    try {
      latest = execFileSync("npm", ["view", pkg, "version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 15000,
      }).trim();
    } catch {
      /* offline / not published */
    }
  }
  if (!latest) return { package: pkg, installed, latest: null, status: "unknown", score: null };

  const a = parseSemver(installed);
  const b = parseSemver(latest);
  let status = "latest";
  let score = 100;
  if (a && b) {
    if (a[0] < b[0]) (status = "behind-major"), (score = 30);
    else if (a[0] > b[0]) (status = "ahead"), (score = 100);
    else if (a[1] < b[1]) (status = "behind-minor"), (score = 70);
    else if (a[2] < b[2]) (status = "behind-patch"), (score = 90);
  }
  return { package: pkg, installed, latest, status, score };
}
