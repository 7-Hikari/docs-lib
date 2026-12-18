import { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { encryptHtml, decryptHtml } from "./noteCrypt.js";
import * as fs from 'node:fs';
import * as path from 'node:path';

import type {
    ControllerDependencies,
    DocumentMetadata,
    SaveRequestBody,
    UpdateRequestBody,
    ListApiResponse,
    SaveApiResponse,
    ReadApiResponse,
    UpdateApiResponse,
    ApiResponse
} from './interfaces.js';

export class FileController {
   private fs: typeof fs;
   private path: typeof path;
   private outputDir: string;
   private publicDir: string;
   private db: ControllerDependencies['db'];
   private driveBackup: ControllerDependencies['driveBackup'];
   private sendFile: ControllerDependencies['sendFile'];
   private sendJson: ControllerDependencies['sendJson'];
   private handleParseBody: ControllerDependencies['handleParseBody'];
   private generateTemplate: ControllerDependencies['generateTemplate'];
   private getTime: ControllerDependencies['getTime'];
   private passphrase: string;

    constructor(dependencies : ControllerDependencies) {
        this.fs = dependencies.fs;
        this.path = dependencies.path;
        this.outputDir = dependencies.outputDir;
        this.publicDir = dependencies.publicDir;
        this.db = dependencies.db;
        this.driveBackup = dependencies.driveBackup;
        this.sendFile = dependencies.sendFile;
        this.sendJson = dependencies.sendJson;
        this.handleParseBody = dependencies.handleParseBody;
        this.generateTemplate = dependencies.generateTemplate;
        this.getTime = dependencies.getTime;
        this.passphrase = dependencies.passphrase;

        // Bind 'this' untuk semua metode handler
        this.handleStaticFiles = this.handleStaticFiles.bind(this);
        this.handleApiList = this.handleApiList.bind(this);
        this.handleApiSave = this.handleApiSave.bind(this);
        this.handleApiRead = this.handleApiRead.bind(this);
        this.handleApiUpdate = this.handleApiUpdate.bind(this);
        this.handleApiDelete = this.handleApiDelete.bind(this);
        this.handleApiBackup = this.handleApiBackup.bind(this);
        this.handleOutputFiles = this.handleOutputFiles.bind(this);
        this.handleExit = this.handleExit.bind(this);
    }

    /**
     * Helper untuk menghasilkan ID unik berbasis timestamp.
     * @returns {string} ID unik.
     */
    private generateUniqueId(): string {
        const random : string = randomBytes(2).toString('hex');
        const date = Date.now().toString(36);
        return date + random;
    }

    /**
     * Helper untuk mendapatkan path file HTML berdasarkan nama file.
     * @param {string} fileName - Nama file HTML lengkap (misal "contoh.html").
     * @returns {string} Path absolut ke file HTML.
     */
    getHtmlFilePath(fileName : string) : string {
        let targetDir = this.outputDir;
        return this.path.join(targetDir, fileName);
    }

    /**
        * Menangani permintaan untuk file statis dari folder public.
        * @param {IncomingMessage} req
        * @param {ServerResponse} res
        * @returns {boolean} True jika permintaan ditangani, false jika tidak.
        */
    handleStaticFiles(req: IncomingMessage, res:ServerResponse):boolean {
        if (req.url === "/" || req.url === "/layout") {
            this.sendFile(res, "layout.html", "text/html; charset=utf-8", true);
            return true;
        } else if (req.url === "/origin") {
            this.sendFile(res, "origin.html", "text/html; charset=utf-8", true);
            return true;
        } else if (req.url === "/library") {
            this.sendFile(res, "library.html", "text/html; charset=utf-8", true);
            return true;
        } else if (
            req.url?.startsWith("/lib/") ||
            req.url?.endsWith(".js") ||
            req.url?.endsWith(".css")
        ) {
            const relativeUrl = req.url || '';
            const absolutePath = this.path.join(this.publicDir, relativeUrl);

            if (absolutePath.startsWith(this.publicDir) && this.fs.existsSync(absolutePath)) {
                const ext = this.path.extname(absolutePath);
                let contentType = "text/plain";
                if (ext === ".js") contentType = "application/javascript";
                else if (ext === ".css") contentType = "text/css";

                this.sendFile(res, relativeUrl, contentType, true);
            } else {
                res.writeHead(404);
                res.end("File Not Found");
            }
            return true;
        }
        return false;
    }

    /**
        * Menangani permintaan GET /api/list.
        * Mengambil daftar metadata dari database JSON.
        * @param {IncomingMessage} req
        * @param {ServerResponse} res
        * @returns {boolean} True jika permintaan ditangani, false jika tidak.
        */
    handleApiList(req:IncomingMessage, res:ServerResponse):boolean {
        if (req.url === "/api/list" && req.method === "GET") {
            const files : DocumentMetadata[] = this.db.getAll();
            this.sendJson(res, 200, { success: true, files: files } as ListApiResponse);
            return true;
        }
        return false;
    }

    /**
     * Menangani permintaan POST /api/save.
     * Sekarang menghasilkan ID unik, dan menyimpan fileName serta id.
     * @param {http.IncomingMessage} req
     * @param {http.ServerResponse} res
     * @returns {boolean} True jika permintaan ditangani, false jika tidak.
     */
    async handleApiSave(req:IncomingMessage, res:ServerResponse): Promise<boolean> {
        if (req.url === "/api/save" && req.method === "POST") {
            this.handleParseBody(req, async (data:unknown) => {
                const { title, content, deskripsi, kategori, enkripsi } = data as SaveRequestBody;
                if (!content || !content.trim()) {
                    this.sendJson(res, 400, {
                        success: false,
                        message: "Konten kosong!",
                    } as ApiResponse);
                    return;
                }

                const id = this.generateUniqueId();

                let safeTitle = title
                    ? title.trim().replace(/[^a-zA-Z0-9-_ ]/g, "_")
                    : "hasil-" + Date.now();

                const finalKategori = kategori && kategori.trim() !== '' ? kategori.trim() : "uncategorized";
                const kategoriForname = finalKategori !== 'uncategorized' ? `${finalKategori} - ` : '';

                let fileName = `${kategoriForname}${safeTitle}.html`;

                let filePath = this.getHtmlFilePath(fileName);

                const existingInSameCategory = this.db.getAll().find(
                    (item: DocumentMetadata) => item.fileName === fileName
                );
                if (existingInSameCategory) {
                    safeTitle = `${fileName}_${Date.now()}`;
                    fileName = `${safeTitle}.html`;
                    filePath = this.getHtmlFilePath(fileName);
                }

                const fullHtml = this.generateTemplate(
                    title || "Hasil Konversi",
                    content,
                );

                const htmlFile = enkripsi ? encryptHtml(fullHtml, this.passphrase) : fullHtml;

                try {
                    await this.fs.promises.writeFile(filePath, htmlFile, 'utf-8');

                    const now = this.db.getFormattedTime();
                    const newMetadata = {
                        id: id,
                        fileName: fileName,
                        title: title || "Hasil Konversi",
                        deskripsi: deskripsi || "",
                        kategori: finalKategori,
                        createdAt: now,
                        lastModified: now,
                        isEncrypted: enkripsi,
                    };
                    await this.db.add(newMetadata);

                    console.log(`${this.getTime()} [CREATED] ID: ${id}, File: ${fileName}`);
                    this.sendJson(res, 200, { success: true, id: id, fileName: fileName, kategori: finalKategori } as SaveApiResponse);
                } catch (err) {
                    console.error(`${this.getTime()} Error saving file or metadata:`, err);
                    this.sendJson(res, 500, {
                        success: false,
                        message: "Gagal menulis file atau metadata",
                    } as ApiResponse);
                }
            });
            return true;
        }
        return false;
    }

    /**
     * Menangani permintaan GET /api/read/:id.
     * Mencari metadata berdasarkan ID unik.
     * @param {http.IncomingMessage} req
     * @param {http.ServerResponse} res
     * @returns {boolean} True jika permintaan ditangani, false jika tidak.
     */
    async handleApiRead(req : IncomingMessage, res : ServerResponse) : Promise<boolean> {
        if (req.url?.startsWith("/api/read/") && req.method === "GET") {
            const id = decodeURIComponent(req.url.replace("/api/read/", ""));
            const metadata  : DocumentMetadata|undefined = this.db.findById(id);

            if (!metadata) {
                this.sendJson(res, 404, {
                    success: false,
                    message: "Metadata file tidak ditemukan",
                } as ApiResponse);
                return true;
            }

            // Gunakan metadata.fileName untuk mendapatkan path fisik
            const filePath = this.getHtmlFilePath(metadata.fileName);

            try {
                if (!filePath.startsWith(this.outputDir) || !this.fs.existsSync(filePath)) {
                    console.warn(`${this.getTime()} [WARNING] Metadata for ID ${id} found, but physical file not found at ${filePath}.`);
                    this.sendJson(res, 404, {
                        success: false,
                        message: "File tidak ditemukan secara fisik, mungkin ada inkonsistensi.",
                    } as ApiResponse);
                    return true
                }

                const fileContent = await this.fs.promises.readFile(filePath, "utf-8");
                const htmlContent = metadata.isEncrypted ? decryptHtml(fileContent, this.passphrase) : fileContent;

                this.sendJson(res, 200, { success: true, content: htmlContent, metadata: metadata } as ReadApiResponse);
            } catch (err) {
                console.error(`${this.getTime()} Error reading file content for ID ${id}:`, err);
                this.sendJson(res, 500, {
                    success: false,
                    message: "Gagal membaca isi file",
                } as ApiResponse);
            }
            return true;
        }
        return false;
    }

    /**
     * Menangani permintaan POST /api/update.
     * Memperbarui file HTML dan metadatanya, memindahkan file jika kategori atau nama file berubah.
     * ID dokumen tidak berubah.
     * @param {http.IncomingMessage} req
     * @param {http.ServerResponse} res
     * @returns {boolean} True jika permintaan ditangani, false jika tidak.
     */
     public async handleApiUpdate(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
         if (req.url === "/api/update" && req.method === "POST") {
             this.handleParseBody(req, async (data: unknown) => {
                 const { id, title: newTitle, content, deskripsi: newDeskripsi, kategori: newKategori, enkripsi } = data as UpdateRequestBody;
                 if (!id || !newTitle || !content) {
                     this.sendJson(res, 400, {
                         success: false,
                         message: `Data tidak lengkap`,
                     } as ApiResponse);
                     return;
                 }

                 const oldMetadata: DocumentMetadata | undefined = this.db.findById(id);
                 if (!oldMetadata) {
                     this.sendJson(res, 404, {
                         success: false,
                         message: "Metadata file tidak ditemukan",
                     } as ApiResponse);
                     return;
                 }

                 const oldFilePath: string = this.getHtmlFilePath(oldMetadata.fileName);
                 if (!oldFilePath.startsWith(this.outputDir) || !this.fs.existsSync(oldFilePath)) {
                     this.sendJson(res, 404, {
                         success: false,
                         message: "File lama tidak ditemukan secara fisik",
                     } as ApiResponse);
                     return;
                 }

                 let safeTitle: string = newTitle.trim().replace(/[^a-zA-Z0-9-_ ]/g, '_');


                 const finalNewKategori: string = newKategori?.trim() || "uncategorized";
                 const kategoriForname = finalNewKategori !== 'uncategorized' ? `${finalNewKategori} - ` : '';

                 let newFileName: string = `${kategoriForname + safeTitle}.html`;

                 const newFilePath: string = this.getHtmlFilePath(newFileName);

                 const existingInNewLocation = this.db.getAll().find(
                     (item: DocumentMetadata) => item.fileName === newFileName && item.kategori === finalNewKategori && item.id !== id
                 );
                 if (existingInNewLocation) {
                     this.sendJson(res, 400, { success: false, message: 'Nama file atau judul baru sudah ada di kategori yang sama, gunakan yang lain!' } as ApiResponse);
                     return;
                 }

                 const fullHtml: string = this.generateTemplate(newTitle, content);

                 const htmlFile = enkripsi ? encryptHtml(fullHtml, this.passphrase) : fullHtml;

                 try {
                     if (oldMetadata.fileName !== newFileName || oldMetadata.kategori !== finalNewKategori) {
                         await this.fs.promises.unlink(oldFilePath);
                         await this.fs.promises.writeFile(newFilePath, htmlFile, 'utf-8');
                     } else {
                         await this.fs.promises.writeFile(newFilePath, htmlFile, 'utf-8');
                     }

                     const updateData: Omit<Partial<DocumentMetadata>, 'id' | 'createdAt'> = {
                         fileName: newFileName,
                         title: newTitle,
                         deskripsi: newDeskripsi || "",
                         kategori: finalNewKategori,
                         isEncrypted: enkripsi
                     };
                     const updateSuccessful: boolean = await this.db.update(id, updateData);

                     if (!updateSuccessful) {
                          throw new Error("Failed to update metadata in DB.");
                     }

                     console.log(`${this.getTime()} [UPDATED] ID: ${id}, ${oldMetadata.fileName} -> ${newFileName}`);
                     this.sendJson(res, 200, { success: true, id: id, fileName: newFileName, kategori: finalNewKategori } as UpdateApiResponse);
                 } catch (err) {
                     console.error(`${this.getTime()} Error updating file or metadata for ID ${id}:`, err);
                     this.sendJson(res, 500, {
                         success: false,
                         message: "Gagal memperbarui file atau metadata",
                     } as ApiResponse);
                 }
             });
             return true;
         }
         return false;
     }

    /**
     * Menangani permintaan DELETE /api/delete/:id.
     * Menghapus file HTML dan metadatanya berdasarkan ID unik.
     * @param {http.IncomingMessage} req
     * @param {http.ServerResponse} res
     * @returns {boolean} True jika permintaan ditangani, false jika tidak.
     */
    async handleApiDelete(req : IncomingMessage, res : ServerResponse) : Promise<boolean> {
        if (req.url?.startsWith("/api/delete/") && req.method === "DELETE") {
            const id = decodeURIComponent(
                req.url.replace("/api/delete/", ""),
            );
            const metadata : DocumentMetadata | undefined = this.db.findById(id);

            if (!metadata) {
                this.sendJson(res, 404, {
                    success: false,
                    message: "Metadata file tidak ditemukan",
                } as ApiResponse);
                return true;
            }

            const filePath = this.getHtmlFilePath(metadata.fileName);

            try {
                // Hapus file fisik jika ada
                if (this.fs.existsSync(filePath)) {
                    await this.fs.promises.unlink(filePath);
                } else {
                    console.warn(`${this.getTime()} [WARNING] Metadata for ID ${id} found, but physical file not found at ${filePath}. Deleting metadata only.`);
                }

                // Hapus metadata dari database
                await this.db.delete(id);

                console.log(`${this.getTime()} [DELETED] ID: ${id}, File: ${metadata.fileName}`);
                this.sendJson(res, 200, { success: true });
            } catch (err) {
                console.error(`${this.getTime()} Error deleting file or metadata for ID ${id}:`, err);
                this.sendJson(res, 500, {
                    success: false,
                    message: "Gagal menghapus file atau metadata",
                } as ApiResponse);
            }
            return true;
        }
        return false;
    }

    /**
     * Menangani permintaan POST /api/backup.
     * Backup hanya dijalankan saat endpoint ini dipanggil.
     */
    async handleApiBackup(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        if (req.url !== '/api/backup' || req.method !== 'POST') {
            return false;
        }

        if (!this.driveBackup) {
            this.sendJson(res, 503, {
                success: false,
                message: 'Layanan backup Google Drive belum dikonfigurasi.',
            } as ApiResponse);
            return true;
        }

        try {
            const result = await this.driveBackup.run();
            this.sendJson(res, result.success ? 200 : 207, result);
            return true;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`${this.getTime()} Error during Google Drive backup:`, error);
            this.sendJson(res, 500, {
                success: false,
                message: `Gagal menjalankan backup: ${message}`,
            } as ApiResponse);
            return true;
        }
    }

    /**
     * Menangani permintaan untuk file output langsung di /outputs/.
     * Mencari file berdasarkan nama file dan kategori di URL.
     * @param {http.IncomingMessage} req
     * @param {http.ServerResponse} res
     * @returns {boolean} True jika permintaan ditangani, false jika tidak.
     */
     public handleOutputFiles(req: IncomingMessage, res: ServerResponse): boolean {
        if (req.url?.startsWith("/outputs/")) {
            const urlString: string = req.url;
            const id: string = decodeURIComponent(urlString.replace("/outputs/", ""));
            const metadata  : DocumentMetadata|undefined = this.db.findById(id);

            if (!metadata) {
                this.sendJson(res, 404, { success: false, message: "File output tidak ditemukan di metadata" } as ApiResponse);
                return true;
            }

            if (metadata.isEncrypted) {
                this.sendJson(res, 403, {
                  success: false,
                  message: "file terenkripsi hanya bisa dibuka di preview."
                } as ApiResponse);
                return true;
            }

            const filePath: string = this.getHtmlFilePath(metadata.fileName);

            if (filePath.startsWith(this.outputDir) && this.fs.existsSync(filePath)) {
                this.sendFile(res, metadata.fileName, "text/html; charset=utf-8", false);
            } else {
                this.sendJson(res, 404, { success: false, message: "File output tidak ditemukan di lokasi fisik." } as ApiResponse);
            }
            return true;
        }
        return false;
    }

    public async syncFilesInDB(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
        if (req.url === '/api/sync' && req.method === "POST") {
            try {
                const filesInDir = await this.fs.promises.readdir(this.outputDir);
                const htmlFiles = filesInDir.filter((f) => f.endsWith(".html"));

                const newFilesToRegister: DocumentMetadata[] = [];
                let count = 0;

                const processFilePromises = htmlFiles.map(async (filename) => {
                    if (!this.db.findByFileName(filename)) {
                        const filePath = this.path.join(this.outputDir, filename);
                        try {
                            const stats = await this.fs.promises.stat(filePath);
                            const id = this.generateUniqueId();

                            const newMetadata: DocumentMetadata = {
                                id: id, fileName: filename,
                                title: filename.replace(/\.html$/, '').replace(/_/g, ' '),
                                deskripsi: "", kategori: 'uncategorized',
                                createdAt: this.db.getFormattedTime(stats.birthtime),
                                lastModified: this.db.getFormattedTime(stats.mtime),
                                isEncrypted: false,
                            };
                            newFilesToRegister.push(newMetadata);
                            count++;
                        } catch(statErr) { console.warn(`${this.getTime()} [WARNING] Could not get stats for file ${filename}: ${statErr}`);}
                    }
                });
                await Promise.all(processFilePromises);
                for (const meta of newFilesToRegister) {
                    try {
                        await this.db.add(meta);
                    } catch (dbErr) {
                        console.error(`${this.getTime()} Error adding synced file ${meta.fileName} to DB: ${dbErr}`);
                    }
                }
                console.log(`${this.getTime()} [Syncing] Found and registered ${count} new files.`);
                this.sendJson(res, 200, { success: true, message: `Found and registered ${count} new files.` } as ApiResponse);
                return true;
            } catch (e) {
              console.error(`${this.getTime()} Error during file sync:`, e);
              this.sendJson(res, 500, {
                  success: false,
                  message: `Gagal mensinkronkan file: ${(e as Error).message}`,
              } as ApiResponse);
              return true;
            }
        } return false;
    }

    // handleExit (tidak berubah)
    handleExit(req : IncomingMessage, res :ServerResponse) : boolean {
        if (req.url?.startsWith("/exit")) {
            console.log(`${this.getTime()} Mematikan server`);
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('Server shutting down...');

            setTimeout(() => {
                process.exit(0);
            }, 100);
            return true;
        }
        return false;
    }
}
