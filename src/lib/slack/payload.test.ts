import { describe, it, expect } from 'vitest';
import { extractNoiFiles, NOI_FILE_INPUT_ACTION_ID } from './payload';

// Shape of view.state.values when a modal containing a file_input is submitted.
// Slack delivers full file objects (including url_private_download) for files
// uploaded through the file_input element.
function viewWithFiles(files: unknown[]) {
  return {
    state: {
      values: {
        noi_file_block: {
          [NOI_FILE_INPUT_ACTION_ID]: {
            type: 'file_input',
            files,
          },
        },
        some_other_block: {
          notes_input: { type: 'plain_text_input', value: 'hello' },
        },
      },
    },
  };
}

const pdfFile = {
  id: 'F0901KKLM',
  name: 'NOI_125_Court_St.pdf',
  mimetype: 'application/pdf',
  filetype: 'pdf',
  size: 482113,
  url_private: 'https://files.slack.com/files-pri/T1-F0901KKLM/noi.pdf',
  url_private_download:
    'https://files.slack.com/files-pri/T1-F0901KKLM/download/noi.pdf',
};

describe('extractNoiFiles', () => {
  it('finds the file_input files anywhere in state.values', () => {
    const files = extractNoiFiles(viewWithFiles([pdfFile]));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      id: 'F0901KKLM',
      name: 'NOI_125_Court_St.pdf',
      mimetype: 'application/pdf',
      url_private_download: pdfFile.url_private_download,
    });
  });

  it('returns multiple files when more than one was uploaded', () => {
    const files = extractNoiFiles(
      viewWithFiles([pdfFile, { ...pdfFile, id: 'F2', name: 'b.pdf' }]),
    );
    expect(files.map((f) => f.id)).toEqual(['F0901KKLM', 'F2']);
  });

  it('returns [] when no file_input block exists', () => {
    expect(
      extractNoiFiles({ state: { values: { b: { a: { type: 'plain_text_input', value: 'x' } } } } }),
    ).toEqual([]);
    expect(extractNoiFiles({})).toEqual([]);
    expect(extractNoiFiles({ state: { values: {} } })).toEqual([]);
  });

  it('skips file entries missing a download URL', () => {
    const files = extractNoiFiles(viewWithFiles([{ id: 'F3', name: 'x.pdf' }]));
    expect(files).toEqual([]);
  });
});
