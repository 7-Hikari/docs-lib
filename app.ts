import * as net from 'node:net';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileController } from './controller.js';
import { JsonDb } from './json-db.js';
import { Configure, resolveBaseDir, resolveConfigPath } from './configurate.js';
import { GoogleApi } from './google-api.js';
import { DriveBackupService } from './drive-backup.js';
import type { ControllerDependencies } from './interfaces.js';

const isPkg = typeof (process as any).pkg !== 'undefined';
const BASE_DIR = resolveBaseDir();
const PUBLIC_DIR = isPkg
    ? path.join(__dirname, '../public')
    : path.join(process.cwd(), 'public');
const CONF = resolveConfigPath();

// Pemuat konfigurasi tunggal untuk seluruh aplikasi (file config.conf + environment variable).
const appConfig = new Configure(CONF).load({
    PUBLIC_USER: 'administrator',
    PUBLIC_PASS: 'admin',
});
const passphrase = appConfig.getString('PASSPHRASE');

interface ServerConfig {
    host: string;
    port: number;
}
const args = process.argv.slice(2);

function parseArgs(arr: string[]): { config: ServerConfig; error: string[] } {
    const config : ServerConfig = {
        host: '127.0.0.1',
        port: 3001,
    };
    let error: string[] = [];

    function validateArg(key: string, value: string | undefined) {
        if (key == 'p') {
            const val = parseInt(value ?? '', 10);
            if (isNaN(val) || val < 1 || val > 65535) {
                config.port = 3001;
                error.push(`Port tidak valid ("${value}"). Menggunakan port default 3001.`);
            } else {
                config.port = val;
            }
        } else if (key == 'h') {
          const val = value;
          if (!val || !net.isIP(val)) {
              config.host = '127.0.0.1';
              error.push(`Menggunakan host default. Format host tidak valid "${val}"`);
          } else {
              config.host = val;
          }
        }
    }

    for (let i = 0; i < arr.length; i++) {
        const arg = arr[i]!;
        if (arg.includes(":")) {
            const [ip, port] = arg.split(":");
            validateArg('h', ip);
            validateArg('p', port);
            break;
        }
        if (arg === '-p' || arg === '--port') {
            validateArg('p', arr[i + 1]);
            i++;
        } else if (arg === '-h' || arg === '--host') {
            validateArg('h', arr[i + 1]);
            i++;
        } else if (arg === '-a' || arg === '--auth') {
            const value = arr[i + 1];
            if (value && value.includes(':')) {
                const separator = value.indexOf(':');
                const user = value.slice(0, separator);
                const pass = value.slice(separator + 1);
                appConfig.setMany({ PUBLIC_USER: user, PUBLIC_PASS: pass });
                console.log(`Kredensial autentikasi disimpan ke ${CONF}`);
                process.exit(0);
            }
        }
    }
    return {config, error}
}

if (args[0] === 'help') {
    console.log('docs-library <url:port>\n');
    console.log('docs-library [<param arg>, ....]');
    console.log(`params :\n -h | --host\t : host tempat server berjalan (default : "127.0.0.1")\n -p | --port\t : port server berjalan (default : "3001")`);
    console.log(` -a | --auth\t : ubah <username:password>`)
    process.exit(0);
}
const { config, error } = parseArgs(args)
if (error.length > 0) {
    for (const msg of error) {
        console.error(msg);
    }
}

const OUTPUT_DIR = path.join(BASE_DIR, "outputs");
const METADATA_DB_PATH = path.join(BASE_DIR, "metadata.json");

if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const db = new JsonDb(METADATA_DB_PATH);
const googleApi = new GoogleApi(appConfig, {
    outputDir: OUTPUT_DIR,
    autoAuthorize: true,
    onAuthorizationUrl: (url: string) => {
        console.log(`Buka URL persetujuan Google:\n${url}`);
    },
});
const driveBackup = new DriveBackupService({
    googleApi,
    db,
    outputDir: OUTPUT_DIR,
    metadataPath: METADATA_DB_PATH,
});

/**
 * Mengirim file ke frontend (client-side)
 * Pengelola tunggal untuk path ke arah client
 * @param res {http.ServerResponse}
 * @param relativePath {string} - nama file tanpa path direktori
 * @param contentType {string}
 * @param isSource {boolean} - {true : [path public, pembangun UI utama],
 * false: [path outputs, hasil selama aplikasi berjalan]}
 */

function sendFile(res: http.ServerResponse, relativePath: string, contentType: string, isSource: boolean): void {
    const absolutePath = path.join(isSource ? PUBLIC_DIR : OUTPUT_DIR, relativePath);
    if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile()) {
        res.writeHead(200, { 'Content-Type': contentType });
        fs.createReadStream(absolutePath).pipe(res);
    } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('File not found ya anjing');
    }
}

function sendJson(res : http.ServerResponse, statusCode : number, data : object) : void {
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
}

function handleParseBody(req : http.IncomingMessage, callback : (data: unknown) => void): void {
    let body : string = "";
    req.on("data", (chunk : string) => {
        body += chunk;
    });
    req.on("end", () => {
        try {
            callback(JSON.parse(body));
        } catch (e) {
            callback({});
        }
    });
}

