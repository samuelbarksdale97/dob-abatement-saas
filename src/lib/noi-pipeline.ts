import { createAdminClient } from '@/lib/supabase/server';
import { parseNOIPdf, analyzePdfPages } from '@/lib/ai/gemini';
import { inspectNOI } from '@/lib/pdf/noi-inventory';
import { deadlineDate, planEvidence, reconcilePages, verifiedPeriods } from '@/lib/noi-evidence';
import { ParseLogger } from '@/lib/parse-logger';
import { normalizeAddress, findMatchingProperty } from '@/lib/address-normalization';
import type { NOIParseResult, ParseCosts } from '@/lib/ai/schemas';

export interface ParseJob {
  violationId: string;
  pdfStoragePath: string;
  orgId: string;
}

interface ParseSteps {
  run<T>(name: string, task: () => Promise<T>): Promise<T>;
  waitForDecision?: () => Promise<boolean>;
}

export interface ResumeParse {
  parsed: NOIParseResult;
  originalId: string;
}

// Web requests use Next's after() lifetime; email imports retain durable Inngest steps.
// Never put raw exceptions from external services in the user-visible progress record.
export async function runWebParse(job: ParseJob, resume?: ResumeParse) {
  try {
    return await runNOIPipeline(job, { run: (_, task) => task() }, resume);
  } catch (error) {
    console.error('NOI web parse failed', job.violationId, error instanceof Error ? error.name : 'database error');
    await markParseFailed(job);
    return { success: false, violationId: job.violationId };
  }
}

export async function markParseFailed(job: ParseJob) {
  const db = createAdminClient();
  const { data } = await db.from('violations')
    .select('parse_metadata')
    .eq('org_id', job.orgId)
    .eq('id', job.violationId)
    .maybeSingle();
  const metadata = data?.parse_metadata;
  const steps = metadata?.steps?.map((step: { status: string }) => step.status !== 'running' ? step : {
    ...step,
    status: 'failed',
    completed_at: new Date().toISOString(),
    message: 'This step could not finish. Your PDF is saved.',
  });
  const { error: writeError } = await db.from('violations')
    .update({ parse_status: 'failed', notice_id: null, ...(steps && { parse_metadata: { ...metadata, steps } }) })
    .eq('org_id', job.orgId)
    .eq('id', job.violationId)
    .eq('pdf_storage_path', job.pdfStoragePath)
    .in('parse_status', ['pending', 'processing']);
  if (writeError) throw writeError;
}

