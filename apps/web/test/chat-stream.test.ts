import { describe, expect, it } from 'vitest';
import { SseParser } from '../src/lib/chat-stream';

describe('SseParser', () => {
  it('parses complete events and ignores heartbeats', () => {
    const parser = new SseParser();
    const events = parser.push(': ping\n\ndata: {"type":"status","stage":"searching"}\n\n');
    expect(events).toEqual([{ type: 'status', stage: 'searching' }]);
  });

  it('buffers events split across chunks', () => {
    const parser = new SseParser();
    expect(parser.push('data: {"type":"delta",')).toEqual([]);
    expect(parser.push('"text":"Hel')).toEqual([]);
    expect(parser.push('lo [1]"}\n')).toEqual([]);
    expect(parser.push('\ndata: {"type":"delta","text":"!"}\n\n')).toEqual([
      { type: 'delta', text: 'Hello [1]' },
      { type: 'delta', text: '!' },
    ]);
  });

  it('accepts CRLF line endings', () => {
    const parser = new SseParser();
    expect(parser.push('data: {"type":"status","stage":"writing"}\r\n\r\n')).toEqual([
      { type: 'status', stage: 'writing' },
    ]);
  });
});
