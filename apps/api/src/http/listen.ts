import type { Server } from 'node:http';

/**
 * Listen on HOST and resolve with the address actually bound.
 *
 * "::" accepts IPv4 and IPv6 (Railway's private network is IPv6) but fails
 * where IPv6 is disabled, as on some Docker hosts: fall back to IPv4 there.
 * Any other error, such as a port already in use, rejects so startup fails
 * loudly. (Express 5's app.listen hands listen errors to its callback, which
 * is easy to ignore by accident.)
 */
export async function listen(server: Server, port: number, host: string): Promise<string> {
  const attempt = (h: string) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, h, () => {
        server.off('error', reject);
        resolve();
      });
    });
  try {
    await attempt(host);
    return host;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (host !== '::' || (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL')) throw err;
    await attempt('0.0.0.0');
    return '0.0.0.0';
  }
}
