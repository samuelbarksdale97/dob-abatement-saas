/**
 * Server-side equivalent of the browser submission-data preparation in
 * generate-pdf-button.tsx: builds SubmissionPdfData (photos as data URLs) so
 * the SAME generateSubmissionPdf layout runs in Node for the Slack surface.
 * Mirrors the web mapping exactly: one PDF item per inspector photo, AFTER
 * photos matched via metadata.inspector_photo_id with a legacy_{item_id}
 * fallback.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { renderPdfPages } from './render-page-server';
import type { SubmissionPdfData, SubmissionPdfItem } from './generate-submission';

export interface SubmissionContact {
  name: string;
  company: string;
  email: string;
  phone: string | null;
}

interface PhotoRow {
  id: string;
  violation_item_id: string | null;
  photo_type: string;
  page_number: number | null;
  storage_path: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export async function buildSubmissionPdfDataServer(
  supabase: SupabaseClient,
  violationId: string,
  contact: SubmissionContact,
): Promise<{ data: SubmissionPdfData; noticeId: string | null }> {
  const { data: violation, error: vErr } = await supabase
    .from('violations')
    .select('notice_id, infraction_address, respondent, date_of_service, pdf_storage_path')
    .eq('id', violationId)
    .single();
  if (vErr || !violation) throw new Error(`Violation not found: ${vErr?.message}`);

  const { data: items } = await supabase
    .from('violation_items')
    .select('id, item_number, violation_code, priority, abatement_deadline, fine, violation_description, specific_location, task_description, date_of_infraction, time_of_infraction')
    .eq('violation_id', violationId)
    .order('item_number');

  const { data: photos } = await supabase
    .from('photos')
    .select('id, violation_item_id, photo_type, page_number, storage_path, metadata, created_at')
    .eq('violation_id', violationId)
    .order('created_at');

  const inspectorsByItem = new Map<string, PhotoRow[]>();
  const afterByInspector = new Map<string, PhotoRow>();
  for (const photo of (photos ?? []) as PhotoRow[]) {
    if (photo.photo_type === 'INSPECTOR' && photo.violation_item_id) {
      const list = inspectorsByItem.get(photo.violation_item_id) ?? [];
      list.push(photo);
      inspectorsByItem.set(photo.violation_item_id, list);
    } else if (photo.photo_type === 'AFTER') {
      // Same keying as the web app: inspector link if present, else legacy per-item
      const key = (photo.metadata?.inspector_photo_id as string | undefined) ??
        `legacy_${photo.violation_item_id}`;
      afterByInspector.set(key, photo); // later created_at wins (sorted asc)
    }
  }

  // Render all needed inspector pages from the NOI PDF in one pass
  const neededPages = [...new Set(
    (photos ?? [])
      .filter((p) => p.photo_type === 'INSPECTOR' && p.page_number != null)
      .map((p) => p.page_number as number),
  )];
  const inspectorDataUrlByPage = new Map<number, string>();
  if (neededPages.length > 0) {
    const { data: pdfBlob, error: dlErr } = await supabase.storage
      .from('noi-pdfs')
      .download(violation.pdf_storage_path);
    if (!pdfBlob) throw new Error(`NOI PDF download failed: ${dlErr?.message}`);
    const rendered = await renderPdfPages(
      Buffer.from(await pdfBlob.arrayBuffer()),
      neededPages,
      2.0,
    );
    for (const page of rendered) {
      inspectorDataUrlByPage.set(
        page.pageNumber,
        `data:image/png;base64,${page.buffer.toString('base64')}`,
      );
    }
  }

  const afterDataUrl = async (photo: PhotoRow | undefined): Promise<string | null> => {
    if (!photo) return null;
    try {
      const { data: blob } = await supabase.storage
        .from('contractor-photos')
        .download(photo.storage_path);
      if (!blob) return null;
      return await normalizeToJpegDataUrl(Buffer.from(await blob.arrayBuffer()));
    } catch (err) {
      console.warn(`Skipping AFTER photo ${photo.id}:`, err);
      return null;
    }
  };

  const pdfItems: SubmissionPdfItem[] = [];
  let pairIndex = 0;
  for (const item of items ?? []) {
    const inspectors = inspectorsByItem.get(item.id) ?? [];
    const base = {
      violation_code: item.violation_code || '—',
      priority: item.priority,
      abatement_deadline: item.abatement_deadline || '60 Days',
      fine: item.fine,
      violation_description: item.violation_description,
      specific_location: item.specific_location,
      task_description: item.task_description,
      date_of_infraction: item.date_of_infraction,
      time_of_infraction: item.time_of_infraction,
    };

    if (inspectors.length === 0) {
      pairIndex++;
      pdfItems.push({
        ...base,
        item_number: item.item_number ?? pairIndex,
        inspectorPhotoDataUrl: null,
        remediationPhotoDataUrl: await afterDataUrl(afterByInspector.get(`legacy_${item.id}`)),
      });
      continue;
    }

    for (const inspectorPhoto of inspectors) {
      pairIndex++;
      pdfItems.push({
        ...base,
        item_number: item.item_number ?? pairIndex,
        inspectorPhotoDataUrl: inspectorPhoto.page_number != null
          ? inspectorDataUrlByPage.get(inspectorPhoto.page_number) ?? null
          : null,
        remediationPhotoDataUrl: await afterDataUrl(
          afterByInspector.get(inspectorPhoto.id) ?? afterByInspector.get(`legacy_${item.id}`),
        ),
      });
    }
  }

  const data: SubmissionPdfData = {
    address: violation.infraction_address || 'N/A',
    respondent: violation.respondent || 'N/A',
    noiNumber: violation.notice_id || 'N/A',
    noiDate: violation.date_of_service
      ? new Date(violation.date_of_service).toLocaleDateString('en-US')
      : 'N/A',
    contactName: contact.name,
    contactCompany: contact.company,
    contactEmail: contact.email,
    contactPhone: contact.phone,
    items: pdfItems,
  };

  return { data, noticeId: violation.notice_id };
}

/**
 * Re-encode an uploaded contractor photo to a JPEG data URL via
 * @napi-rs/canvas — normalizes JPEG/PNG/WebP for jsPDF; formats canvas can't
 * decode (e.g. HEIC) throw and the photo is skipped by the caller.
 */
async function normalizeToJpegDataUrl(buffer: Buffer): Promise<string> {
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const img = await loadImage(buffer);
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.85);
}
