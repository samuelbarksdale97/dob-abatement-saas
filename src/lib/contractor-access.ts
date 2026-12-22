// Assignment and renewal grant the same 30-day window, independent of the repair deadline.
export function contractorExpiry(now = Date.now()) {
  return new Date(now + 30 * 86400000).toISOString();
}

export const accessScope = 'work_orders!inner(id,org_id,status,violations!inner(id,org_id,status,submissions(id)))';

export interface OrderScope {
  id: string;
  org_id: string;
  status: string;
  violations: { id: string; org_id: string; status: string; submissions: { id: string }[] };
}

const openNotices = new Set([
  'PARSED', 'ASSIGNED', 'IN_PROGRESS', 'AWAITING_PHOTOS', 'PHOTOS_UPLOADED', 'READY_FOR_SUBMISSION',
]);

// Work completion and filing are separate milestones. A filing counts even if
// someone later changes the notice status back to a pre-filing state.
export function permitsContractorAccess(link: {
  work_order_id: string;
  org_id: string;
  work_orders: OrderScope;
}) {
  const order = link.work_orders;
  const notice = order?.violations;
  return order?.id === link.work_order_id && order?.org_id === link.org_id &&
    ['ASSIGNED', 'IN_PROGRESS', 'COMPLETED'].includes(order.status) &&
    notice?.org_id === link.org_id && openNotices.has(notice.status) &&
    Array.isArray(notice.submissions) && notice.submissions.length === 0;
}
