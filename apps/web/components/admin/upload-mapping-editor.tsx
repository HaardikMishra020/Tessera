'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import {
  coerceDocument,
  type MappingDocument,
  type MappingTargetField,
} from '@/lib/admin/mapping-table';
import type { MappingPreview, ParserView } from '@/lib/admin/types';
import { callJson, type ApiFailure } from './client-api';
import { MappingEditor } from './mapping-editor';

export interface UploadMappingEditorProps {
  entityTypeKey: string;
  entityTypeFields: readonly MappingTargetField[];
  /** Column headers of the latest upload, from the run's metadata. */
  sampleColumns: readonly string[];
  parser: ParserView | null;
  /** The document to start from when no mapping exists yet. */
  starter: MappingDocument;
  children?: ReactNode;
}

/**
 * The mapping of an entity type's upload source (R1.22, R1.23, R2.17): owns the document and
 * the outcome of preview (`POST .../parser/preview`) and save (`PUT .../parser?version=`), and
 * hands them to the reusable editor. The sources screens wrap the same editor around their own
 * routes.
 */
export function UploadMappingEditor({
  entityTypeKey,
  entityTypeFields,
  sampleColumns,
  parser,
  starter,
  children,
}: UploadMappingEditorProps) {
  const router = useRouter();
  const [value, setValue] = useState<MappingDocument>(() =>
    parser ? coerceDocument(parser.definition, entityTypeKey) : starter,
  );
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [preview, setPreview] = useState<MappingPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const base = `/entity-types/${encodeURIComponent(entityTypeKey)}/parser`;

  async function run(mode: 'preview' | 'save'): Promise<void> {
    setFailure(null);
    setMessage(null);
    setBusy(mode);
    if (mode === 'preview') {
      const result = await callJson<MappingPreview>(`${base}/preview`, 'POST', value);
      setBusy(null);
      if (!result.ok) {
        setFailure(result);
        return;
      }
      setPreview(result.body);
      setMessage('Preview of the latest upload; nothing was written.');
      return;
    }
    const query = parser ? `?version=${parser.version}` : '';
    const result = await callJson<{ parser: ParserView; preview: MappingPreview }>(
      `${base}${query}`,
      'PUT',
      value,
    );
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setPreview(result.body.preview);
    setMessage(`Saved mapping version ${result.body.parser.version}.`);
    router.refresh();
  }

  return (
    <MappingEditor
      entityTypeFields={entityTypeFields}
      sampleColumns={sampleColumns}
      sampleRows={[]}
      value={value}
      onChange={setValue}
      onPreview={() => void run('preview')}
      onSave={() => void run('save')}
      preview={preview}
      status={{
        busy,
        message,
        failure,
        versionLabel: parser ? `version ${parser.version}` : 'not saved yet',
      }}
    >
      {children}
    </MappingEditor>
  );
}
