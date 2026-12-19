import * as https from 'node:https';
import { URL } from 'node:url';

export interface HttpResponse<T = unknown> {
    statusCode: number;
    data: T;
}

function request(
    method: string,
    url: string,
    headers: Record<string, string>,
    body?: string | Buffer,
): Promise<HttpResponse<string>> {
    return new Promise((resolve, reject) => {
        const requestUrl = new URL(url);
        const req = https.request(requestUrl, { method, headers }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
            response.on('end', () => resolve({
                statusCode: response.statusCode ?? 0,
                data: Buffer.concat(chunks).toString('utf8'),
            }));
        });
        req.on('error', reject);
        if (body !== undefined) {
            req.write(body);
        }
        req.end();
    });
}

export async function requestJson<T>(
    method: string,
    url: string,
    headers: Record<string, string>,
    body?: unknown,
): Promise<HttpResponse<T>> {
    const requestHeaders = { ...headers };
    let requestBody: string | undefined;
    if (body !== undefined) {
        requestBody = typeof body === 'string' ? body : JSON.stringify(body);
        requestHeaders['Content-Type'] ??= 'application/json';
        requestHeaders['Content-Length'] = Buffer.byteLength(requestBody).toString();
    }
    const response = await request(method, url, requestHeaders, requestBody);
    let data: T;
    try {
        data = JSON.parse(response.data) as T;
    } catch {
        throw new Error(`Google API mengembalikan respons bukan JSON (HTTP ${response.statusCode}).`);
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
        const error = data as { error?: { message?: string } };
        throw new Error(error.error?.message || `Google API gagal dengan HTTP ${response.statusCode}.`);
    }
    return { statusCode: response.statusCode, data };
}

export async function requestBuffer(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: Buffer,
): Promise<HttpResponse<string>> {
    const response = await request(method, url, {
        ...headers,
        'Content-Length': body.length.toString(),
    }, body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`Google API gagal dengan HTTP ${response.statusCode}: ${response.data}`);
    }
    return response;
}
