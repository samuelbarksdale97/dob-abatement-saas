import { NextRequest, NextResponse } from 'next/server';
import { verifySlackSignature } from '@/lib/slack/verify';
import { getSlackClient } from '@/lib/slack/client';
import { createAdminClient } from '@/lib/supabase/server';
import { buildAppHomeView, type AppHomeData } from '@/lib/slack/blocks';

/**
 * Events API endpoint. Handles the URL-verification handshake and
 * app_home_opened (publishes the abatement snapshot). The Home queries are
 * two indexed selects — comfortably inside Slack's 3s ack window.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const valid = verifySlackSignature(
    process.env.SLACK_SIGNING_SECRET ?? '',
    rawBody,
    request.headers.get('x-slack-request-timestamp'),
    request.headers.get('x-slack-signature'),
  );
  if (!valid) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  const body = JSON.parse(rawBody);

  if (body.type === 'url_verification') {
    return NextResponse.json({ challenge: body.challenge });
  }

  if (body.type === 'event_callback' && body.event?.type === 'app_home_opened') {
    try {
      await publishAppHome(body.event.user);
    } catch (error) {
      console.error('App Home publish failed:', error);
    }
    return new NextResponse('', { status: 200 });
  }

  // Ack all other events fast; any real work must go through Inngest.
  return new NextResponse('', { status: 200 });
}

const ACTIVE_STATUSES = [
  'PARSING', 'PARSED', 'ASSIGNED', 'IN_PROGRESS',
  'AWAITING_PHOTOS', 'PHOTOS_UPLOADED', 'READY_FOR_SUBMISSION', 'SUBMITTED',
];

async function publishAppHome(slackUserId: string) {
  const orgId = process.env.SLACK_ORG_ID;
  if (!orgId) return;

  const supabase = createAdminClient();
  // All violations (not just active) so per-building progress is countable;
  // duplicate-flagged records are noise, not workload.
  const [{ data: allViolations }, { data: workOrders }] = await Promise.all([
    supabase
      .from('violations')
      .select('status, parse_status, notice_id, infraction_address, abatement_deadline, total_fines, property_id, properties(address), units(unit_number)')
      .eq('org_id', orgId)
      .not('parse_status', 'in', '(duplicate,duplicate_pending)'),
    supabase
      .from('work_orders')
      .select('contractor_name, status, due_date, violations(infraction_address)')
      .eq('org_id', orgId)
      .in('status', ['ASSIGNED', 'IN_PROGRESS'])
      .limit(10),
  ]);

  const COMPLETED_STATUSES = ['SUBMITTED', 'APPROVED', 'CLOSED'];
  const violations = (allViolations ?? []).filter((v) => ACTIVE_STATUSES.includes(v.status));

  const statusCounts: Record<string, number> = {};
  for (const v of violations) {
    statusCounts[v.status] = (statusCounts[v.status] ?? 0) + 1;
  }

  // Group by building — a property can carry several NOIs (and a unit can
  // carry several too); show progress per building, not just inventory.
  type ViolationRow = NonNullable<typeof allViolations>[number];
  const one = <T,>(rel: T | T[] | null): T | null => (Array.isArray(rel) ? rel[0] ?? null : rel);
  const today = new Date().toISOString().slice(0, 10);
  const byBuilding = new Map<string, ViolationRow[]>();
  for (const v of allViolations ?? []) {
    const key = v.property_id ?? `addr:${v.infraction_address ?? 'unknown'}`;
    byBuilding.set(key, [...(byBuilding.get(key) ?? []), v]);
  }
  const buildings = [...byBuilding.values()]
    .map((vs) => {
      const open = vs.filter((v) => !COMPLETED_STATUSES.includes(v.status));
      const unitCounts = new Map<string, number>();
      for (const v of vs) {
        const unit = one(v.units)?.unit_number;
        if (unit) unitCounts.set(unit, (unitCounts.get(unit) ?? 0) + 1);
      }
      const openDeadlines = open
        .map((v) => v.abatement_deadline)
        .filter(Boolean)
        .sort() as string[];
      const nextDeadline = openDeadlines[0] ?? null;
      return {
        address: one(vs[0].properties)?.address ?? vs[0].infraction_address ?? 'Unknown address',
        totalCount: vs.length,
        completedCount: vs.length - open.length,
        totalFines: vs.reduce((sum, v) => sum + (v.total_fines ?? 0), 0),
        nextDeadline,
        overdue: nextDeadline != null && nextDeadline.slice(0, 10) < today,
        unitSummaries: [...unitCounts.entries()].map(
          ([unit, count]) => (count > 1 ? `Unit ${unit} × ${count}` : `Unit ${unit}`),
        ),
      };
    })
    // Overdue buildings first, then most open work, then nearest deadline
    .sort((a, b) =>
      Number(b.overdue) - Number(a.overdue) ||
      (b.totalCount - b.completedCount) - (a.totalCount - a.completedCount) ||
      (a.nextDeadline ?? 'zz').localeCompare(b.nextDeadline ?? 'zz'));

  const upcomingDeadlines = (violations ?? [])
    .filter((v) => v.abatement_deadline)
    .sort((a, b) => String(a.abatement_deadline).localeCompare(String(b.abatement_deadline)))
    .slice(0, 5)
    .map((v) => ({
      noticeId: v.notice_id,
      address: v.infraction_address,
      deadline: String(v.abatement_deadline),
      status: v.status,
    }));

  const activeWorkOrders = (workOrders ?? []).map((wo) => {
    const violation = Array.isArray(wo.violations) ? wo.violations[0] : wo.violations;
    return {
      contractorName: wo.contractor_name,
      address: violation?.infraction_address ?? null,
      status: wo.status,
      dueDate: wo.due_date,
    };
  });

  const data: AppHomeData = {
    statusCounts,
    buildings,
    upcomingDeadlines,
    activeWorkOrders,
    dashboardUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://yoke.nexark.ai'}/dashboard`,
  };

  await getSlackClient().views.publish({
    user_id: slackUserId,
    view: buildAppHomeView(data),
  });
}
