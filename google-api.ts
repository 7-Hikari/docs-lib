import * as fs from 'node:fs';
import * as path from 'node:path';

import type { Configure } from './configurate.js';
import { requestBuffer, requestJson } from './google-http.js';
import {
    exchangeRefreshToken,
    GoogleOAuthError,
    runRefreshTokenFlow,
} from './refreshToken.js';

export interface GoogleApiOptions { outputDir: string; autoAuthorize?: boolean; onAuthorizationUrl?: (url: string) => void; }
export interface BackupFileResult { localPath: string; name: string; fileId: string; webViewLink?: string; modifiedTime: string | null; operation: 'created' | 'updated'; }
interface DriveFileSummary { id?: string | null; name?: string | null; webViewLink?: string | null; modifiedTime?: string | null; }
interface DriveFileList { files?: DriveFileSummary[]; }
interface DriveFileResponse extends DriveFileSummary { }

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const MIME_TYPES: Record<string, string> = { '.css': 'text/css', '.csv': 'text/csv', '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.md': 'text/markdown', '.txt': 'text/plain', '.xml': 'application/xml' };
function isUsableConfigValue(value: string): boolean { const normalized = value.trim().toLowerCase(); return normalized.length > 0 && !normalized.startsWith('your-') && !normalized.startsWith('optional-') && !normalized.startsWith('replace-'); }
function escapeDriveQueryValue(value: string): string { return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
function getMimeType(filePath: string): string { return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'; }
function isExpiredRefreshToken(error: unknown): boolean { return error instanceof GoogleOAuthError && (error.errorCode === 'invalid_grant' || error.errorCode === 'refresh_token_missing'); }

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
    async getAccessToken(): Promise<string> {
        const refreshToken = this.config.getString('REFRESH_TOKEN').trim();
        if (!isUsableConfigValue(refreshToken)) { await this.authorizeAgain(); return (await exchangeRefreshToken(this.config)).accessToken; }
        try { return (await exchangeRefreshToken(this.config)).accessToken; } catch (error: unknown) {
            if (!this.autoAuthorize || !isExpiredRefreshToken(error)) throw error;
            console.warn('Refresh token Google tidak valid. Membuka alur persetujuan ulang.');
            await this.authorizeAgain();
            return (await exchangeRefreshToken(this.config)).accessToken;
        }
    }
    async backupFile(filePath: string, existingFileId?: string): Promise<BackupFileResult> {
        const absolutePath = path.resolve(filePath);
        const stat = await fs.promises.stat(absolutePath);
        if (!stat.isFile()) throw new Error(`Berkas backup bukan file: ${absolutePath}`);
        const accessToken = await this.getAccessToken();
        const headers = { Authorization: `Bearer ${accessToken}` };
        const name = path.basename(absolutePath);
        const mimeType = getMimeType(absolutePath);
        const folderId = this.getTargetFolderId();
        const existingFile = existingFileId ? { id: existingFileId, name } : await this.findExistingFile(headers, name, mimeType, folderId);
        const body = await fs.promises.readFile(absolutePath);
        const fields = 'id,name,webViewLink,modifiedTime';
        if (existingFile?.id) {
            const response = await requestBuffer('PATCH', `${DRIVE_UPLOAD_API}/${encodeURIComponent(existingFile.id)}?uploadType=media&fields=${fields}`, { ...headers, 'Content-Type': mimeType }, body);
            const data = JSON.parse(response.data) as DriveFileResponse;
            return this.toResult(absolutePath, name, data, existingFile.id, 'updated');
        }
        const metadata = { name, ...(folderId ? { parents: [folderId] } : {}) };
        const boundary = `drive-${Date.now()}`;
        const multipart = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`), body, Buffer.from(`\r\n--${boundary}--\r\n`) ]);
        const response = await requestBuffer('POST', `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=${fields}`, { ...headers, 'Content-Type': `multipart/related; boundary=${boundary}` }, multipart);
        const data = JSON.parse(response.data) as DriveFileResponse;
        if (!data.id) throw new Error(`Google Drive tidak mengembalikan ID untuk file "${name}".`);
        return this.toResult(absolutePath, name, data, data.id, 'created');
    }
    async backupFiles(filePaths: string[]): Promise<BackupFileResult[]> { const results: BackupFileResult[] = []; for (const filePath of filePaths) results.push(await this.backupFile(filePath)); return results; }
    async backupOutputFiles(extensions: string[] = ['.html']): Promise<BackupFileResult[]> { const allowed = new Set(extensions.map((extension) => extension.toLowerCase())); const entries = await fs.promises.readdir(this.outputDir, { withFileTypes: true }); return this.backupFiles(entries.filter((entry) => entry.isFile() && allowed.has(path.extname(entry.name).toLowerCase())).map((entry) => path.join(this.outputDir, entry.name))); }
    private toResult(localPath: string, name: string, data: DriveFileResponse, fallbackId: string, operation: 'created' | 'updated'): BackupFileResult { return { localPath, name: data.name ?? name, fileId: data.id ?? fallbackId, ...(data.webViewLink ? { webViewLink: data.webViewLink } : {}), modifiedTime: data.modifiedTime ?? null, operation }; }
    private async authorizeAgain(): Promise<void> { await runRefreshTokenFlow(this.config, this.onAuthorizationUrl ? { onAuthorizationUrl: this.onAuthorizationUrl } : {}); }
    private getTargetFolderId(): string | undefined { const folderId = this.config.getString('DRIVE_FOLDER_ID').trim(); return isUsableConfigValue(folderId) ? folderId : undefined; }
    private async findExistingFile(headers: Record<string, string>, name: string, mimeType: string, folderId?: string): Promise<DriveFileSummary | undefined> {
        const parentFilter = folderId ? ` and '${escapeDriveQueryValue(folderId)}' in parents` : '';
        const query = `name = '${escapeDriveQueryValue(name)}' and mimeType = '${escapeDriveQueryValue(mimeType)}' and trashed = false${parentFilter}`;
        const url = `${DRIVE_API}?q=${encodeURIComponent(query)}&spaces=drive&fields=files(id,name,webViewLink,modifiedTime)&pageSize=10`;
        const response = await requestJson<DriveFileList>('GET', url, headers);
        return response.data.files?.find((file) => file.name === name);
    }
}
export function createGoogleApi(config: Configure, outputDir: string): GoogleApi { return new GoogleApi(config, { outputDir }); }
