import * as fs from 'node:fs';
import * as path from 'node:path';

import { drive } from '@googleapis/drive';

import type { Configure } from './configurate.js';
import {
    exchangeRefreshToken,
    GoogleOAuthError,
    runRefreshTokenFlow,
} from './refreshToken.js';

export interface GoogleApiOptions {
    /** Folder lokal yang menjadi sumber backup. */
    outputDir: string;
    /** Mengaktifkan persetujuan ulang otomatis saat refresh token tidak valid. */
    autoAuthorize?: boolean;
    /** Callback ketika URL persetujuan Google perlu dibuka pengguna. */
    onAuthorizationUrl?: (url: string) => void;
}

export interface BackupFileResult {
    localPath: string;
    name: string;
    fileId: string;
    webViewLink?: string;
    modifiedTime: string | null;
    operation: 'created' | 'updated';
}

interface DriveFileSummary {
    id?: string | null;
    name?: string | null;
    webViewLink?: string | null;
    modifiedTime?: string | null;
}

const MIME_TYPES: Record<string, string> = {
    '.css': 'text/css',
    '.csv': 'text/csv',
    '.html': 'text/html',
    '.htm': 'text/html',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.xml': 'application/xml',
};

function isUsableConfigValue(value: string): boolean {
    const normalized = value.trim().toLowerCase();
    return normalized.length > 0
        && !normalized.startsWith('your-')
        && !normalized.startsWith('optional-')
        && !normalized.startsWith('replace-');
}

function escapeDriveQueryValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function getMimeType(filePath: string): string {
    return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isExpiredRefreshToken(error: unknown): boolean {
    if (!(error instanceof GoogleOAuthError)) {
        return false;
    }
    return error.errorCode === 'invalid_grant'
        || error.errorCode === 'refresh_token_missing';
}

/**
 * Client pekerjaan Google Drive: mengambil access token dari refresh token
 * lalu mengunggah atau memperbarui file lokal di folder Drive tujuan.
 */
export class GoogleApi {
    private readonly config: Configure;
    private readonly outputDir: string;
    private readonly autoAuthorize: boolean;
    private readonly onAuthorizationUrl?: (url: string) => void;

    constructor(config: Configure, options: GoogleApiOptions) {
        this.config = config;
        this.outputDir = options.outputDir;
        this.autoAuthorize = options.autoAuthorize ?? true;
        if (options.onAuthorizationUrl) {
            this.onAuthorizationUrl = options.onAuthorizationUrl;
        }
    }

    /**
     * Mengambil access token baru. Jika refresh token testing sudah kedaluwarsa,
     * alur persetujuan Google dijalankan lagi dan token baru disimpan ke config.
     */
    async getAccessToken(): Promise<string> {
        const refreshToken = this.config.getString('REFRESH_TOKEN').trim();

        if (!isUsableConfigValue(refreshToken)) {
            await this.authorizeAgain();
            const initialToken = await exchangeRefreshToken(this.config);
            return initialToken.accessToken;
        }

        try {
            const token = await exchangeRefreshToken(this.config);
            return token.accessToken;
        } catch (error: unknown) {
            if (!this.autoAuthorize || !isExpiredRefreshToken(error)) {
                throw error;
            }

            console.warn('Refresh token Google tidak valid. Membuka alur persetujuan ulang.');
            await this.authorizeAgain();
            const renewedToken = await exchangeRefreshToken(this.config);
            return renewedToken.accessToken;
        }
    }

    /**
     * Backup satu file lokal. File dengan nama yang sama di folder tujuan
     * akan diperbarui; jika belum ada, file dibuat baru.
     */
    async backupFile(filePath: string, existingFileId?: string): Promise<BackupFileResult> {
        const absolutePath = path.resolve(filePath);
        const stat = await fs.promises.stat(absolutePath);
        if (!stat.isFile()) {
            throw new Error(`Berkas backup bukan file: ${absolutePath}`);
        }

        const accessToken = await this.getAccessToken();
        const client = drive({
            version: 'v3',
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        });

        const name = path.basename(absolutePath);
        const mimeType = getMimeType(absolutePath);
        const folderId = this.getTargetFolderId();
        const existingFile = existingFileId
            ? { id: existingFileId, name }
            : await this.findExistingFile(client, name, mimeType, folderId);
        const media = {
            mimeType,
            body: fs.createReadStream(absolutePath),
        };

        if (existingFile?.id) {
            const response = await client.files.update({
                fileId: existingFile.id,
                media,
                fields: 'id,name,webViewLink,modifiedTime',
            });
            return {
                localPath: absolutePath,
                name: response.data.name ?? name,
                fileId: response.data.id ?? existingFile.id,
                ...(response.data.webViewLink ? { webViewLink: response.data.webViewLink } : {}),
                modifiedTime: response.data.modifiedTime ?? null,
                operation: 'updated',
            };
        }

        const response = await client.files.create({
            requestBody: {
                name,
                ...(folderId ? { parents: [folderId] } : {}),
            },
            media,
            fields: 'id,name,webViewLink,modifiedTime',
        });
        if (!response.data.id) {
            throw new Error(`Google Drive tidak mengembalikan ID untuk file "${name}".`);
        }

        return {
            localPath: absolutePath,
            name: response.data.name ?? name,
            fileId: response.data.id,
            ...(response.data.webViewLink ? { webViewLink: response.data.webViewLink } : {}),
            modifiedTime: response.data.modifiedTime ?? null,
            operation: 'created',
        };
    }

    /**
     * Backup beberapa file secara berurutan agar usage API tetap terkendali.
     */
    async backupFiles(filePaths: string[]): Promise<BackupFileResult[]> {
        const results: BackupFileResult[] = [];
        for (const filePath of filePaths) {
            results.push(await this.backupFile(filePath));
        }
        return results;
    }

    /**
     * Backup seluruh file langsung di folder output. Secara default hanya
     * dokumen HTML yang diambil.
     */
    async backupOutputFiles(extensions: string[] = ['.html']): Promise<BackupFileResult[]> {
        const allowedExtensions = new Set(extensions.map((extension) => extension.toLowerCase()));
        const entries = await fs.promises.readdir(this.outputDir, { withFileTypes: true });
        const filePaths = entries
            .filter((entry) => entry.isFile()
                && allowedExtensions.has(path.extname(entry.name).toLowerCase()))
            .map((entry) => path.join(this.outputDir, entry.name));

        return await this.backupFiles(filePaths);
    }

    private async authorizeAgain(): Promise<void> {
        await runRefreshTokenFlow(this.config, {
            ...(this.onAuthorizationUrl ? { onAuthorizationUrl: this.onAuthorizationUrl } : {}),
        });
    }

    private getTargetFolderId(): string | undefined {
        const folderId = this.config.getString('DRIVE_FOLDER_ID').trim();
        return isUsableConfigValue(folderId) ? folderId : undefined;
    }

    private async findExistingFile(
        client: ReturnType<typeof drive>,
        name: string,
        mimeType: string,
        folderId?: string,
    ): Promise<DriveFileSummary | undefined> {
        const parentFilter = folderId
            ? ` and '${escapeDriveQueryValue(folderId)}' in parents`
            : '';
        const query = `name = '${escapeDriveQueryValue(name)}'`
            + ` and mimeType = '${escapeDriveQueryValue(mimeType)}'`
            + ` and trashed = false${parentFilter}`;

        const response = await client.files.list({
            q: query,
            spaces: 'drive',
            fields: 'files(id,name,webViewLink,modifiedTime)',
            pageSize: 10,
        });
        return response.data.files?.find((file) => file.name === name);
    }
}

/**
 * Helper praktis untuk instantiate service di controller atau endpoint aplikasi.
 */
export function createGoogleApi(config: Configure, outputDir: string): GoogleApi {
    return new GoogleApi(config, { outputDir });
}
