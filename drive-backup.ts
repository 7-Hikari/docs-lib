import * as fs from 'node:fs';
import * as path from 'node:path';

import type { BackupFileResult, GoogleApi } from './google-api.js';
import type { JsonDb } from './json-db.js';
import type { DocumentMetadata } from './interfaces.js';

export type BackupItemOperation = 'created' | 'updated' | 'skipped' | 'failed';

export interface BackupItemResult {
    localPath: string;
    relativePath: string;
    operation: BackupItemOperation;
    fileId: string | null;
    modifiedTime: string | null;
    message?: string;
}

export interface BackupRunResult {
    success: boolean;
    created: number;
    updated: number;
    skipped: number;
    failed: number;
    files: BackupItemResult[];
}

export interface DriveBackupService {
    run(): Promise<BackupRunResult>;
}

export interface DriveBackupOptions {
    googleApi: GoogleApi;
    db: JsonDb;
    outputDir: string;
    metadataPath: string;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Mengatur backup manual ke Google Drive.
 *
 * Backup hanya dijalankan ketika run() dipanggil oleh endpoint /api/backup.
 * Folder output dipindai rekursif dan metadata.json diunggah setelah seluruh
 * dokumen selesai, sehingga metadata berisi status Drive terbaru.
 */
export class DriveBackupService {
    private readonly googleApi: GoogleApi;
    private readonly db: JsonDb;
    private readonly outputDir: string;
    private readonly metadataPath: string;

    constructor(options: DriveBackupOptions) {
        this.googleApi = options.googleApi;
        this.db = options.db;
        this.outputDir = options.outputDir;
        this.metadataPath = options.metadataPath;
    }

    async run(): Promise<BackupRunResult> {
        const files = await this.collectFiles(this.outputDir);
        const results: BackupItemResult[] = [];

        for (const filePath of files) {
            const relativePath = this.toRelativePath(filePath, this.outputDir);
            results.push(await this.backupOutputFile(filePath, relativePath));
        }

        // metadata.json diunggah paling akhir karena penulisan database dapat
        // mengubahnya setelah status Drive dokumen diperbarui.
        results.push(await this.backupMetadataFile());

        const created = results.filter((item) => item.operation === 'created').length;
        const updated = results.filter((item) => item.operation === 'updated').length;
        const skipped = results.filter((item) => item.operation === 'skipped').length;
        const failed = results.filter((item) => item.operation === 'failed').length;

        return {
            success: failed === 0,
            created,
            updated,
            skipped,
            failed,
            files: results,
        };
    }

    private async backupOutputFile(
        filePath: string,
        relativePath: string,
    ): Promise<BackupItemResult> {
        try {
            const stat = await fs.promises.stat(filePath);
            const metadata = this.findMetadata(relativePath);
            const driveMetadata = metadata?.drive;
            const existingFileId = driveMetadata?.fileId ?? null;

            if (
                metadata
                && existingFileId
                && driveMetadata?.modifiedTime
                && !this.isLocalFileNewer(stat.mtimeMs, metadata.lastModified, driveMetadata.modifiedTime)
            ) {
                return {
                    localPath: filePath,
                    relativePath,
                    operation: 'skipped',
                    fileId: existingFileId,
                    modifiedTime: driveMetadata.modifiedTime,
                };
            }

            const result = await this.googleApi.backupFile(
                filePath,
                existingFileId ?? undefined,
            );

            if (metadata) {
                await this.db.updateDriveMetadata(metadata.id, {
                    fileId: result.fileId,
                    modifiedTime: result.modifiedTime,
                });
            }

            return this.toBackupItemResult(filePath, relativePath, result);
        } catch (error: unknown) {
            return {
                localPath: filePath,
                relativePath,
                operation: 'failed',
                fileId: null,
                modifiedTime: null,
                message: errorMessage(error),
            };
        }
    }

    private async backupMetadataFile(): Promise<BackupItemResult> {
        const relativePath = path.basename(this.metadataPath);
        try {
            const result = await this.googleApi.backupFile(this.metadataPath);
            return this.toBackupItemResult(this.metadataPath, relativePath, result);
        } catch (error: unknown) {
            return {
                localPath: this.metadataPath,
                relativePath,
                operation: 'failed',
                fileId: null,
                modifiedTime: null,
                message: errorMessage(error),
            };
        }
    }

    private toBackupItemResult(
        localPath: string,
        relativePath: string,
        result: BackupFileResult,
    ): BackupItemResult {
        return {
            localPath,
            relativePath,
            operation: result.operation,
            fileId: result.fileId,
            modifiedTime: result.modifiedTime,
        };
    }

    private findMetadata(relativePath: string): DocumentMetadata | undefined {
        const exactMatch = this.db.findMetadataByFileName(relativePath);
        if (exactMatch) {
            return exactMatch;
        }

        const baseName = path.basename(relativePath);
        const matches = this.db.getAll().filter((item) => item.fileName === baseName);
        return matches.length === 1 ? matches[0] : undefined;
    }

    private isLocalFileNewer(
        fileModifiedMs: number,
        metadataLastModified: string,
        driveModifiedTime: string,
    ): boolean {
        const driveModifiedMs = Date.parse(driveModifiedTime);
        if (Number.isNaN(driveModifiedMs)) {
            return true;
        }

        const metadataModifiedMs = Date.parse(metadataLastModified);
        const localModifiedMs = Number.isNaN(metadataModifiedMs)
            ? fileModifiedMs
            : Math.max(fileModifiedMs, metadataModifiedMs);
        return localModifiedMs > driveModifiedMs;
    }

    private async collectFiles(directory: string): Promise<string[]> {
        if (!fs.existsSync(directory)) {
            return [];
        }

        const entries = await fs.promises.readdir(directory, { withFileTypes: true });
        const files: string[] = [];

        for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
            const entryPath = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                files.push(...await this.collectFiles(entryPath));
            } else if (entry.isFile()) {
                files.push(entryPath);
            }
        }

        return files;
    }

    private toRelativePath(filePath: string, baseDir: string): string {
        return path.relative(baseDir, filePath).split(path.sep).join('/');
    }
}
