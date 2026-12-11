import type { Response } from 'express';
import type { ChatStreamEvent } from '@footnote/shared';

export interface EventStream {
  send(event: ChatStreamEvent): void;
  close(): void;
}

/**
 * Server-sent events, one JSON object per event. Headers stop proxies from
 * buffering or compressing the stream, and a comment line every 15 seconds
 * keeps idle connections from being cut while the model thinks.
 */
export function openEventStream(res: Response): EventStream {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15_000);
  return {
    send(event) {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    },
  };
}
