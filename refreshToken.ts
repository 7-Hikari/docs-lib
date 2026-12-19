import * as http from 'node:http';

import { requestJson } from './google-http.js';
import { randomBytes } from 'node:crypto';

import { Configure, resolveConfigPath } from './configurate.js';

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:53682/oauth2callback';
const DEFAULT_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULT_FLOW_TIMEOUT_MS = 5 * 60 * 1000;

interface GoogleTokenResponse {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
}

export interface TokenExchangeResult {
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scope?: string;
}

export interface RefreshTokenFlowOptions {
    timeoutMs?: number;
    onAuthorizationUrl?: (url: string) => void;
}

export class GoogleOAuthError extends Error {
    constructor(message: string, readonly errorCode?: string) {
        super(message);
        this.name = 'GoogleOAuthError';
    }
}

function isPlaceholder(value: string): boolean {
    const normalized = value.trim().toLowerCase();
    return normalized.startsWith('your-')
        || normalized.startsWith('optional-')
        || normalized.startsWith('replace-');
}

function requireConfig(config: Configure, key: string): string {
    const value = config.getString(key).trim();
    if (!value || isPlaceholder(value)) {
        throw new GoogleOAuthError(`Konfigurasi "${key}" belum diisi dengan nilai yang valid.`, 'missing_config');
    }
    return value;
}

function getRedirectUri(config: Configure): string {
    return config.getString('REDIRECT_URI').trim() || DEFAULT_REDIRECT_URI;
}

function getDriveScope(config: Configure): string {
    return config.getString('DRIVE_SCOPE').trim() || DEFAULT_DRIVE_SCOPE;
}

async function requestToken(body: URLSearchParams): Promise<GoogleTokenResponse> {
    const response = await requestJson<GoogleTokenResponse>(
        'POST',
        TOKEN_ENDPOINT,
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        body.toString(),
    );
    const result = response.data;

    if (!result.access_token) {
        const message = result.error_description || result.error || `Permintaan token gagal dengan HTTP ${response.statusCode}.`;
        throw new GoogleOAuthError(message, result.error || 'token_exchange_failed');
    }
    return result;
}

function toTokenExchangeResult(result: GoogleTokenResponse): TokenExchangeResult {
    return {
        accessToken: result.access_token!,
        ...(result.refresh_token ? { refreshToken: result.refresh_token } : {}),
        ...(result.expires_in ? { expiresIn: result.expires_in } : {}),
        ...(result.scope ? { scope: result.scope } : {}),
    };
}

/**
 * Membuka URL persetujuan Google. Modul ini tidak menjalankan server saat diimpor.
 */
export function createAuthorizationUrl(config: Configure): string {
    const clientId = requireConfig(config, 'CLIENT_ID');
    const redirectUri = getRedirectUri(config);
    const state = randomBytes(24).toString('hex');
    const authUrl = new URL(AUTH_ENDPOINT);

    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', getDriveScope(config));
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('state', state);
    return authUrl.toString();
}

/**
 * Menukar authorization code dari callback Google dengan token Drive.
 */
export async function exchangeAuthorizationCode(config: Configure, code: string): Promise<TokenExchangeResult> {
    const result = await requestToken(new URLSearchParams({
        code,
        client_id: requireConfig(config, 'CLIENT_ID'),
        client_secret: requireConfig(config, 'CLIENT_SECRET'),
        redirect_uri: getRedirectUri(config),
        grant_type: 'authorization_code',
    }));

    if (!result.refresh_token) {
        throw new GoogleOAuthError(
            'Google tidak memberikan refresh_token. Jalankan persetujuan ulang dengan prompt=consent.',
            'refresh_token_missing',
        );
    }
    return toTokenExchangeResult(result);
}

/**
 * Mengubah refresh_token yang tersimpan menjadi access_token baru.
 */
export async function exchangeRefreshToken(config: Configure): Promise<TokenExchangeResult> {
    const refreshToken = requireConfig(config, 'REFRESH_TOKEN');
    const result = await requestToken(new URLSearchParams({
        client_id: requireConfig(config, 'CLIENT_ID'),
        client_secret: requireConfig(config, 'CLIENT_SECRET'),
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
    }));
    return toTokenExchangeResult(result);
}

/**
 * Menjalankan alur persetujuan awal atau pembaruan refresh token.
 * Callback server hanya hidup sampai persetujuan selesai atau timeout.
 */
export async function runRefreshTokenFlow(
    config: Configure,
    options: RefreshTokenFlowOptions = {},
): Promise<string> {
    const redirectUri = getRedirectUri(config);
    const callbackUrl = new URL(redirectUri);
    const authUrl = createAuthorizationUrl(config);
    const expectedState = new URL(authUrl).searchParams.get('state')!;
    const timeoutMs = options.timeoutMs ?? DEFAULT_FLOW_TIMEOUT_MS;

    return await new Promise<string>((resolve, reject) => {
        let settled = false;
        let timeout: NodeJS.Timeout | undefined;

        const server = http.createServer(async (req, res) => {
            try {
                const requestUrl = new URL(req.url ?? '/', redirectUri);
                if (requestUrl.pathname !== callbackUrl.pathname) {
                    res.writeHead(404).end('Not found');
                    return;
                }

                const oauthError = requestUrl.searchParams.get('error');
                if (oauthError) {
                    throw new GoogleOAuthError(
                        requestUrl.searchParams.get('error_description') || oauthError,
                        oauthError,
                    );
                }

                const state = requestUrl.searchParams.get('state');
                const code = requestUrl.searchParams.get('code');
                if (!state || state !== expectedState) {
                    throw new GoogleOAuthError('State callback OAuth tidak valid.', 'invalid_state');
                }
                if (!code) {
                    throw new GoogleOAuthError('Authorization code tidak ditemukan.', 'missing_code');
                }

                const token = await exchangeAuthorizationCode(config, code);
                config.set('REFRESH_TOKEN', token.refreshToken!);

                res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Berhasil. REFRESH_TOKEN sudah disimpan ke config.conf.');
                finish(() => resolve(token.refreshToken!));
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!res.headersSent) {
                    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
                }
                res.end(`Otorisasi gagal: ${message}`);
                finish(() => reject(error));
            }
        });

        const finish = (action: () => void): void => {
            if (settled) {
                return;
            }
            settled = true;
            if (timeout) {
                clearTimeout(timeout);
            }
            try {
                server.close();
            } catch {
                // Server mungkin belum selesai listening ketika flow gagal.
            }
            action();
        };

        server.once('error', (error) => finish(() => reject(error)));
        server.listen(Number(callbackUrl.port || 53682), callbackUrl.hostname, () => {
            console.log(`Buka URL ini di browser:\n${authUrl}`);
            options.onAuthorizationUrl?.(authUrl);
        });

        timeout = setTimeout(() => {
            const error = new GoogleOAuthError('Persetujuan Google melewati batas waktu.', 'flow_timeout');
            finish(() => reject(error));
        }, timeoutMs);
    });
}

async function main(): Promise<void> {
    const config = new Configure(resolveConfigPath()).load();
    const refreshToken = await runRefreshTokenFlow(config);
    console.log(`REFRESH_TOKEN berhasil disimpan (${refreshToken.length} karakter).`);
}

if (require.main === module) {
    void main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
