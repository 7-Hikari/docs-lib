const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);

function parseArgs(arr) {
    const config = {
        host: '127.0.0.1',
        port: '3001',
    };
    let error = [];
    for (let i = 0; i < arr.length; i++) {
        const arg = arr[i];
        if (arg === '-p' || arg === '--port') {
            const val = parseInt(arr[i + 1], 10);
            if (isNaN(val) || val < 1 || val > 65535) {
                config.port = 3001;
                error.push(`Port tidak valid ("${arr[i + 1]}"). Menggunakan port default 3001.`);
            } else {
                config.port = val;
            }
            i++;
        } else if (arg === '-h' || '--host') {
            const val = arr[i + 1];
            if (!val || !net.isIP(val)) {
                config.host = '127.0.0.1';
                error.push(`Menggunakan host default. Format host tidak valid "${val}"`);
            } else {
                config.host = val;
            }
            i++;
        }
    }
    return {config, error}
}

if (args[0] === 'help') {
    console.log('docs-library [<param arg>, ....]');
    console.log(`params :\n -h | --host\t : host tempat server berjalan (default : "127.0.0.1")\n -p | --port\t : port server berjalan (default : "3001")`);
    process.exit(0);
}
const { config: config, error: error } = parseArgs(args)
if (error.length > 0) {
    for (const msg of error) {
        console.error(msg);
    }
}

const BASE_DIR = path.dirname(process.execPath);
const OUTPUT_DIR = path.join(BASE_DIR, "outputs");
const isPkg = typeof process.pkg !== 'undefined';

const PUBLIC_DIR = isPkg ? path.join(__dirname, "public") : path.join(process.cwd(), "public");

