import { after, NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { inngest } from '@/inngest/client';
import { NOIParseResultSchema } from '@/lib/ai/schemas';
import { runWebParse } from '@/lib/noi-pipeline';

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { violationId, action } = await request.json();

    if (!violationId || !['overwrite', 'cancel'].includes(action)) {
      return NextResponse.json(
        { error: 'violationId and action (overwrite|cancel) required' },
        { status: 400 },
      );
    }

    // Verify the violation exists and belongs to the user's org
    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single();

    const { data: violation } = await supabase
      .from('violations')
      .select('id, org_id, parse_status, parse_metadata, raw_ai_output, pdf_storage_path, source')
      .eq('id', violationId)
      .single();

    if (!violation || violation.org_id !== profile?.org_id) {
      return NextResponse.json({ error: 'Violation not found' }, { status: 404 });
    }

    if (violation.parse_status !== 'duplicate_pending') {
      return NextResponse.json(
        { error: 'Violation is not awaiting duplicate resolution' },
        { status: 409 },
      );
    }

    if (!profile || !['OWNER', 'PROJECT_MANAGER', 'ADMIN'].includes(profile.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
    }
    if (action === 'overwrite' && (violation.parse_metadata?.replacement_locked || process.env.NOI_ATOMIC_PUBLISH !== 'true')) {
      return NextResponse.json({ error: 'The existing notice is protected. Cancel this upload and review the original.' }, { status: 409 });
    }

    if (violation.source === 'parser' && violation.parse_metadata?.web_duplicate) {
      if (action === 'cancel') {
        const { data: cancelled, error } = await supabase.from('violations')
          .update({ status: 'CLOSED', parse_status: 'duplicate' })
          .eq('org_id', profile.org_id)
          .eq('id', violation.id)
          .eq('parse_status', 'duplicate_pending')
          .select('id')
          .maybeSingle();
        if (error) throw error;
        if (!cancelled) return NextResponse.json({ error: 'Already resolved' }, { status: 409 });
      } else {
        const parsed = NOIParseResultSchema.safeParse(violation.raw_ai_output);
        const originalId = violation.parse_metadata.duplicate_violation_id;
        if (!parsed.success || !parsed.data.work_orders.length || !originalId || originalId === violation.id ||
            !parsed.data.notice_level_data.notice_id ||
            parsed.data.notice_level_data.notice_id !== violation.parse_metadata.existing_notice_id) {
          return NextResponse.json({ error: 'Invalid duplicate data' }, { status: 409 });
        }
        const job = { orgId: profile.org_id, violationId: violation.id, pdfStoragePath: violation.pdf_storage_path };
        after(async () => {
          await runWebParse(job, { parsed: parsed.data, originalId });
        });
      }
      return NextResponse.json({ success: true, action });
    }

    // Email and in-flight legacy imports are still waiting in Inngest.
    await inngest.send({
      name: 'noi/duplicate.resolved',
      data: {
        violationId,
        action,
      },
    });

    return NextResponse.json({ success: true, action });
  } catch (error) {
    console.error('Duplicate resolution error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    );
  }
}
