// A TLS listener on 127.0.0.1 for the smokes that must see what Node's real fetch does when a secure connection breaks.
// Its certificate is made by the openssl binary for one run, and its files are deleted as soon as they are read: no key
// is ever in the repo or left on the disk.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

export interface Certificate {
  key: string;
  cert: string;
}

/** A self-signed certificate for 127.0.0.1, good for a day. */
export function throwawayCertificate(): Certificate {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-local-tls-'));
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=smoke.invalid', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs `fn` while this process, and only it, trusts the certificate. */
export async function trusting<T>({ cert }: Certificate, fn: () => Promise<T>): Promise<T> {
  const trusted = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...trusted, cert]);
  try {
    return await fn();
  } finally {
    tls.setDefaultCACertificates(trusted);
  }
}

export interface LocalTls {
  port: number;
  /** Connections taken so far, the reset ones too */
  connections: () => number;
  close: () => Promise<void>;
}

/**
 * Listens on a free port. The nth connection (1, 2, ...) for which `resetInHandshake` says so is reset at its first bytes,
 * the ClientHello; every other one finishes the handshake and its requests go to `onRequest`, with `reset`, which resets
 * the connection under the request.
 */
export async function localTls(
  certificate: Certificate,
  resetInHandshake: (nth: number) => boolean,
  onRequest: (req: IncomingMessage, res: ServerResponse, reset: () => void) => void,
): Promise<LocalTls> {
  let connections = 0;
  const open = new Set<Socket>();
  const rawOf = new Map<number, Socket>();
  const secure = https.createServer(certificate, (req, res) => {
    const raw = rawOf.get(req.socket.remotePort ?? 0);
    if (!raw) throw new Error('a request on a connection this listener did not take');
    onRequest(req, res, () => raw.resetAndDestroy());
  });
  const front = net.createServer(socket => {
    connections++;
    open.add(socket);
    if (socket.remotePort) rawOf.set(socket.remotePort, socket);
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => { /* the reset the smoke makes */ });
    if (resetInHandshake(connections)) socket.once('data', () => socket.resetAndDestroy());
    else secure.emit('connection', socket);
  });
  await new Promise<void>((resolve, reject) => { front.once('error', reject); front.listen(0, '127.0.0.1', resolve); });
  return {
    port: (front.address() as AddressInfo).port,
    connections: () => connections,
    close: () => new Promise<void>(resolve => { front.close(() => resolve()); for (const socket of open) socket.destroy(); }),
  };
}
