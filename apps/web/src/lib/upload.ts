import type { DocumentDTO, UploadConflictMode } from '@footnote/shared';
import { ApiError } from './api';

export interface UploadOptions {
  /** Upload as a new version of this document. */
  documentId?: string;
  onConflict?: UploadConflictMode;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Upload with progress reporting (fetch can't report upload progress, XHR can). */
export function uploadFile(file: File, opts: UploadOptions = {}): Promise<DocumentDTO> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    if (opts.onConflict) form.append('onConflict', opts.onConflict);
    form.append('file', file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', opts.documentId ? `/api/documents/${opts.documentId}/versions` : '/api/documents');
    xhr.withCredentials = true;
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body = xhr.response as { document?: DocumentDTO; error?: ApiError['body'] } | null;
      if (xhr.status >= 200 && xhr.status < 300 && body?.document) resolve(body.document);
      else
        reject(
          new ApiError(
            xhr.status,
            body?.error ?? { code: 'INTERNAL', message: 'The upload failed. Please try again.' },
          ),
        );
    };
    xhr.onerror = () =>
      reject(
        new ApiError(0, { code: 'INTERNAL', message: "Can't reach the server. Check your connection and try again." }),
      );
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}
