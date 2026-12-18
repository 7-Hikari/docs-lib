import { IncomingMessage, ServerResponse } from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JsonDb } from './json-db.js';
import type { DriveBackupService } from './drive-backup.js';


export interface DriveSyncMetadata {
    fileId: string | null;
    modifiedTime: string | null;
}

/**
 * Representasi metadata untuk setiap dokumen HTML.
 *
 * @property id - ID unik tiap dokumen. Dari timestamp dan string acak
 * @property fileName - Nama file fisik di dalam direktori
 * @property title - Judul dokumen
 * @property deskripsi - Deskripsi (opsional)
 * @property kategori - Segmentasi dokumen
 * @property createdAt - Timestamp pembuatan file
 * @property lastModified - Timestamp terakhir diubah
 * @property isEncrypted - Apakah file dienkripsi
 * @property drive {fileId, modifiedTime}
 */
export interface DocumentMetadata {
    id: string;
    fileName: string;
    title: string;
    deskripsi: string | null;
    kategori: string;
    createdAt: string;
    lastModified: string;
    isEncrypted: boolean;
    drive?: DriveSyncMetadata;
}

/**
 * Interface untuk body request saat menyimpan dokumen baru (/api/save).
 */
export interface SaveRequestBody {
    title: string;
    content: string;
    deskripsi?: string;
    kategori?: string;
    enkripsi: boolean;
}

/**
 * Interface untuk body request saat memperbarui dokumen (/api/update).
 */
export interface UpdateRequestBody {
    id: string; // ID unik dokumen yang akan diupdate
    title: string;
    content: string;
    deskripsi?: string;
    kategori?: string;
    enkripsi: boolean;
}

/**
 * Interface untuk objek dependensi yang dilewatkan ke FileController.
 */
export interface ControllerDependencies {
    fs: typeof fs;
    path: typeof path;
    outputDir: string;
    publicDir: string;
    db: JsonDb;
    driveBackup?: DriveBackupService;
    sendFile: (res: ServerResponse, filePath: string, contentType: string, isSource:boolean) => void;
    sendJson: (res: ServerResponse, statusCode: number, data: object) => void;
    handleParseBody: (req: IncomingMessage, callback: (data: unknown) => void) => void; // Akan diubah namanya jadi handleParseBody
    generateTemplate: (title: string, contentBody: string) => string;
    getTime: () => string;
    passphrase: string;
}

// --- Interfaces untuk Response Data ---

/**
 * Interface dasar untuk respons API yang umum.
 */
export interface ApiResponse {
    success: boolean;
    message?: string;
}

/**
 * Interface untuk respons API saat daftar file diambil.
 */
export interface ListApiResponse extends ApiResponse {
    files: DocumentMetadata[];
}

/**
 * Interface untuk respons API setelah menyimpan dokumen.
 */
export interface SaveApiResponse extends ApiResponse {
    id?: string;
    fileName?: string;
    kategori?: string;
}

/**
 * Interface untuk respons API setelah membaca dokumen.
 */
export interface ReadApiResponse extends ApiResponse {
    content?: string;
    metadata?: DocumentMetadata;
}

/**
 * Interface untuk respons API setelah memperbarui dokumen.
 */
export interface UpdateApiResponse extends ApiResponse {
    id?: string;
    fileName?: string;
    kategori?: string;
}
