import * as fs from 'node:fs';
import type { DocumentMetadata } from './interfaces.js';

/**
 * Modul untuk mengelola database berbasis file JSON.
 * Ini menyediakan abstraksi untuk membaca, menulis, dan memanipulasi data di file JSON.
 * Operasi tulis/baca file dilakukan secara asinkron menggunakan fs.promises.
 */
export class JsonDb {
    private dbFilePath: string;
    private data: DocumentMetadata[];

    constructor(dbFilePath : string) {
        this.dbFilePath = dbFilePath;
        this.data = [];
        this.init(); // Panggil inisialisasi di konstruktor
    }

    /**
     * Memastikan file database JSON ada dan memuat isinya.
     * Jika file tidak ada, akan dibuat dengan array kosong.
     * Operasi ini bersifat sinkron karena penting untuk memiliki data awal saat aplikasi dimulai.
     */
     private init(): void {
         if (fs.existsSync(this.dbFilePath)) {
             try {
                 const rawData = fs.readFileSync(this.dbFilePath, 'utf-8');
                 const parsedData: DocumentMetadata[] = JSON.parse(rawData);

                 if (Array.isArray(parsedData) && parsedData.every(this.isDocumentMetadata)) {
                     this.data = parsedData.map((item) => this.normalizeMetadata(item));
                 } else {
                      console.warn(`[JsonDb] DB file ${this.dbFilePath} contained invalid or non-array data. Resetting to empty array.`);
                      this.data = [];
                      this._saveSync();
                 }
             } catch (e) {
                 console.error(`[JsonDb] Error reading or parsing JSON DB file at ${this.dbFilePath}:`, e);
                 this.data = [];
                 this._saveSync();
             }
         } else {
             this._saveSync();
         }
         console.log(`[JsonDb] DB initialized. ${this.data.length} entries loaded.`);
     }

     private isDocumentMetadata(obj: unknown): obj is DocumentMetadata {
             if (typeof obj !== 'object' || obj === null) {
                 return false;
             }
             const meta = obj as Partial<DocumentMetadata>;

             return (
                 typeof meta.id === 'string' &&
                 typeof meta.fileName === 'string' &&
                 typeof meta.title === 'string' &&
                 typeof meta.kategori === 'string' &&
                 typeof meta.createdAt === 'string' &&
                 typeof meta.lastModified === 'string'
             );
         }

    /**
     * Menormalisasi metadata lama agar field baru tetap tersedia tanpa
     * kehilangan status sinkronisasi Drive.
     */
    private normalizeMetadata(metadata: DocumentMetadata): DocumentMetadata {
        const legacyMetadata = metadata as DocumentMetadata & {
            isEcnrypted?: boolean;
            drive?: {
                fileId?: string | null;
                fileid?: string | null;
                modifiedTime?: string | null;
            };
        };
        const drive = legacyMetadata.drive;

        return {
            id: metadata.id,
            fileName: metadata.fileName,
            title: metadata.title,
            deskripsi: metadata.deskripsi ?? null,
            kategori: metadata.kategori,
            createdAt: metadata.createdAt,
            lastModified: metadata.lastModified,
            isEncrypted: metadata.isEncrypted ?? legacyMetadata.isEcnrypted ?? false,
            ...(drive ? {
                drive: {
                    fileId: drive.fileId ?? drive.fileid ?? null,
                    modifiedTime: drive.modifiedTime ?? null,
                },
            } : {}),
        };
    }

    /**
     * Menyimpan data saat ini ke file JSON secara asinkron.
     * @returns {Promise<void>}
     */
    async save() : Promise<void> {
        try {
            await fs.promises.writeFile(this.dbFilePath, JSON.stringify(this.data, null, 2), 'utf-8');
        } catch (err) {
            console.error(`[JsonDb] Error writing JSON DB file to ${this.dbFilePath}:`, err);
            throw err;
        }
    }

    /**
     * Menyimpan data saat ini ke file JSON secara sinkron (hanya untuk init).
     * @private
     */
    private _saveSync() : void{
        try {
            fs.writeFileSync(this.dbFilePath, JSON.stringify(this.data, null, 2), 'utf-8');
        } catch (err) {
            console.error(`[JsonDb] Error writing JSON DB file (sync) to ${this.dbFilePath}:`, err);
            throw err;
        }
    }

    /**
     * Mendapatkan semua entri metadata.
     * @returns {DocumentMetadata[]} Salinan array objek metadata (untuk mencegah modifikasi langsung).
     */
    getAll() : DocumentMetadata[] {
        return this.data.map((item) => this.normalizeMetadata(item));
    }

