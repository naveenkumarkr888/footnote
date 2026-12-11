import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { listen } from '../../src/http/listen';

const opened: Server[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

/** A stand-in server whose listen fails on some hosts, the way it does where IPv6 is disabled. */
function serverFailingOn(badHosts: string[], code: string) {
  const bound: string[] = [];
  const server = Object.assign(new EventEmitter(), {
    listen(_port: number, host: string, onListening: () => void) {
      setImmediate(() => {
        if (badHosts.includes(host)) server.emit('error', Object.assign(new Error(code), { code }));
        else {
          bound.push(host);
          onListening();
        }
      });
      return server;
    },
  });
  return { server: server as unknown as Server, bound };
}

describe('listen', () => {
  it('rejects when the port is already in use', async () => {
    const first = createServer();
    opened.push(first);
    await listen(first, 0, '127.0.0.1');
    const { port } = first.address() as AddressInfo;

    await expect(listen(createServer(), port, '127.0.0.1')).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('falls back to IPv4 when IPv6 is unavailable', async () => {
    const { server, bound } = serverFailingOn(['::'], 'EAFNOSUPPORT');
    await expect(listen(server, 4000, '::')).resolves.toBe('0.0.0.0');
    expect(bound).toEqual(['0.0.0.0']);
  });

  it('does not fall back for other errors or for an explicit address', async () => {
    const inUse = serverFailingOn(['::'], 'EADDRINUSE');
    await expect(listen(inUse.server, 4000, '::')).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(inUse.bound).toEqual([]);

    const explicit = serverFailingOn(['10.0.0.5'], 'EADDRNOTAVAIL');
    await expect(listen(explicit.server, 4000, '10.0.0.5')).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
    expect(explicit.bound).toEqual([]);
  });
});
