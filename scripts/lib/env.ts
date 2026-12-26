import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

/** Parses a .env file into a key-value map without mutating process.env. */
export function parseEnvContent(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!key) continue;
    let val = trimmed.slice(eqIdx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
      if (key !== 'GOOGLE_PRIVATE_KEY') {
        // Unescape double-quoted escapes in reverse order (\" -> ", \$ -> $, \\ -> \)
        val = val.replace(/\\(["$\\])/g, '$1');
      }
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** Reads an existing .env file if present, returning an empty object otherwise. */
export function readEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  return parseEnvContent(fs.readFileSync(filePath, 'utf8'));
}

/** Loads unset variables from a .env file into process.env. */
export function loadEnvFile(filePath: string): void {
  const parsed = readEnvFile(filePath);
  for (const [key, val] of Object.entries(parsed)) {
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

/**
 * Checks whether a path inside a git repository is ignored by .gitignore.
 * Returns `ignored: true` if outside a git repo or explicitly ignored by git.
 */
export function checkGitIgnored(
  targetPath: string,
  cwd = process.cwd()
): { inGitRepo: boolean; ignored: boolean } {
  const abs = path.resolve(cwd, targetPath);
  const repoProbe = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    shell: false,
    encoding: 'utf8',
  });
  if (repoProbe.status !== 0) {
    return { inGitRepo: false, ignored: true };
  }
  const repoRoot = repoProbe.stdout.trim();
  const rel = path.relative(repoRoot, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { inGitRepo: false, ignored: true };
  }
  const ignoreCheck = spawnSync('git', ['check-ignore', '-q', '--', rel], {
    cwd: repoRoot,
    shell: false,
    encoding: 'utf8',
  });
  return { inGitRepo: true, ignored: ignoreCheck.status === 0 };
}

/**
 * Atomically writes a secret-bearing file with strict 0600 permissions (no TOCTOU window).
 * Ensures the parent directory exists (creating with 0700 if new) and cleans up temp files on error.
 */
export function writeSecretFileAtomic(targetPath: string, content: string): void {
  const abs = path.resolve(targetPath);
  const dir = path.dirname(abs);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${abs}.tmp.${process.pid}.${suffix}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, abs);
    fs.chmodSync(abs, 0o600);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}