if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const server = http.createServer((req, res) => {
    // 1. Sajikan file-file statis dari folder public (layout.html, origin.html, library.html)
    if (req.url === "/" || req.url === "/layout") {
        sendFile(
            res,
            path.join(PUBLIC_DIR, "layout.html"),
            "text/html; charset=utf-8",
        );
    } else if (req.url === "/origin") {
        sendFile(
            res,
            path.join(PUBLIC_DIR, "origin.html"),
            "text/html; charset=utf-8",
        );
    } else if (req.url === "/library") {
        sendFile(
            res,
            path.join(PUBLIC_DIR, "library.html"),
            "text/html; charset=utf-8",
        );
    } else if (
        req.url.startsWith("/lib/") ||
        req.url.endsWith(".js") ||
        req.url.endsWith(".css")
    ) {
        const filePath = path.join(PUBLIC_DIR, req.url);
        // Pastikan path tetap berada di dalam folder public (keamanan dasar)
        if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath)) {
            const ext = path.extname(filePath);
            let contentType = "text/plain";
            if (ext === ".js") contentType = "application/javascript";
            else if (ext === ".css") contentType = "text/css";

            sendFile(res, filePath, contentType);
        } else {
            res.writeHead(404);
            res.end("File Not Found");
        }
    }
    // 2. API: Ambil daftar file
    else if (req.url === "/api/list" && req.method === "GET") {
        fs.readdir(OUTPUT_DIR, (err, files) => {
            if (err)
                return sendJson(res, 500, {
                    success: false,
                    message: "Gagal membaca folder",
                });

            const htmlFiles = files
                .filter((f) => f.endsWith(".html"))
                .map((file) => {
                    const filePath = path.join(OUTPUT_DIR, file);
                    const stats = fs.statSync(filePath);
                    return {
                        name: file,
                        created: stats.birthtime,
                        modified: stats.mtime,
                    };
                });
            sendJson(res, 200, { success: true, files: htmlFiles });
        });
    }
    // 3. API: Simpan file baru (Create)
    else if (req.url === "/api/save" && req.method === "POST") {
        parseBody(req, (data) => {
            const { title, content } = data;
            if (!content || !content.trim())
                return sendJson(res, 400, {
                    success: false,
                    message: "Konten kosong!",
                });

            let safeTitle = title
                ? title.trim().replace(/[^a-zA-Z0-9-_]/g, "_")
                : "hasil-" + Date.now();
            let fileName = `${safeTitle}.html`;
            let filePath = path.join(OUTPUT_DIR, fileName);

            if (fs.existsSync(filePath)) {
                safeTitle = `${safeTitle} ${Date.now()}`;
                fileName = `${safeTitle}.html`;
                filePath = path.join(OUTPUT_DIR, fileName);
            }

            const fullHtml = generateTemplate(
                title || "Hasil Konversi",
                content,
            );
            fs.writeFile(filePath, fullHtml, (err) => {
                if (err)
                    return sendJson(res, 500, {
                        success: false,
                        message: "Gagal menulis file",
                    });
                console.log(`${getTime()} [CREATED] ${fileName}`);
                sendJson(res, 200, { success: true, fileName });
            });
        });
    }
    // 4. API: Baca isi file tertentu (Read for Edit)
    else if (req.url.startsWith("/api/read/") && req.method === "GET") {
        const fileName = decodeURIComponent(req.url.replace("/api/read/", ""));
        const filePath = path.join(OUTPUT_DIR, fileName);
        if (!filePath.startsWith(OUTPUT_DIR) || !fs.existsSync(filePath)) {
            return sendJson(res, 404, {
                success: false,
                message: "File tidak ditemukan",
            });
        }
        const fileContent = fs.readFileSync(filePath, "utf-8");
        sendJson(res, 200, { success: true, content: fileContent });
    }
    // 5. API: Update file yang sudah ada
    else if (req.url === "/api/update" && req.method === "POST") {
        parseBody(req, (data) => {
            const { oldFileName, newTitle, content } = data;
            if (!oldFileName || !newTitle || !content)
                return sendJson(res, 400, {
                    success: false,
                    message: "Data tidak lengkap",
                });

            const oldFilePath = path.join(OUTPUT_DIR, oldFileName);
            if (!oldFilePath.startsWith(OUTPUT_DIR) || !fs.existsSync(oldFilePath)) {
                return sendJson(res, 404, {
                    success: false,
                    message: "File lama tidak ditemukan",
                });
            }

            let safeTitle = newTitle.trim().replace(/[^a-zA-Z0-9-_]/g, '_');
            let newFileName = `${safeTitle}.html`;
            let newFilePath = path.join(OUTPUT_DIR, newFileName);

            if (oldFileName !== newFileName && fs.existsSync(newFilePath)) {
                return sendJson(res, 400, { success: false, message: 'Judul atau nama file sudah ada, gunakan judul lain!' });
            }

            // Ekstrak judul dari nama file atau buat standar
            const fullHtml = generateTemplate(newTitle, content);

            fs.unlink(oldFilePath, (err) => {
                if (err) return sendJson(res, 500, { success: false, message: 'Gagal memperbarui file lama' });
                fs.writeFile(newFilePath, fullHtml, (err) => {
                    if (err)
                        return sendJson(res, 500, {
                            success: false,
                            message: "Gagal memperbarui file",
                        });
                    console.log(`${getTime()} [UPDATED] ${oldFileName} -> ${newFileName}`);
                    sendJson(res, 200, { success: true, fileName : newFileName });
                });
            });
        });
    }
    // 6. API: Hapus file (Delete)
    else if (req.url.startsWith("/api/delete/") && req.method === "DELETE") {
        const fileName = decodeURIComponent(
            req.url.replace("/api/delete/", ""),
        );
        const filePath = path.join(OUTPUT_DIR, fileName);
        if (!filePath.startsWith(OUTPUT_DIR) || !fs.existsSync(filePath)) {
            return sendJson(res, 404, {
                success: false,
                message: "File tidak ditemukan",
            });
        }

        fs.unlink(filePath, (err) => {
            if (err)
                return sendJson(res, 500, {
                    success: false,
                    message: "Gagal menghapus file",
                });
            console.log(`${getTime()} [DELETED] ${fileName}`);
            sendJson(res, 200, { success: true });
        });
    }
    // 7. Akses file output langsung
    else if (req.url.startsWith("/outputs/")) {
        const fileName = decodeURIComponent(req.url.replace("/outputs/", ""));
        const filePath = path.join(OUTPUT_DIR, fileName);
        if (filePath.startsWith(OUTPUT_DIR) && fs.existsSync(filePath)) {
            sendFile(res, filePath, "text/html; charset=utf-8");
        } else {
            res.writeHead(404);
            res.end("Not Found");
        }
    } else if (req.url.startsWith("/exit")) {
        console.log(`${getTime()} Mematikan server`);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Server shutting down...');

        setTimeout(() => {
            process.exit(0);
        }, 100);
    } else {
        res.writeHead(404);
        res.end("Not Found");
    }
});

function sendFile(res, filePath, contentType) {
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            res.end("File not found");
            return;
        }
        res.writeHead(200, { "Content-Type": contentType });
        res.end(data);
    });
}

function sendJson(res, statusCode, data) {
    res.writeHead(statusCode, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
}

function parseBody(req, callback) {
    let body = "";
    req.on("data", (chunk) => {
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

function generateTemplate(title, contentBody) {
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

server.listen(config.port, config.host, () => {
    console.log("----------------------------------------");
    console.log(`Local Markdown Vault (Modular) Running`);
    console.log(` Exec Path : ${BASE_DIR}`);
    console.log(` Started: ${new Date().toLocaleString('en-GB', {hour12:false, hourCycle:"h23"})}`);
    console.log(` Pid: ${process.pid}`);
    console.log(` Node: ${process.version}`);
    console.log(` Local URL: http://${config.host}:${config.port}`);
    console.log(` Outputs Path : ${OUTPUT_DIR}`);
    console.log("----------------------------------------");
    console.log(" Tekan Ctrl+C untuk keluar.");
});

function getTime() {
    const time = new Date().toLocaleString('en-GB', {
        hour12: false,
        hourCycle: "h23",
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
    return time;
}
