import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: targetViolationId } = await params;
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { source_violation_id } = body;

    if (!source_violation_id) {
      return NextResponse.json({ error: 'source_violation_id is required' }, { status: 400 });
    }

    if (source_violation_id === targetViolationId) return NextResponse.json({error: "Choose two different notices."}, {status: 400});

    // Fetch both violations
    const { data: target } = await supabase
      .from('violations')
      .select('id, org_id, notice_id')
      .eq('id', targetViolationId)
      .single();

    const { data: source } = await supabase
      .from('violations')
      .select('id, org_id, notice_id')
      .eq('id', source_violation_id)
      .single();

    if (!target || !source) {
      return NextResponse.json({ error: 'Violation not found' }, { status: 404 });
    }

    // Legacy callers must never combine evidence from two PDFs by code alone:
    // two repairs can share a code, and the page reference belongs to its source.
    return NextResponse.json({
      error: 'Automatic merging by citation is unavailable. Review both original notices. No changes were made.',
    }, { status: 409 });
  } catch (error) {
    console.error('Merge error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
