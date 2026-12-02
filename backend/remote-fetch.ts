import fs from 'fs';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';
import http from 'http';
import https from 'https';
import axios from 'axios';

import {
  STANDARD_ERROR_CODES,
  TEMP_DIR,
  MAX_UPLOAD_BYTES,
  hasTempDiskHeadroom,
  nanoid,
} from './core.ts';

import {
  normalizeSafeFilename,
  validatePlaintextFilename,
} from './protocol.ts';

export const DEFAULT_MAX_URL_UPLOAD_BYTES = Math.min(
  MAX_UPLOAD_BYTES,
  Math.max(10 * 1024 * 1024, Number(process.env.MAX_URL_UPLOAD_BYTES || 500 * 1024 * 1024))
);
const MAX_URL_REDIRECTS = 3;
const URL_FETCH_TIMEOUT_MS = 60_000;

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = (out * 256) + n;
  }
  return out >>> 0;
}

function isDisallowedIpv4(ip: string): boolean {
  const n = ipv4ToUint32(ip);
  if (n === null) return true;
  const o1 = (n >>> 24) & 0xff;
  const o2 = (n >>> 16) & 0xff;
  const o3 = (n >>> 8) & 0xff;

  if (o1 === 0) return true; // 0.0.0.0/8 ("this network")
  if (o1 === 10) return true; // 10.0.0.0/8 RFC1918
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // 100.64.0.0/10 CGNAT
  if (o1 === 127) return true; // 127.0.0.0/8 loopback
  if (o1 === 169 && o2 === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // 172.16.0.0/12 RFC1918
  if (o1 === 192 && o2 === 0 && o3 === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (o1 === 192 && o2 === 0 && o3 === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (o1 === 192 && o2 === 168) return true; // 192.168.0.0/16 RFC1918
  if (o1 === 198 && (o2 === 18 || o2 === 19)) return true; // 198.18.0.0/15 benchmarking
  if (o1 === 198 && o2 === 51 && o3 === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (o1 === 203 && o2 === 0 && o3 === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (o1 >= 224) return true; // 224.0.0.0/4 multicast & reserved
  return false;
}

function expandIpv6ToWords(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4Part = addr.slice(lastColon + 1);
    if (net.isIP(v4Part) !== 4) return null;
    const octets = v4Part.split('.').map(Number);
    const w1 = ((octets[0] << 8) | octets[1]).toString(16);
    const w2 = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${w1}:${w2}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const full = [...left, ...Array(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const words: number[] = [];
  for (const seg of full) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    words.push(parseInt(seg, 16));
  }
  return words;
}

export function isDisallowedIp(rawIp: string): boolean {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) return isDisallowedIpv4(ip);
  if (ipVersion !== 6) return true;

  const words = expandIpv6ToWords(ip);
  if (!words) return true;

  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  const isAllZeroPrefix96 = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0;
  if (isAllZeroPrefix96) return true;
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    const ipv4 = `${(w6 >> 8) & 0xff}.${w6 & 0xff}.${(w7 >> 8) & 0xff}.${w7 & 0xff}`;
    return isDisallowedIpv4(ipv4);
  }
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return true;
  if (w0 === 0x0064 && w1 === 0xff9b && (w2 === 0x0001 || (w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0))) return true;
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  if (w0 === 0x2001 && (w1 === 0x0000 || (w1 === 0x0002 && w2 === 0) || w1 === 0x0db8 || (w1 & 0xfff0) === 0x0010 || (w1 & 0xfff0) === 0x0020)) return true;
  if (w0 === 0x2002) return true;
  if ((w0 & 0xfe00) === 0xfc00) return true;
  if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) return true;
  if ((w0 & 0xff00) === 0xff00) return true;
  if ((w0 & 0xe000) !== 0x2000) return true;

  return false;
}

export async function resolveAndValidateExternalUrl(rawUrl: string): Promise<{
  parsed: URL;
  pinnedAddresses: Array<{ address: string; family: 4 | 6 }>;
}> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw Object.assign(new Error('Invalid URL format'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Only http:// and https:// URLs are allowed'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('URLs with embedded credentials are not allowed'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw Object.assign(new Error('Private or internal hostnames are not allowed'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  const literalFamily = net.isIP(host);
  if (literalFamily) {
    if (isDisallowedIp(host)) {
      throw Object.assign(new Error('Target IP address is private or reserved'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
    }
    return { parsed, pinnedAddresses: [{ address: host, family: literalFamily as 4 | 6 }] };
  }

  let lookedUp: Array<{ address: string; family: number }>;
  try {
    lookedUp = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error(`Unable to resolve hostname '${host}'`), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  if (!Array.isArray(lookedUp) || lookedUp.length === 0) {
    throw Object.assign(new Error(`No DNS records found for '${host}'`), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  const pinnedAddresses: Array<{ address: string; family: 4 | 6 }> = [];
  for (const rec of lookedUp) {
    if (isDisallowedIp(rec.address)) {
      throw Object.assign(new Error('Resolved target IP is private, loopback, or reserved'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
    }
    pinnedAddresses.push({ address: rec.address, family: (rec.family === 6 ? 6 : 4) });
  }
  return { parsed, pinnedAddresses };
}

function buildPinnedLookup(pinnedAddresses: Array<{ address: string; family: 4 | 6 }>) {
  return (_hostname: string, options: any, callback: any) => {
    const cb = typeof options === 'function' ? options : callback;
    const all = typeof options === 'object' && options && Boolean(options.all);
    if (all) {
      return cb(null, pinnedAddresses);
    }
    const preferredFamily = typeof options === 'object' && options ? options.family : 0;
    const chosen = pinnedAddresses.find((a) => !preferredFamily || a.family === preferredFamily) || pinnedAddresses[0];
    return cb(null, chosen.address, chosen.family);
  };
}

export function inferFileNameFromUrlAndHeaders(
  parsedUrl: URL,
  contentDisposition?: string,
  contentType?: string,
  explicitName?: string
): string {
  if (typeof explicitName === 'string' && explicitName.trim()) {
    return normalizeSafeFilename(explicitName.trim());
  }
  if (typeof contentDisposition === 'string') {
    const utfMatch = contentDisposition.match(/filename\*=UTF-8''([^;\r\n]+)/i);
    const basicMatch = contentDisposition.match(/filename="?([^";\r\n]+)"?/i);
    const rawHeaderName = utfMatch?.[1] ? decodeURIComponent(utfMatch[1]) : basicMatch?.[1];
    if (rawHeaderName && rawHeaderName.trim()) {
      return normalizeSafeFilename(path.basename(rawHeaderName.trim()));
    }
  }
  let pathBase = '';
  try {
    pathBase = path.basename(decodeURIComponent(parsedUrl.pathname || '')).trim();
  } catch {
    pathBase = path.basename(parsedUrl.pathname || '').trim();
  }
  if (pathBase && pathBase !== '/' && pathBase !== '.') {
    return normalizeSafeFilename(pathBase);
  }
  const extMap: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'audio/mpeg': '.mp3',
    'application/zip': '.zip',
    'application/json': '.json',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'text/csv': '.csv',
    'text/html': '.html',
  };
  const cleanMime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = extMap[cleanMime] || '.bin';
  return `downloaded_${Date.now()}${ext}`;
}

export function inferMimeTypeFromFilename(name: string, fallback = 'application/octet-stream'): string {
  const ext = String(name || '').split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    markdown: 'text/markdown; charset=utf-8',
    json: 'application/json; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    html: 'text/html; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    yaml: 'text/yaml; charset=utf-8',
    yml: 'text/yaml; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    ts: 'text/typescript; charset=utf-8',
    py: 'text/x-python; charset=utf-8',
    log: 'text/plain; charset=utf-8',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    mp3: 'audio/mpeg',
    zip: 'application/zip',
  };
  return map[ext] || fallback;
}

export function buildSafeTempFilePath(prefix: string): string {
  const resolvedBase = path.resolve(TEMP_DIR);
  if (!fs.existsSync(resolvedBase)) {
    fs.mkdirSync(resolvedBase, { recursive: true });
  }
  const filePath = path.resolve(resolvedBase, `${prefix}_${Date.now()}_${nanoid(8)}.tmp`);
  if (!filePath.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid temp path');
  }
  return filePath;
}

export interface DownloadUrlOptions {
  maxBytes?: number;
  onProgress?: (downloadedBytes: number, totalBytes: number, fileName: string) => void;
  shouldCancel?: () => Promise<boolean>;
}

export async function downloadPublicUrlToTempFile(
  rawUrl: string,
  explicitFileName?: string,
  options: DownloadUrlOptions = {}
): Promise<{ tempPath: string; fileName: string; mimeType: string; sizeBytes: number; finalUrl: string }> {
  const maxBytes = Math.min(MAX_UPLOAD_BYTES, Math.max(1024, Number(options.maxBytes || DEFAULT_MAX_URL_UPLOAD_BYTES)));
  let currentUrl = rawUrl;
  let response: any = null;
  let finalParsedUrl!: URL;

  for (let hop = 0; hop <= MAX_URL_REDIRECTS; hop++) {
    const { parsed, pinnedAddresses } = await resolveAndValidateExternalUrl(currentUrl);
    finalParsedUrl = parsed;
    const pinnedLookup = buildPinnedLookup(pinnedAddresses);

    const res = await axios.get(parsed.toString(), {
      responseType: 'stream',
      timeout: URL_FETCH_TIMEOUT_MS,
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < 400,
      httpAgent: new http.Agent({ keepAlive: false, lookup: pinnedLookup as any }),
      httpsAgent: new https.Agent({ keepAlive: false, lookup: pinnedLookup as any }),
      headers: {
        'User-Agent': 'Cloudyte-Fetcher/1.0',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      res.data?.destroy?.();
      const loc = res.headers?.location;
      if (!loc || hop >= MAX_URL_REDIRECTS) {
        throw Object.assign(new Error('Too many redirects or invalid redirect target'), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
      }
      currentUrl = new URL(String(loc), parsed).toString();
      continue;
    }

    response = res;
    break;
  }

  if (!response) {
    throw Object.assign(new Error('Failed to fetch URL'), { status: 502, code: STANDARD_ERROR_CODES.PROVIDER_ERROR });
  }

  const contentLengthHeader = Number(response.headers?.['content-length'] || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
    response.data?.destroy?.();
    throw Object.assign(new Error(`Remote file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`), {
      status: 413,
      code: STANDARD_ERROR_CODES.BAD_REQUEST,
    });
  }
  if (!hasTempDiskHeadroom(contentLengthHeader || 0)) {
    response.data?.destroy?.();
    throw Object.assign(new Error('Server temporary storage is too low for this URL upload'), {
      status: 507,
      code: STANDARD_ERROR_CODES.INSUFFICIENT_STORAGE,
    });
  }

  const contentTypeRaw = String(response.headers?.['content-type'] || '').split(';')[0].trim() || 'application/octet-stream';
  const fileName = inferFileNameFromUrlAndHeaders(
    finalParsedUrl,
    response.headers?.['content-disposition'],
    contentTypeRaw,
    explicitFileName
  );
  const nameErr = validatePlaintextFilename(fileName);
  if (!nameErr.ok) {
    response.data?.destroy?.();
    throw Object.assign(new Error(nameErr.error.message), { status: 400, code: STANDARD_ERROR_CODES.BAD_REQUEST });
  }

  const tempPath = buildSafeTempFilePath('rurl');
  let receivedBytes = 0;
  let lastProgressMs = 0;
  let lastCancelCheckMs = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const ws = fs.createWriteStream(tempPath);
      const rs = response.data;
      let settled = false;

      const fail = (err: any) => {
        if (settled) return;
        settled = true;
        try { rs.destroy(); } catch { /* ignore */ }
        try { ws.destroy(); } catch { /* ignore */ }
        reject(err);
      };

      rs.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBytes) {
          fail(Object.assign(new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`), {
            status: 413,
            code: STANDARD_ERROR_CODES.BAD_REQUEST,
          }));
          return;
        }
        const nowMs = Date.now();
        if (options.onProgress && nowMs - lastProgressMs >= 200) {
          lastProgressMs = nowMs;
          try {
            options.onProgress(receivedBytes, Number.isFinite(contentLengthHeader) ? contentLengthHeader : 0, fileName);
          } catch { /* ignore */ }
        }
        if (options.shouldCancel && nowMs - lastCancelCheckMs >= 1000) {
          lastCancelCheckMs = nowMs;
          options.shouldCancel()
            .then((cancelled) => {
              if (cancelled) {
                fail(Object.assign(new Error('Upload from URL cancelled'), { code: 'JOB_CANCELLED' }));
              }
            })
            .catch(() => {});
        }
      });
      rs.on('error', fail);
      ws.on('error', fail);
      ws.on('finish', () => {
        if (!settled) {
          settled = true;
          if (options.onProgress) {
            try {
              options.onProgress(receivedBytes, Math.max(receivedBytes, Number.isFinite(contentLengthHeader) ? contentLengthHeader : 0), fileName);
            } catch { /* ignore */ }
          }
          resolve();
        }
      });
      rs.pipe(ws);
    });
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    }
    throw err;
  }

  return {
    tempPath,
    fileName,
    mimeType: contentTypeRaw === 'application/octet-stream' ? inferMimeTypeFromFilename(fileName) : contentTypeRaw,
    sizeBytes: receivedBytes,
    finalUrl: finalParsedUrl.toString(),
  };
}
