import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Sumber nilai sebuah konfigurasi.
 * - 'file' : nilai diambil dari file konfigurasi (config.conf).
 * - 'env'  : nilai diambil dari environment variable dan mengoverride nilai dari file.
 */
export type ConfigSource = 'file' | 'env';

/**
 * Kredensial autentikasi untuk akses dari jaringan publik.
 *
 * @property user - Nilai dari key PUBLIC_USER.
 * @property pass - Nilai dari key PUBLIC_PASS.
 */
export interface AuthConfig {
    user: string;
    pass: string;
}

/** Nilai bawaan username autentikasi. */
export const DEFAULT_AUTH_USER = 'administrator';
/** Nilai bawaan password autentikasi. */
export const DEFAULT_AUTH_PASS = 'admin';

/**
 * Folder dasar aplikasi: di samping executable saat dipaket (pkg),
 * atau folder kerja saat dijalankan dari source.
 */
export function resolveBaseDir(): string {
    const isPkg = typeof (process as any).pkg !== 'undefined';
    return isPkg ? path.dirname(process.execPath) : process.cwd();
}

/**
 * Path absolut file konfigurasi.
 */
export function resolveConfigPath(): string {
    return path.join(resolveBaseDir(), 'config.conf');
}

/**
 * Pemuat file konfigurasi berformat KEY=VALUE (mirip .env).
 *
 * Contoh isi file:
 *   PUBLIC_USER=administrator
 *   PUBLIC_PASS=admin
 *   GOOGLE_DRIVE_TOKEN=xxxxx
 *
 * Key lain seperti token Google Drive dibaca dengan cara yang sama,
 * misalnya config.get('GOOGLE_DRIVE_TOKEN').
 */
export class Configure {
    private readonly configPath: string;
    private readonly useEnvOverride: boolean;
    private values: Record<string, string> = {};

    /**
     * @param configPath - Path absolut file konfigurasi.
     * @param options - Opsi. `useEnvOverride` membuat environment variable
     *                   mengoverride nilai yang dibaca dari file (default: true).
     */
    constructor(configPath: string, options: { useEnvOverride?: boolean } = {}) {
        this.configPath = configPath;
        this.useEnvOverride = options.useEnvOverride ?? true;
    }

    /**
     * Memuat isi file konfigurasi. File yang belum ada dibuat dengan isian bawaan.
     * @param defaults - Isian awal bila file dibuat baru.
     */
    load(defaults: Record<string, string> = {}): this {
        if (!fs.existsSync(this.configPath)) {
            fs.writeFileSync(this.configPath, Configure.stringify(defaults), 'utf-8');
        }
        this.values = Configure.parse(fs.readFileSync(this.configPath, 'utf-8'));
        return this;
    }

