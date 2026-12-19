// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentEditor } from './document-editor';
import { TextInput } from './inputs';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

interface Doc {
  key: string;
  name: string;
  extra?: number;
}

function renderEditor(initialValue: Doc) {
  return render(
    <DocumentEditor<Doc>
      initialValue={initialValue}
      method="PUT"
      path="/things/{key}"
      testId="doc"
      form={({ value, onChange, errors }) => (
        <TextInput
          label="Name"
          value={value.name}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="doc-name"
        />
      )}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

describe('DocumentEditor', () => {
  it('opens on the form and shows form edits in the JSON tab, keeping fields the form lacks', () => {
    renderEditor({ key: 'a', name: 'A', extra: 7 });
    fireEvent.change(screen.getByTestId('doc-name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('doc-tab-json'));
    const text = (screen.getByTestId('doc-text') as HTMLTextAreaElement).value;
    expect(JSON.parse(text)).toEqual({ key: 'a', name: 'Renamed', extra: 7 });
  });

  it('carries valid JSON back to the form and refuses invalid JSON', () => {
    renderEditor({ key: 'a', name: 'A' });
    fireEvent.click(screen.getByTestId('doc-tab-json'));
    fireEvent.change(screen.getByTestId('doc-text'), {
      target: { value: '{"key":"a","name":"From JSON"}' },
    });
    fireEvent.click(screen.getByTestId('doc-tab-form'));
    expect((screen.getByTestId('doc-name') as HTMLInputElement).value).toBe('From JSON');

    fireEvent.click(screen.getByTestId('doc-tab-json'));
    fireEvent.change(screen.getByTestId('doc-text'), { target: { value: '{ nope' } });
    fireEvent.click(screen.getByTestId('doc-tab-form'));
    expect(screen.getByTestId('doc-text')).toBeTruthy();
    expect(screen.getByTestId('api-error').textContent).toMatch(/Not valid JSON/);
  });

  it('shows a refused save beside the input and in the summary', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: 'Invalid thing',
              details: { issues: [{ path: 'name', message: 'Too small' }] },
            }),
            { status: 422 },
          ),
      ),
    );
    renderEditor({ key: 'a', name: '' });
    fireEvent.submit(screen.getByTestId('doc'));
    expect(await screen.findByTestId('doc-name-error')).toHaveProperty('textContent', 'Too small');
    expect(screen.getByTestId('api-error').textContent).toContain('Invalid thing');
  });

  it('saves the document under its key', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ key: 'a' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderEditor({ key: 'a', name: 'A' });
    fireEvent.submit(screen.getByTestId('doc'));
    expect(await screen.findByTestId('doc-saved')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/things/a',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ key: 'a', name: 'A' }) }),
    );
  });
});
