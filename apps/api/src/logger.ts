import { pino, type Logger } from 'pino';
import type { Config } from './config';

/**
 * Structured JSON logs. Document text, questions, answers, passwords and
 * session tokens are never logged: user content is private, and logs are
 * shipped to infrastructure the user never agreed to share documents with.
 */
export function createLogger(config: Pick<Config, 'LOG_LEVEL' | 'isProd' | 'isTest'>): Logger {
  return pino({
    level: config.isTest ? 'silent' : config.LOG_LEVEL,
    base: { service: 'footnote-api' },
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.content',
        '*.text',
      ],
      censor: '[redacted]',
    },
    ...(config.isProd
      ? {}
      : {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname,service' },
          },
        }),
  });
}

export type { Logger };
