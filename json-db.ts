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
                     this.data = parsedData as DocumentMetadata[];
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
        return [...this.data];
    }

    /**
     * Menemukan entri berdasarkan ID.
     * @param {string} id - ID (nama file HTML) entri.
     * @returns {DocumentMetadata}
     */
    findById(id: string) : DocumentMetadata | undefined {
        return this.data.find((item: DocumentMetadata) => item.id === id);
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
        this.data.push(newItem);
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
            this.data[index] = {
                id: existingMetadata.id,
                fileName: updatedFields.fileName ?? existingMetadata.fileName, // Gunakan yang baru jika ada, kalau tidak pakai yang lama
                title: updatedFields.title ?? existingMetadata.title,
                deskripsi: updatedFields.deskripsi ?? existingMetadata.deskripsi, // Deskripsi bisa undefined
                kategori: updatedFields.kategori ?? existingMetadata.kategori,
                createdAt: existingMetadata.createdAt, // createdAt tidak berubah
                lastModified: this.getFormattedTime(), // lastModified selalu diperbarui
            };
            await this.save();
            return true;
        }
        return false;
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
        return targetDate.toLocaleString('en-GB', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour12: false,
            hourCycle: "h23",
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }
}
