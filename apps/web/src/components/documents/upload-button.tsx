'use client';

import { useRef } from 'react';
import { Upload } from 'lucide-react';
import { UPLOAD_ACCEPT } from '@footnote/shared';
import { Button, type ButtonProps } from '../ui/button';
import { useUploads } from './uploads';

interface UploadButtonProps extends Omit<ButtonProps, 'onClick'> {
  /** Upload one file as a new version of this document. */
  documentId?: string;
}

export function UploadButton({ documentId, children, ...props }: UploadButtonProps) {
  const input = useRef<HTMLInputElement>(null);
  const { addFiles } = useUploads();
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={UPLOAD_ACCEPT}
        multiple={!documentId}
        className="hidden"
        tabIndex={-1}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ''; // allow choosing the same file again
          if (files.length > 0) addFiles(files, { documentId });
        }}
      />
      <Button {...props} onClick={() => input.current?.click()}>
        <Upload className="size-4" aria-hidden />
        {children}
      </Button>
    </>
  );
}
