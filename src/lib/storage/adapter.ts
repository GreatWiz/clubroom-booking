import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { google, drive_v3 } from 'googleapis';
import { getConfig } from '@/lib/config';
import { createGoogleAuth } from '@/lib/sheets/google-repository';

export interface SavePhotoInput {
  bookingId: string;
  apartment: string;
  monthFolder: string; // YYYY-MM
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}

export interface PhotoStorageAdapter {
  savePhoto(input: SavePhotoInput): Promise<{ storageFileId: string }>;
  readPhoto(storageFileId: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  /** Returns true when deleted or already absent (404/ENOENT); false on transient failure so cron can retry. */
  deletePhoto(storageFileId: string): Promise<boolean>;
}

const DEMO_PHOTOS_DIR = path.join(process.cwd(), '.demo-data', 'photos');

class LocalDemoPhotoStorage implements PhotoStorageAdapter {
  async savePhoto(input: SavePhotoInput): Promise<{ storageFileId: string }> {
    if (!fs.existsSync(DEMO_PHOTOS_DIR)) {
      fs.mkdirSync(DEMO_PHOTOS_DIR, { recursive: true });
    }
    const safeName = `${input.bookingId}_${input.fileName}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    const targetPath = path.join(DEMO_PHOTOS_DIR, safeName);
    fs.writeFileSync(targetPath, input.buffer);
    return { storageFileId: safeName };
  }

  async readPhoto(storageFileId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const safe = path.basename(storageFileId);
    const targetPath = path.join(DEMO_PHOTOS_DIR, safe);
    if (!fs.existsSync(targetPath)) return null;
    const ext = path.extname(safe).toLowerCase();
    const mimeType =
      ext === '.pdf'
        ? 'application/pdf'
        : ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : 'image/jpeg';
    return { buffer: fs.readFileSync(targetPath), mimeType };
  }

  async deletePhoto(storageFileId: string): Promise<boolean> {
    if (!storageFileId) return true;
    const safe = path.basename(storageFileId);
    const targetPath = path.join(DEMO_PHOTOS_DIR, safe);
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      return true;
    } catch {
      return false;
    }
  }
}

class PrivateGoogleDrivePhotoStorage implements PhotoStorageAdapter {
  private drive: drive_v3.Drive;
  private rootFolderId: string;

  constructor() {
    const cfg = getConfig();
    if (!cfg.GOOGLE_DRIVE_PHOTOS_FOLDER_ID) {
      throw new Error('Missing GOOGLE_DRIVE_PHOTOS_FOLDER_ID');
    }
    this.rootFolderId = cfg.GOOGLE_DRIVE_PHOTOS_FOLDER_ID;
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/drive.file']);
    this.drive = google.drive({ version: 'v3', auth });
  }

  private async ensureSubfolder(parentId: string, name: string): Promise<string> {
    const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const list = await this.drive.files.list({
      q: `name = '${escaped}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: 'files(id, name)',
      pageSize: 1,
    });
    if (list.data.files && list.data.files[0]?.id) {
      return list.data.files[0].id;
    }
    const created = await this.drive.files.create({
      requestBody: {
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      },
      fields: 'id',
    });
    if (!created.data.id) throw new Error(`Failed to create Drive folder ${name}`);
    return created.data.id;
  }

  async savePhoto(input: SavePhotoInput): Promise<{ storageFileId: string }> {
    const monthId = await this.ensureSubfolder(this.rootFolderId, input.monthFolder);
    const bookingFolderId = await this.ensureSubfolder(
      monthId,
      `${input.bookingId}_Apt${input.apartment}`
    );

    const created = await this.drive.files.create({
      requestBody: {
        name: input.fileName,
        parents: [bookingFolderId],
      },
      media: {
        mimeType: input.mimeType,
        body: Readable.from(input.buffer),
      },
      fields: 'id',
    });
    if (!created.data.id) throw new Error('Google Drive file upload returned no ID');
    return { storageFileId: created.data.id };
  }

  async readPhoto(storageFileId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    try {
      const meta = await this.drive.files.get({
        fileId: storageFileId,
        fields: 'mimeType',
      });
      const res = await this.drive.files.get(
        { fileId: storageFileId, alt: 'media' },
        { responseType: 'arraybuffer' }
      );
      return {
        buffer: Buffer.from(res.data as ArrayBuffer),
        mimeType: meta.data.mimeType || 'image/jpeg',
      };
    } catch {
      return null;
    }
  }

  async deletePhoto(storageFileId: string): Promise<boolean> {
    if (!storageFileId) return true;
    try {
      await this.drive.files.delete({ fileId: storageFileId });
      return true;
    } catch (err) {
      const status = (err as { code?: number; status?: number; response?: { status?: number } })?.code ??
        (err as { status?: number })?.status ??
        (err as { response?: { status?: number } })?.response?.status;
      if (status === 404) return true;
      return false;
    }
  }
}

let storageSingleton: PhotoStorageAdapter | null = null;

export function setPhotoStorageForTests(adapter: PhotoStorageAdapter | null): void {
  storageSingleton = adapter;
}

export function getPhotoStorage(): PhotoStorageAdapter {
  if (storageSingleton) return storageSingleton;
  const cfg = getConfig();
  if (!cfg.DEMO_MODE && cfg.GOOGLE_DRIVE_PHOTOS_FOLDER_ID) {
    storageSingleton = new PrivateGoogleDrivePhotoStorage();
  } else {
    storageSingleton = new LocalDemoPhotoStorage();
  }
  return storageSingleton;
}