export async function runNOIPipeline(job: ParseJob, step: ParseSteps, resume?: ResumeParse) {
  const { violationId, pdfStoragePath, orgId } = job;
  const supabase = createAdminClient();
  const log = new ParseLogger(violationId);

  // Only one worker can start an upload. Resuming a confirmed duplicate uses the
  // saved extraction and never re-bills the first model call.
  const claimed = await step.run('init', async () => {
    const { data, error } = await supabase
      .from('violations')
      .update({ status: 'PARSING', parse_status: 'processing' })
      .eq('id', violationId)
      .eq('org_id', orgId)
      .eq('pdf_storage_path', pdfStoragePath)
      .eq('parse_status', resume ? 'duplicate_pending' : 'pending')
      .select('id')
      .maybeSingle();
    if (error) throw error;
    return !!data;
  });
  if (!claimed) return { success: false, violationId, skipped: true };
  log.info('init', resume ? 'Resuming confirmed replacement' : 'Parse pipeline started', { violationId });

  // Reuse the same bytes across stages within one worker. Durable steps
  // may run on different workers: never serialize PDF bytes as step output.
  let cached: Buffer | undefined;
  const readPdf = async () => {
    if (!cached) {
      const { data, error } = await supabase.storage.from('noi-pdfs').download(pdfStoragePath);
      if (error || !data) throw new Error('Cannot read original notice');
      cached = Buffer.from(await data.arrayBuffer());
    }
    return cached;
  };

  // STEP 1: AI Parse — Download PDF, send to Gemini, get structured data
  // ================================================================
  const extracted = resume?.parsed ?? await step.run('ai-parse', async () => {
    await log.stepStart('ai_parse', 'Downloading PDF and sending to Gemini for structured extraction');

    const buffer = await log.timed('ai_parse', 'Download PDF from storage', readPdf);
    log.info('ai_parse', 'PDF downloaded', { pdf_size_bytes: buffer.length });

    // Do: Send to Gemini
    const geminiResult = await log.timed(
      'ai_parse', 'Gemini structured extraction',
      () => parseNOIPdf(buffer),
    );

    // Verify: Check extraction quality
    const v = geminiResult.meta.validation;
    const verification = {
      passed: v.has_notice_id && v.has_address && geminiResult.meta.work_order_count > 0,
      checks: [
        { name: 'notice_id present', passed: v.has_notice_id, detail: geminiResult.parsed.notice_level_data.notice_id || 'empty' },
        { name: 'respondent present', passed: v.has_respondent, detail: geminiResult.parsed.notice_level_data.respondent || 'empty' },
        { name: 'address present', passed: v.has_address, detail: geminiResult.parsed.notice_level_data.infraction_address || 'empty' },
        { name: 'date valid', passed: v.has_date, detail: geminiResult.parsed.notice_level_data.date_of_service || 'empty' },
        { name: 'fines present', passed: v.has_fines, detail: geminiResult.parsed.notice_level_data.total_fines || 'empty' },
        { name: 'work_orders found', passed: geminiResult.meta.work_order_count > 0, detail: `${geminiResult.meta.work_order_count} items` },
        { name: 'all items have codes', passed: v.all_items_have_code },
        { name: 'all items have descriptions', passed: v.all_items_have_description },
      ],
    };

    log.info('ai_parse', 'Token usage', {
      prompt_tokens: geminiResult.meta.usage.prompt_tokens,
      output_tokens: geminiResult.meta.usage.output_tokens,
      thoughts_tokens: geminiResult.meta.usage.thoughts_tokens,
      cost_usd: geminiResult.meta.usage.cost_usd,
    });

    await log.stepComplete(
      'ai_parse',
      `Extracted ${geminiResult.meta.work_order_count} violation items from ${geminiResult.meta.pdf_size_bytes} byte PDF`,
      verification,
      {
        items_found: geminiResult.meta.work_order_count,
        gemini_meta: geminiResult.meta,
        costs: { ai_parse: geminiResult.meta.usage },
      },
    );

    return geminiResult.parsed;
  });

  // Validate against physical pages even when resuming an older duplicate prompt.
  const { inventory, periods } = await step.run('verify-source', async () => {
    try {
      const inventory = await inspectNOI(await readPdf());
      return { inventory, periods: verifiedPeriods(extracted.work_orders, inventory.rows) };
    } catch (err) {
      await log.stepFail('ai_parse', 'Could not verify every item against the original PDF. Your upload is saved for review.');
      throw err;
    }
  });
  const aiResult = {
    ...extracted,
    notice_level_data: { ...extracted.notice_level_data, notice_id: extracted.notice_level_data.notice_id.trim().toUpperCase() },
    work_orders: extracted.work_orders.map((order, i) => ({ ...order, abatement_deadline: periods[i] })),
  };

  // A web request must finish while the user decides. Store the extraction with
  // the prompt so the next authenticated request can resume without Inngest.
  const atomicPublish = process.env.NOI_ATOMIC_PUBLISH === 'true';
  let replaceId = resume?.originalId;
  if (replaceId && !atomicPublish) throw new Error('Replacement requires atomic publishing');
  if (!resume) {
    const existingId = await step.run('check-duplicate', async () => {
      const noticeId = aiResult.notice_level_data.notice_id;
      if (!noticeId) return null;
      const { data: existing, error } = await supabase
        .from('violations')
        .select('id')
        .eq('org_id', orgId)
        .eq('notice_id', noticeId)
        .or('parse_status.is.null,parse_status.not.in.(failed,duplicate)')
        .neq('id', violationId)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return existing ? String(existing.id) : null;
    });

    if (existingId) {
      await step.run('pause-duplicate', async () => {
        log.setExtra('duplicate_detected', true);
        log.setExtra('replacement_locked', !atomicPublish);
        log.setExtra('duplicate_violation_id', existingId);
        log.setExtra('existing_notice_id', aiResult.notice_level_data.notice_id);
        if (!step.waitForDecision) {
          const { error } = await supabase.from('violations')
            .update({ raw_ai_output: aiResult }).eq('id', violationId);
          if (error) throw error;
          log.setExtra('web_duplicate', true);
        }
        await log.flush('duplicate_pending');
      });
      if (!step.waitForDecision) return { success: false, violationId, isDuplicate: true };

      if (!await step.waitForDecision() || !atomicPublish) {
        await step.run('halt-duplicate', async () => {
          const { error } = await supabase.from('violations')
            .update({ status: 'CLOSED', parse_status: 'duplicate' })
            .eq('id', violationId);
          if (error) throw error;
        });
        return { success: false, violationId, isDuplicate: true };
      }
      await step.run('resume-duplicate', async () => {
        const { error } = await supabase.from('violations')
          .update({ parse_status: 'processing' }).eq('id', violationId).eq('org_id', orgId)
          .eq('parse_status', 'duplicate_pending').select('id').single();
        if (error) throw error;
      });
      replaceId = existingId;
    }
  }

  // STEP 2: Insert Records — Write parsed data to Supabase
  // ================================================================
  await step.run('insert-records', async () => {
    await log.stepStart('insert_records', 'Saving parsed data to database');

    const { notice_level_data, work_orders } = aiResult;

    const parseFine = (fineStr: string): number | null => {
      if (!fineStr) return null;
      // Strip dollar sign and whitespace
      let cleaned = fineStr.replace(/[$\s]/g, '');
      // Handle ambiguous last separator: if the last comma or period has exactly
      // 2 digits after it, treat it as the decimal point. This handles Gemini
      // returning "2,358,00" (comma instead of period) or EU-style formatting.
      const lastSep = cleaned.search(/[.,]\d{2}$/);
      if (lastSep !== -1) {
        const before = cleaned.slice(0, lastSep).replace(/[.,]/g, '');
        const after = cleaned.slice(lastSep + 1);
        cleaned = `${before}.${after}`;
      } else {
        cleaned = cleaned.replace(/[,]/g, '');
      }
      const num = parseFloat(cleaned);
      return isNaN(num) ? null : num;
    };

    const parseDate = (dateStr: string): string | null => {
      if (!dateStr) return null;
      const parts = dateStr.split('/');
      if (parts.length !== 3) return null;
      const [month, day, year] = parts;
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    };

    const serviceDate = parseDate(notice_level_data.date_of_service);
    const dueDate = deadlineDate(serviceDate, periods);
    log.setExtra('deadline_review', !dueDate);

    log.info('insert_records', 'Parsed notice-level fields', {
      notice_id: notice_level_data.notice_id,
      respondent: notice_level_data.respondent,
      service_date: serviceDate,
      deadline_date: dueDate,
      total_fines: parseFine(notice_level_data.total_fines),
    });

    // Task: Update violation record
    const updateResult = await log.timed(
      'insert_records', 'Update violation record',
      async () => supabase
        .from('violations')
        .update({
          notice_id: null,
          respondent: notice_level_data.respondent,
          infraction_address: notice_level_data.infraction_address,
          date_of_service: serviceDate,
          total_fines: parseFine(notice_level_data.total_fines),
          abatement_deadline: dueDate,
          priority: Math.min(...work_orders.map(wo => wo.priority), 3),
          raw_ai_output: aiResult,
        })
        .eq('id', violationId),
    );
    const updateError = updateResult.error;

    if (updateError) {
      await log.stepFail('insert_records', `Violation update failed: ${updateError.message}`, {
        error_code: updateError.code,
        error_details: updateError.details,
      });
      throw new Error(`Failed to update violation: ${updateError.message}`);
    }

    // Delete any existing items from a previous run (idempotent on retry)
    const { error: clearError } = await supabase.from('violation_items').delete()
      .eq('org_id', orgId).eq('violation_id', violationId);
    if (clearError) throw clearError;

    // Task: Insert violation items
    const items = work_orders.map(wo => ({
      org_id: orgId,
      violation_id: violationId,
      item_number: wo.item_number,
      violation_code: wo.violation_code,
      priority: wo.priority,
      abatement_deadline: wo.abatement_deadline,
      fine: parseFine(wo.fine),
      violation_description: wo.violation_description,
      specific_location: wo.specific_location,
      floor_number: wo.floor_number,
      date_of_infraction: parseDate(wo.date_of_infraction),
      time_of_infraction: wo.time_of_infraction,
      task_description: wo.task_description,
    }));

    const insertResult = await log.timed(
      'insert_records', `Insert ${items.length} violation items`,
      async () => supabase.from('violation_items').insert(items),
    );
    const insertError = insertResult.error;

    if (insertError) {
      await log.stepFail('insert_records', `Item insert failed: ${insertError.message}`, {
        error_code: insertError.code,
        error_details: insertError.details,
        items_attempted: items.length,
      });
      throw new Error(`Failed to insert violation items: ${insertError.message}`);
    }

    // Verify: Count what was actually written
    const { count } = await supabase
      .from('violation_items')
      .select('*', { count: 'exact', head: true })
      .eq('violation_id', violationId);

    await log.stepComplete(
      'insert_records',
      `Saved ${count} violation items`,
      {
        passed: count === items.length,
        checks: [
          { name: 'violation updated', passed: !updateError },
          { name: 'items inserted', passed: !insertError, detail: `${items.length} items` },
          { name: 'count matches', passed: count === items.length, detail: `DB has ${count}, expected ${items.length}` },
        ],
      },
    );
  });

  // ================================================================
  // STEP 3: Auto-Link Property & Unit — Match or create property/unit
  // from the parsed infraction_address (BR-004)
  // ================================================================
  await step.run('auto-link-property', async () => {
    await log.stepStart('auto_link', 'Matching violation to property and unit');

    // Read the violation's infraction_address (set in insert-records step)
    const { data: violation } = await supabase
      .from('violations')
      .select('infraction_address')
      .eq('id', violationId)
      .single();

    const rawAddress = violation?.infraction_address;
    if (!rawAddress) {
      await log.stepComplete('auto_link', 'No infraction address — skipping property linking', {
        passed: true,
        checks: [{ name: 'address available', passed: false, detail: 'Skipped — no address' }],
      });
      return;
    }

    const { street, unit: unitNumber } = normalizeAddress(rawAddress);
    log.info('auto_link', 'Normalized address', { raw: rawAddress, street, unit: unitNumber });

    // Query existing properties for this org
    const { data: existingProperties } = await supabase
      .from('properties')
      .select('id, address')
      .eq('org_id', orgId);

    let propertyId = findMatchingProperty(rawAddress, existingProperties || []);

    // Create property if no match found
    if (!propertyId) {
      // Use the raw address (with proper casing) for display
      // Extract city/state from address if present (often NOIs have "CITY, ST" at the end)
      const { data: newProp, error: propError } = await supabase
        .from('properties')
        .insert({
          org_id: orgId,
          address: rawAddress
            .replace(/,?\s*unit[:\s]+\S+/i, '')
            .replace(/,?\s*apt[.:\s]+\S+/i, '')
            .replace(/,?\s*#\S+/, '')
            .replace(/,?\s*washington\s*,?\s*d\.?c\.?\s*\d{5}(-\d{4})?/i, '')
            .replace(/,?\s*washington\s*,?\s*d\.?c\.?/i, '')
            .replace(/\s+\d{5}(-\d{4})?\s*$/, '')
            .trim(),
          city: '',
          state: 'DC',
        })
        .select('id')
        .single();

      if (propError) {
        log.error('auto_link', `Failed to create property: ${propError.message}`);
      } else {
        propertyId = newProp.id;
        log.info('auto_link', 'Created new property', { property_id: propertyId });
      }
    } else {
      log.info('auto_link', 'Matched existing property', { property_id: propertyId });
    }

    // Handle unit linking
    let unitId: string | null = null;
    if (propertyId && unitNumber) {
      // Check if unit already exists
      const { data: existingUnit } = await supabase
        .from('units')
        .select('id')
        .eq('property_id', propertyId)
        .eq('unit_number', unitNumber)
        .maybeSingle();

      if (existingUnit) {
        unitId = existingUnit.id;
        log.info('auto_link', 'Matched existing unit', { unit_id: unitId, unit_number: unitNumber });
      } else {
        const { data: newUnit, error: unitError } = await supabase
          .from('units')
          .insert({
            org_id: orgId,
            property_id: propertyId,
            unit_number: unitNumber,
          })
          .select('id')
          .single();

        if (unitError) {
          log.error('auto_link', `Failed to create unit: ${unitError.message}`);
        } else {
          unitId = newUnit.id;
          log.info('auto_link', 'Created new unit', { unit_id: unitId, unit_number: unitNumber });
        }
      }
    }

    // Update violation with property_id and unit_id
    if (propertyId) {
      const updateFields: Record<string, string | null> = { property_id: propertyId };
      if (unitId) updateFields.unit_id = unitId;

      const { error: linkError } = await supabase
        .from('violations')
        .update(updateFields)
        .eq('id', violationId);

      if (linkError) {
        log.error('auto_link', `Failed to link violation: ${linkError.message}`);
      }
    }

    await log.stepComplete(
      'auto_link',
      propertyId
        ? `Linked to property${unitId ? ` + unit ${unitNumber}` : ''}`
        : 'Could not link to property',
      {
        passed: !!propertyId,
        checks: [
          { name: 'property linked', passed: !!propertyId, detail: propertyId || 'none' },
          { name: 'unit linked', passed: !!unitId, detail: unitId ? `unit ${unitNumber}` : 'no unit in address' },
        ],
      },
    );
  });

  // ================================================================
  // STEP 4: Analyze Pages — Gemini identifies evidence photos per page
  // (was Step 3 before auto-link was added)
  // ================================================================
  const pageAnalysis = await step.run('analyze-pages', async () => {
    await log.stepStart('analyze_pages', 'Sending PDF to Gemini for page-level analysis');

    const buffer = await readPdf();

    const geminiResult = await log.timed(
      'analyze_pages', 'Gemini page-level analysis',
      () => analyzePdfPages(buffer),
    );

    log.info('analyze_pages', 'Page analysis details', {
      total_pages: geminiResult.meta.total_pages,
      evidence_photos: geminiResult.meta.evidence_photo_count,
      pages_with_codes: geminiResult.meta.pages_with_codes,
      page_summary: geminiResult.analysis.pages.map(p => ({
        page: p.page_number,
        code: p.violation_code,
        is_photo: p.is_evidence_photo,
        desc: p.description?.slice(0, 80),
      })),
    });

    log.info('analyze_pages', 'Token usage', {
      prompt_tokens: geminiResult.meta.usage.prompt_tokens,
      output_tokens: geminiResult.meta.usage.output_tokens,
      thoughts_tokens: geminiResult.meta.usage.thoughts_tokens,
      cost_usd: geminiResult.meta.usage.cost_usd,
    });

    await log.stepComplete(
      'analyze_pages',
      `Analyzed ${geminiResult.meta.total_pages} pages, found ${geminiResult.meta.evidence_photo_count} evidence photos`,
      {
        passed: geminiResult.meta.total_pages > 0,
        checks: [
          { name: 'pages detected', passed: geminiResult.meta.total_pages > 0, detail: `${geminiResult.meta.total_pages} pages` },
          { name: 'evidence photos found', passed: geminiResult.meta.evidence_photo_count > 0, detail: `${geminiResult.meta.evidence_photo_count} photos` },
        ],
      },
      {
        total_pages: geminiResult.meta.total_pages,
        gemini_page_meta: geminiResult.meta,
        costs: { analyze_pages: geminiResult.meta.usage },
      },
    );

    return { pages: reconcilePages(geminiResult.analysis.pages, inventory) };
  });

  // ================================================================
  // STEP 5: Match Photos — Link evidence photos to violation items
  // ================================================================
  await step.run('match-photos', async () => {
    await log.stepStart('match_photos', 'Matching evidence photos to violation items by code');

    const { data: items, error: itemError } = await supabase
      .from('violation_items')
      .select('id, violation_code, specific_location, task_description')
      .eq('org_id', orgId)
      .eq('violation_id', violationId);

    if (itemError || !items || items.length !== aiResult.work_orders.length) {
      throw new Error('Cannot verify all saved repair items');
    }
    const plan = planEvidence(pageAnalysis.pages, items, inventory.pageCount);
    const unmatched = plan.filter(p => !p.itemId).length;
    const { error: clearError } = await supabase.from('photos').delete()
      .eq('org_id', orgId).eq('violation_id', violationId).eq('photo_type', 'INSPECTOR');
    if (clearError) throw clearError;

    if (plan.length) {
      // One batch: a failed insert cannot silently drop a page from the case.
      const { error } = await supabase.from('photos').insert(plan.map(page => ({
        org_id: orgId,
        violation_id: violationId,
        violation_item_id: page.itemId,
        photo_type: 'INSPECTOR',
        storage_path: pdfStoragePath,
        file_name: 'page_' + page.page_number + '.pdf',
        page_number: page.page_number,
        matched_violation_code: page.violation_code,
        status: page.itemId ? 'APPROVED' : 'PENDING_REVIEW',
        metadata: {
          description: page.description, caption: page.caption, location: page.location,
          match_reason: page.reason, evidence_version: 2,
        },
      })));
      if (error) throw new Error('Could not save inspector evidence');
    }
    await log.stepComplete('match_photos', 'Saved ' + plan.length + ' photos; ' + unmatched + ' need review', {
      passed: true,
      checks: [{ name: 'every page assigned', passed: !unmatched }],
    }, {
      evidence_version: 2,
      total_pages: inventory.pageCount,
      evidence_pages: plan.map(page => page.page_number),
      photos_matched: plan.length - unmatched,
      photos_unmatched: unmatched,
      match_details: plan.map(p => ({
        page: p.page_number, code: p.violation_code, matched_item_id: p.itemId, reason: p.reason,
      })),
    });
  });

  // ============================================================
  // STEP 6: Mark Complete — Final verification
  // ================================================================
  const published = await step.run('mark-complete', async () => {
    await log.stepStart('complete', 'Finalizing parse');

    // Final verification: check everything is populated
    const { count: itemCount } = await supabase
      .from('violation_items')
      .select('*', { count: 'exact', head: true })
      .eq('violation_id', violationId);

    const { data: saved, error: savedError } = await supabase.from('photos')
      .select('page_number, violation_item_id').eq('org_id', orgId)
      .eq('violation_id', violationId).eq('photo_type', 'INSPECTOR');
    const pages = pageAnalysis.pages.filter(p => p.is_evidence_photo);
    if (savedError || !saved || saved.length !== pages.length ||
        pages.some(p => !saved.some(s => s.page_number === p.page_number)) ||
        itemCount !== aiResult.work_orders.length) {
      throw new Error('Saved records do not match the source inventory');
    }
    const photoCount = saved.length;

    // Read accumulated costs from parse_metadata (written by previous steps)
    const { data: violationRow } = await supabase
      .from('violations')
      .select('parse_metadata')
      .eq('id', violationId)
      .single();
    const meta = (violationRow?.parse_metadata as Record<string, unknown>) || {};
    const existingCosts = (meta.costs || {}) as ParseCosts;
    const totalCost = (existingCosts.ai_parse?.cost_usd ?? 0) + (existingCosts.analyze_pages?.cost_usd ?? 0);

    log.info('complete', 'Final counts', {
      item_count: itemCount,
      photo_count: photoCount,
      total_cost_usd: totalCost,
    });

    const notice = aiResult.notice_level_data.notice_id;
    if (!notice || !itemCount) throw new Error('Missing notice or repair items');
    let outcome: string;
    if (atomicPublish) {
      const result = await supabase.rpc('finish_noi_import', {
        tenant: orgId, incoming: violationId, notice, original: replaceId ?? null,
        expected_items: itemCount, evidence_pages: pages.map(p => p.page_number),
      });
      if (result.error) throw new Error('Could not publish verified notice');
      outcome = result.data;
    } else {
      // Until migration 014 is enabled, never replace. Claim only after every
      // page is saved; re-read other claims in database timestamp order.
      const { data: claim, error } = await supabase.from('violations')
        .update({ notice_id: notice }).eq('id', violationId).eq('org_id', orgId)
        .eq('parse_status', 'processing').select('id, updated_at').single();
      if (error || !claim) throw new Error('Could not reserve notice');
      const { data: others, error: readError } = await supabase.from('violations')
        .select('id, parse_status, updated_at').eq('org_id', orgId).eq('notice_id', notice)
        .neq('id',violationId);
      if (readError || !others) throw new Error('Could not check existing notices');
      outcome = others.some(row => row.parse_status !== 'failed' && row.parse_status !== 'duplicate' &&
        (row.parse_status !== 'processing' || row.updated_at < claim.updated_at ||
        (row.updated_at === claim.updated_at && row.id < claim.id))) ? 'duplicate' : 'completed';
      if (outcome === 'completed') {
        const { data, error: writeError } = await supabase.from('violations')
          .update({ status: 'PARSED', parse_status: 'completed' }).eq('org_id', orgId)
          .eq('id', violationId).eq('parse_status', 'processing').select('id').single();
        if (writeError || !data) throw new Error('Could not publish notice');
      }
    }
    if (outcome === 'duplicate' || outcome === 'protected') {
      const { error } = await supabase.from('violations')
        .update({ status: 'CLOSED', parse_status: 'duplicate', notice_id: null })
        .eq('id', violationId).eq('org_id', orgId).eq('parse_status', 'processing');
      if (error) throw error;
      return false;
    }
    if (outcome !== 'completed') throw new Error('Source inventory does not match stored notice');
    await log.stepComplete('complete', 'Saved notice and verified item and photo counts', {
      passed: true,
      checks: [
        { name: 'saved items verified', passed: true, detail: itemCount + ' items' },
        { name: 'saved pages verified', passed: true, detail: photoCount + ' photos' },
      ],
    }, { costs: { ...existingCosts, total_usd: totalCost } });
    return true;
  });

  return published ? { success: true, violationId } : { success: false, violationId, isDuplicate: true };
}