function generateTemplate(title : string, contentBody : string) :string {
    return `<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <title>${title}</title>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 800px; margin: 40px auto; padding: 0 20px; }
        h1, h2, h3 { color: #111; }
        code { background: #f4f4f4; padding: 2px 5px; border-radius: 3px; font-family: monospace; }
        pre code { display: block; padding: 10px; background: #f4f4f4; overflow-x: auto; }
        blockquote { border-left: 4px solid #ccc; margin: 0; padding-left: 15px; color: #666; }
    </style>
</head>
<body>
    <div>${contentBody}</div>
</body>
</html>`;
}

function getTime() :string {
    const time = new Date().toLocaleString('en-GB', {
        hour12: false,
        hourCycle: "h23",
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
    return time;
}
const controllerDependencies : ControllerDependencies = {
    fs,
    path,
    outputDir: OUTPUT_DIR,
    publicDir: PUBLIC_DIR,
    db,
    driveBackup,
    sendFile,
    sendJson,
    handleParseBody,
    generateTemplate,
    getTime,
    passphrase
};

const handlers = new FileController(controllerDependencies);

function getClientIp(req: http.IncomingMessage): string {
  let ip = req.socket.remoteAddress || '';
  if (ip === '::1' || ip === '::ffff:127.0.0.1') {
      return '127.0.0.1';
  }
  return ip.replace(/^::ffff:/, '');
}

const server = http.createServer(async (req, res) => {

    if (req.url == '/api/auth' && req.method == 'POST') {
        const { user: _, pass: passApp } = appConfig.getAuth();
        handleParseBody(req, async (data: unknown) => {
          const payload =
              typeof data === 'object' && data !== null
                ? (data as { password?: unknown })
                : {};

              const isValid =
                typeof payload.password === 'string' && payload.password === passApp;

              res.writeHead(isValid ? 200 : 401, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify(
                  isValid ? { ok: true } : { ok: false, message: `Password salah ${typeof payload.password} dan ${payload}` }
              )
            );
        });
      return
    }

    const clientIp = getClientIp(req);
    const isLocal = clientIp === '127.0.0.1';
    if (!isLocal) {
        const authHeader = req.headers['authorization'];

        if (!authHeader || !authHeader.startsWith('Basic ')) {
            res.writeHead(401, {
                'WWW-Authenticate': 'Basic realm="Akses Terbatas Docs-Library"',
                'Content-Type': 'text/plain'
            });
            res.end('Autentikasi diperlukan.');
            return;
        }

        const base64Credentials = authHeader.split(' ')[1]!;
        const credentials = Buffer.from(base64Credentials, 'base64').toString('utf8');
        const separator = credentials.indexOf(':');
        const user = separator >= 0 ? credentials.slice(0, separator) : credentials;
        const password = separator >= 0 ? credentials.slice(separator + 1) : '';

        const { user: userApp, pass: passApp } = appConfig.getAuth();

        if (password !== passApp || user !== userApp) {
            res.writeHead(401, {
                'WWW-Authenticate': 'Basic realm="Akses Terbatas Docs-Library"',
                'Content-Type': 'text/plain'
            });
            res.end('Password salah!');
            return;
        }
    }

    // 1. Sajikan file-file statis dari folder public (layout.html, origin.html, library.html)
    if (handlers.handleStaticFiles(req, res)) {
        return;
    }
    // 2. API: Ambil daftar file
    if (handlers.handleApiList(req, res)) {
        return;
    }
    // 3. API: Backup manual ke Google Drive
    if (await handlers.handleApiBackup(req, res)) {
        return;
    }
    // 4. API: Simpan file baru (Create)
    if (await handlers.handleApiSave(req, res)) {
        return;
    }
    // 4. API: Baca isi file tertentu (Read for Edit)
    if (await handlers.handleApiRead(req, res)) {
        return;
    }
    // 5. API: Update file yang sudah ada
    if (await handlers.handleApiUpdate(req, res)) {
        return;
    }
    // 6. API: Hapus file (Delete)
    if (await handlers.handleApiDelete(req, res)) {
        return;
    }
    // API: mendaftarkan file lama ke db
    if (await handlers.syncFilesInDB(req, res)) {
        return;
    }
    // 7. Akses file output langsung
    if (handlers.handleOutputFiles(req, res)) {
        return;
    }
    // 8. Exit server
    if (handlers.handleExit(req, res)) {
        return;
    }

    // Jika tidak ada handler yang cocok
    res.writeHead(404);
    res.end("Not Found");
});


server.listen(config.port, config.host, () => {
    console.log("----------------------------------------");
    console.log(`Local Markdown Vault (Modular) Running`);
    console.log(` Exec Path : ${BASE_DIR}`);
    console.log(` Started: ${new Date().toLocaleString('en-GB', {hour12:false, hourCycle:"h23"})}`);
    console.log(` Pid: ${process.pid}`);
    console.log(` Node: ${process.version}`);
    console.log(` Local URL: http://${config.host}:${config.port}`);
    console.log(` Outputs Path : ${OUTPUT_DIR}`);
    console.log(` Metadata DB Path : ${METADATA_DB_PATH}`);
    console.log("----------------------------------------");
    console.log(" Tekan Ctrl+C untuk keluar.");
});
