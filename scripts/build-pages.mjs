import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = process.cwd();
const tmpDir = path.join(root, '.pages-export-tmp');
const moves = [
  { from: path.join(root, 'src/app/api'), to: path.join(tmpDir, 'api') },
  { from: path.join(root, 'src/app/bookings/[id]'), to: path.join(tmpDir, 'bookings-id') },
];

function cleanupTmp() {
  for (const m of [...moves].reverse()) {
    if (fs.existsSync(m.to) && !fs.existsSync(m.from)) {
      fs.renameSync(m.to, m.from);
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

fs.mkdirSync(tmpDir, { recursive: true });
fs.rmSync(path.join(root, '.next/types'), { recursive: true, force: true });
fs.rmSync(path.join(root, '.next/dev/types'), { recursive: true, force: true });

try {
  for (const m of moves) {
    if (fs.existsSync(m.from)) {
      fs.renameSync(m.from, m.to);
    }
  }

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '/clubroom-booking';
  execSync('npx next build', {
    stdio: 'inherit',
    env: {
      ...process.env,
      GITHUB_PAGES: 'true',
      NEXT_PUBLIC_STATIC_DEMO: 'true',
      NEXT_PUBLIC_BASE_PATH: basePath,
    },
  });

  // Prevent GitHub Pages Jekyll from ignoring _next/ static assets
  const outDir = path.join(root, 'out');
  if (fs.existsSync(outDir)) {
    fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  }
} finally {
  cleanupTmp();
}
