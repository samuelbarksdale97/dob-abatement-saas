import { NextRequest, NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { createWorkOrderWithToken, WorkOrderError } from '@/lib/work-orders';

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate user
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 2. Get user profile and validate role
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    // Only PM, OWNER, or ADMIN can create work orders
    if (!['PROJECT_MANAGER', 'OWNER', 'ADMIN'].includes(profile.role)) {
      return NextResponse.json(
        { error: 'Insufficient permissions. Only Project Managers, Owners, and Admins can assign work orders.' },
        { status: 403 }
      );
    }

    // 3. Parse and validate request body
    const body = await request.json();
    const {
      violation_id,
      contractor_name,
      contractor_email,
      contractor_phone,
      due_date,
      notes,
    } = body;

    if (!violation_id || !contractor_name || !contractor_email) {
      return NextResponse.json(
        { error: 'Missing required fields: violation_id, contractor_name, contractor_email' },
        { status: 400 }
      );
    }

    // 4. Shared creation logic (also used by the Slack surface)
    const result = await createWorkOrderWithToken(createAdminClient(), {
      orgId: profile.org_id,
      violationId: violation_id,
      contractorName: contractor_name,
      contractorEmail: contractor_email,
      contractorPhone: contractor_phone || null,
      dueDate: due_date || null,
      notes: notes || null,
      createdBy: user.id,
    });

    return NextResponse.json(
      {
        work_order: result.workOrder,
        token: result.token,
        magic_link: result.magicLink,
      },
      { status: 201 }
    );

  } catch (error) {
    if (error instanceof WorkOrderError) {
      return NextResponse.json({ error: error.message }, { status: error.httpStatus });
    }
    console.error('Work order creation error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
