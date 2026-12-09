import fs from 'fs';
import path from 'path';

/**
 * Clears local .demo-data/ before each E2E suite run so tests always start
 * from a clean, deterministic seed database and empty photo folder.
 */
export default async function globalSetup() {
  const demoDir = path.join(process.cwd(), '.demo-data');
  if (fs.existsSync(demoDir)) {
    fs.rmSync(demoDir, { recursive: true, force: true });
  }
}
