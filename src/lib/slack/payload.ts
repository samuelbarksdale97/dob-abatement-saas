/**
 * Helpers for picking data out of Slack interaction payloads.
 */

export const NOI_FILE_INPUT_ACTION_ID = 'noi_files';
export const NOI_UPLOAD_MODAL_CALLBACK_ID = 'noi_upload_modal';

export interface SlackUploadedFile {
  id: string;
  name: string;
  mimetype: string;
  size?: number;
  url_private_download: string;
}

interface StateValueEntry {
  type?: string;
  files?: Array<Record<string, unknown>>;
}

/**
 * Pull the uploaded file objects out of a view_submission payload's
 * view.state.values. Files uploaded through a file_input element arrive as
 * full Slack file objects (id, name, mimetype, url_private_download, ...)
 * which the app — holding files:read — can download directly with its bot
 * token.
 */
export function extractNoiFiles(view: unknown): SlackUploadedFile[] {
  const values = (view as { state?: { values?: Record<string, Record<string, StateValueEntry>> } })
    ?.state?.values;
  if (!values) return [];

  const files: SlackUploadedFile[] = [];
  for (const block of Object.values(values)) {
    const entry = block[NOI_FILE_INPUT_ACTION_ID];
    if (!entry?.files) continue;
    for (const f of entry.files) {
      if (typeof f.id === 'string' && typeof f.url_private_download === 'string') {
        files.push({
          id: f.id,
          name: typeof f.name === 'string' ? f.name : 'upload.pdf',
          mimetype: typeof f.mimetype === 'string' ? f.mimetype : 'application/octet-stream',
          size: typeof f.size === 'number' ? f.size : undefined,
          url_private_download: f.url_private_download,
        });
      }
    }
  }
  return files;
}
