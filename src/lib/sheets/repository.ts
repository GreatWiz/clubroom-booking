import { getConfig } from '@/lib/config';
import type { DataRepository } from '@/lib/sheets/types';
import { DemoFileRepository } from '@/lib/sheets/demo-repository';
import { GoogleSheetsRepository } from '@/lib/sheets/google-repository';

let repoSingleton: DataRepository | null = null;

export function getRepository(): DataRepository {
  if (repoSingleton) return repoSingleton;
  const cfg = getConfig();
  if (cfg.DEMO_MODE) {
    repoSingleton = new DemoFileRepository();
  } else {
    repoSingleton = new GoogleSheetsRepository();
  }
  return repoSingleton;
}

export function setRepositoryForTests(repo: DataRepository | null): void {
  repoSingleton = repo;
}