    /**
     * Menemukan entri berdasarkan ID.
     * @param {string} id - ID (nama file HTML) entri.
     * @returns {DocumentMetadata}
     */
    findById(id: string) : DocumentMetadata | undefined {
        const item = this.data.find((entry: DocumentMetadata) => entry.id === id);
        return item ? this.normalizeMetadata(item) : undefined;
    }

    /**
     * Menemukan entri berdasarkan nama file.
     * @param {string} nama - html entri.
     * @returns {boolean}
     */
    findByFileName(nama: string) : boolean {
        return this.data.some((item: DocumentMetadata) => item.fileName === nama);
    }

    /**
     * Menemukan metadata berdasarkan nama file dan mengembalikan salinannya.
     */
    findMetadataByFileName(fileName: string): DocumentMetadata | undefined {
        const item = this.data.find((entry: DocumentMetadata) => entry.fileName === fileName);
        return item ? this.normalizeMetadata(item) : undefined;
    }

    /**
     * Menambahkan entri baru.
     * @param {DocumentMetadata} newItem - Objek metadata baru. Harus memiliki 'id'.
     * @returns {Promise<void>}
     * @throws {Error} Jika item dengan ID yang sama sudah ada.
     */
    async add(newItem : DocumentMetadata) : Promise<void> {
        if (!newItem || !newItem.id) {
            throw new Error("[JsonDb] New item must have an 'id'.");
        }
        if (this.findById(newItem.id)) {
            throw new Error(`[JsonDb] Item with ID ${newItem.id} already exists.`);
        }
        this.data.push(this.normalizeMetadata(newItem));
        await this.save();
    }

    /**
     * Memperbarui entri berdasarkan ID.
     * @param {string} id - ID entri yang akan diperbarui.
     * @param {object} updatedFields - Objek dengan field yang akan diperbarui.
     * @returns {Promise<boolean>} True jika berhasil diperbarui, false jika tidak ditemukan.
     */
    async update(id : string, updatedFields : Omit<Partial<DocumentMetadata>, 'id'|'createdAt'>) : Promise<boolean> {
        const index = this.data.findIndex(item => item.id === id);
        if (index !== -1) {
            const existingMetadata = this.data[index]!;
            const updatedDrive = updatedFields.drive ?? existingMetadata.drive;
            this.data[index] = {
                ...existingMetadata,
                fileName: updatedFields.fileName ?? existingMetadata.fileName,
                title: updatedFields.title ?? existingMetadata.title,
                deskripsi: updatedFields.deskripsi ?? existingMetadata.deskripsi,
                kategori: updatedFields.kategori ?? existingMetadata.kategori,
                lastModified: this.getFormattedTime(),
                isEncrypted: updatedFields.isEncrypted ?? existingMetadata.isEncrypted,
                ...(updatedDrive ? { drive: { ...updatedDrive } } : {}),
            };
            await this.save();
            return true;
        }
        return false;
    }

    /**
     * Memperbarui metadata sinkronisasi Drive tanpa mengubah lastModified
     * dokumen karena status backup bukan perubahan isi dokumen.
     */
    async updateDriveMetadata(
        id: string,
        drive: { fileId: string | null; modifiedTime: string | null },
    ): Promise<boolean> {
        const index = this.data.findIndex((item) => item.id === id);
        if (index === -1) {
            return false;
        }

        const existingMetadata = this.data[index]!;
        this.data[index] = {
            ...existingMetadata,
            drive: {
                fileId: drive.fileId,
                modifiedTime: drive.modifiedTime,
            },
        };
        await this.save();
        return true;
    }

    /**
     * Menghapus entri berdasarkan ID.
     * @param {string} id - ID entri yang akan dihapus.
     * @returns {Promise<boolean>} True jika berhasil dihapus, false jika tidak ditemukan.
     */
    async delete(id : string) : Promise<boolean> {
        const initialLength = this.data.length;
        this.data = this.data.filter((item: DocumentMetadata) => item.id !== id);
        if (this.data.length < initialLength) {
            await this.save();
            return true;
        }
        return false;
    }

    /**
     * Mendapatkan waktu saat ini dalam format lokal yang mudah dibaca.
     * @returns {string} Waktu yang terformat.
     */
    getFormattedTime(date?: Date): string {
        const targetDate = date instanceof Date ? date : new Date();
        return targetDate.toISOString();
    }
}
