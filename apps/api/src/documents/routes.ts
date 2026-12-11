import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { renameDocumentSchema, UPLOAD_CONFLICT_MODES, type DocumentListResponse } from '@footnote/shared';
import type { AppContext } from '../context';
import { authUser } from '../auth/middleware';
import { AppError } from '../http/errors';
import { limiter } from '../http/middleware';
import { uuidParam, validate } from '../http/validate';
import {
  deleteDocument,
  getDocument,
  getDocumentFile,
  listDocuments,
  renameDocument,
  retryLatestVersion,
  uploadDocument,
  type UploadedFile,
} from './service';

const uploadFieldsSchema = z.object({
  onConflict: z.enum(UPLOAD_CONFLICT_MODES).default('ask'),
});

/** RFC 6266 / 5987: an ASCII fallback plus the exact UTF-8 name. */
export function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const fallback = filename.replace(/[^ -~]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function documentsRouter(ctx: AppContext): Router {
  const router = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ctx.config.maxUploadBytes, files: 1, fields: 4, fieldSize: 1024, parts: 6 },
    // Browsers send the filename as raw UTF-8; busboy's default (latin1) would mangle accented names.
    defParamCharset: 'utf8',
  });
  const singleFile: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        next(new AppError('FILE_TOO_LARGE', `Files can be up to ${ctx.config.MAX_UPLOAD_MB} MB.`));
        return;
      }
      next(err);
    });
  };
  const uploadLimit = limiter({
    keyPrefix: 'upload',
    windowMs: 60 * 60 * 1000,
    limit: ctx.config.UPLOAD_RATE_LIMIT_PER_HOUR,
    byUser: true,
    message: 'Too many uploads in the last hour. Please wait a while and try again.',
  });

  const requireFile = (req: Request): UploadedFile => {
    if (!req.file) throw new AppError('VALIDATION_ERROR', 'Choose a file to upload.');
    return { originalname: req.file.originalname, buffer: req.file.buffer };
  };

  router.get('/', async (req, res) => {
    const body: DocumentListResponse = { documents: await listDocuments(ctx, authUser(req).id) };
    res.json(body);
  });

  router.post('/', uploadLimit, singleFile, async (req, res) => {
    const file = requireFile(req);
    const { onConflict } = validate(uploadFieldsSchema, req.body ?? {});
    const { document } = await uploadDocument(ctx, authUser(req).id, file, { onConflict });
    res.status(201).json({ document });
  });

  router.get('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    res.json({ document: await getDocument(ctx, authUser(req).id, id) });
  });

  router.patch('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    const { title } = validate(renameDocumentSchema, req.body);
    res.json({ document: await renameDocument(ctx, authUser(req).id, id, title) });
  });

  router.delete('/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    await deleteDocument(ctx, authUser(req).id, id);
    res.status(204).end();
  });

  /** Upload a newer version. Answers keep coming from the current one until the new one is ready. */
  router.post('/:id/versions', uploadLimit, singleFile, async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    const file = requireFile(req);
    const { document } = await uploadDocument(ctx, authUser(req).id, file, {
      onConflict: 'new_version',
      documentId: id,
    });
    res.status(201).json({ document });
  });

  router.post('/:id/retry', async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    res.json({ document: await retryLatestVersion(ctx, authUser(req).id, id) });
  });

  router.get('/:id/file', async (req, res) => {
    const id = uuidParam(req.params.id, 'Document');
    const file = await getDocumentFile(ctx, authUser(req).id, id);
    // PDFs open in the browser's viewer (so citations can link to a page); everything else downloads.
    const inline = file.mimeType === 'application/pdf' && req.query.download === undefined;
    if (inline) res.removeHeader('Content-Security-Policy'); // a strict CSP breaks built-in PDF viewers
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.data.length));
    res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', file.filename));
    // Private and deletable: never cache it anywhere, including the browser.
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(file.data);
  });

  return router;
}