    /**
     * Mengurai isi file konfigurasi berformat KEY=VALUE.
     * Baris kosong dan baris berawalan '#' diabaikan.
     * @param content - Isi mentah file konfigurasi.
     */
    static parse(content: string): Record<string, string> {
        const values: Record<string, string> = {};
        for (const rawLine of content.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) {
                continue;
            }
            const separator = line.indexOf('=');
            if (separator <= 0) {
                continue;
            }
            const key = line.slice(0, separator).trim();
            if (!key) {
                continue;
            }
            values[key] = line.slice(separator + 1).trim();
        }
        return values;
    }

    /**
     * Mengubah sekumpulan konfigurasi menjadi format KEY=VALUE.
     */
    static stringify(values: Record<string, string>): string {
        const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
        return lines.length > 0 ? `${lines.join('\n')}\n` : '';
    }

    /**
     * Mengganti nilai satu key tanpa menghapus key lain maupun baris komentar.
     * Jika key belum ada, key ditambahkan di akhir file.
     * @param content - Isi mentah file konfigurasi.
     * @param key - Nama key yang diganti (misal "PUBLIC_PASS").
     * @param value - Nilai baru untuk key tersebut.
     */
    static replaceValue(content: string, key: string, value: string): string {
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const lines = content.split(/\r?\n/);
        const pattern = new RegExp(`^\\s*${escapedKey}\\s*=`);
        let replaced = false;
        const updated = lines.map((line) => {
            if (!pattern.test(line)) {
                return line;
            }
            replaced = true;
            return `${key}=${value}`;
        });

        if (!replaced) {
            while (updated.length > 0 && updated[updated.length - 1]!.trim() === '') {
                updated.pop();
            }
            updated.push(`${key}=${value}`, '');
        }
        return updated.join('\n');
    }

    /**
     * Path absolut file konfigurasi yang dipakai instance ini.
     */
    get path(): string {
        return this.configPath;
    }

    /**
     * Mengambil nilai mentah sebuah key, atau undefined bila tidak tersedia.
     * Environment variable mengoverride nilai dari file bila useEnvOverride aktif.
     */
    get(key: string): string | undefined {
        if (this.useEnvOverride) {
            const envValue = process.env[key];
            if (envValue !== undefined && envValue !== '') {
                return envValue;
            }
        }
        return this.values[key];
    }

    /**
     * Apakah sebuah key tersedia (dari file maupun environment variable).
     */
    has(key: string): boolean {
        return this.get(key) !== undefined;
    }

    /**
     * Mengambil nilai string sebuah key, dengan nilai bawaan bila kosong/tidak ada.
     */
    getString(key: string, fallback = ''): string {
        const value = this.get(key);
        return value === undefined || value === '' ? fallback : value;
    }

    /**
     * Mengambil nilai string sebuah key. Melempar error bila key kosong/tidak ada.
     */
    getRequired(key: string): string {
        const value = this.get(key);
        if (value === undefined || value === '') {
            throw new Error(`Konfigurasi "${key}" belum diisi pada ${this.configPath}`);
        }
        return value;
    }

    /**
     * Mengambil nilai boolean sebuah key (1/true/yes/on dianggap benar).
     */
    getBoolean(key: string, fallback = false): boolean {
        const value = this.get(key);
        if (value === undefined || value === '') {
            return fallback;
        }
        return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
    }

    /**
     * Mengambil nilai angka sebuah key, dengan nilai bawaan bila bukan angka.
     */
    getNumber(key: string, fallback: number): number {
        const value = this.get(key);
        if (value === undefined || value === '') {
            return fallback;
        }
        const parsed = Number(value);
        return Number.isNaN(parsed) ? fallback : parsed;
    }

    /**
     * Kredensial autentikasi dari PUBLIC_USER dan PUBLIC_PASS.
     */
    getAuth(): AuthConfig {
        return {
            user: this.getString('PUBLIC_USER', DEFAULT_AUTH_USER),
            pass: this.getString('PUBLIC_PASS', DEFAULT_AUTH_PASS),
        };
    }

    /**
     * Semua key yang tersedia beserta nilainya (file digabung dengan environment variable).
     */
    all(): Record<string, string> {
        const merged: Record<string, string> = { ...this.values };
        if (this.useEnvOverride) {
            for (const [key, value] of Object.entries(process.env)) {
                if (value !== undefined && value !== '') {
                    merged[key] = value;
                }
            }
        }
        return merged;
    }

    /**
     * Mengubah nilai sebuah key lalu menyimpan ke file konfigurasi.
     */
    set(key: string, value: string): void {
        this.setMany({ [key]: value });
    }

    /**
     * Mengubah beberapa nilai sekaligus lalu menyimpan ke file konfigurasi.
     * Key lain dan baris komentar tetap dipertahankan.
     */
    setMany(values: Record<string, string>): void {
        const content = fs.existsSync(this.configPath) ? fs.readFileSync(this.configPath, 'utf-8') : '';
        let updated = content;
        for (const [key, value] of Object.entries(values)) {
            updated = Configure.replaceValue(updated, key, value);
            this.values[key] = value;
        }
        fs.writeFileSync(this.configPath, updated, 'utf-8');
    }
}
