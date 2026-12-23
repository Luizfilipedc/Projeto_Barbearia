import type { DatabaseSync } from 'node:sqlite';

export interface BarbershopRow {
  id: string;
  name: string;
  slug: string;
  phone: string;
  address: string;
  open_time: string;
  close_time: string;
  is_open: number;
  created_at: string;
}

export interface ChairRow {
  id: string;
  barbershop_id: string;
  number: number;
  label: string;
  barber_name: string;
  barber_specialty: string;
  status: 'free' | 'busy' | 'paused' | 'offline';
  current_service_session_id: string | null;
  updated_at: string;
}

export interface ServiceRow {
  id: string;
  barbershop_id: string;
  name: string;
  duration_minutes: number;
  price_cents: number;
  active: number;
}

export interface AppointmentRow {
  id: string;
  barbershop_id: string;
  chair_id: string | null;
  service_id: string | null;
  service_name: string;
  duration_minutes: number;
  price_cents: number;
  client_name: string;
  client_phone: string;
  scheduled_at: string;
  status: 'scheduled' | 'arrived' | 'in_progress' | 'completed' | 'cancelled' | 'no_show';
  notes: string;
  created_at: string;
}

export interface ServiceSessionRow {
  id: string;
  barbershop_id: string;
  chair_id: string;
  barber_name: string;
  appointment_id: string | null;
  service_id: string | null;
  service_name: string;
  client_name: string;
  expected_duration_minutes: number;
  price_cents: number;
  started_at: string;
  ended_at: string | null;
  actual_duration_seconds: number | null;
  status: 'in_progress' | 'completed' | 'cancelled';
}

export interface WaitlistRow {
  id: string;
  barbershop_id: string;
  client_name: string;
  client_phone: string;
  preferred_chair_id: string | null;
  service_id: string | null;
  service_name: string;
  duration_minutes: number;
  status: 'waiting' | 'seated' | 'cancelled';
  created_at: string;
}

export function getStartOfLocalDayIso(now: Date): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

export function getDashboardSnapshot(db: DatabaseSync, barbershopId: string, now = new Date()) {
  const barbershop = db
    .prepare(
      'SELECT id, name, slug, phone, address, open_time, close_time, is_open, created_at FROM barbershops WHERE id = ?'
    )
    .get(barbershopId) as BarbershopRow | undefined;

  if (!barbershop) return null;

  const chairs = db
    .prepare('SELECT * FROM chairs WHERE barbershop_id = ? ORDER BY number ASC, label ASC')
    .all(barbershopId) as unknown as ChairRow[];

  const services = db
    .prepare('SELECT * FROM services WHERE barbershop_id = ? AND active = 1 ORDER BY name ASC')
    .all(barbershopId) as unknown as ServiceRow[];

  const activeSessions = db
    .prepare("SELECT * FROM service_sessions WHERE barbershop_id = ? AND status = 'in_progress'")
    .all(barbershopId) as unknown as ServiceSessionRow[];

  const startOfDayIso = getStartOfLocalDayIso(now);
  const completedToday = db
    .prepare(
      `SELECT * FROM service_sessions
       WHERE barbershop_id = ? AND status = 'completed' AND ended_at >= ?
       ORDER BY ended_at DESC`
    )
    .all(barbershopId, startOfDayIso) as unknown as ServiceSessionRow[];

  const upcomingAppointments = db
    .prepare(
      `SELECT * FROM appointments
       WHERE barbershop_id = ? AND status IN ('scheduled', 'arrived')
       ORDER BY scheduled_at ASC`
    )
    .all(barbershopId) as unknown as AppointmentRow[];

  const recentAppointmentsToday = db
    .prepare(
      `SELECT * FROM appointments
       WHERE barbershop_id = ? AND scheduled_at >= ?
       ORDER BY scheduled_at ASC`
    )
    .all(barbershopId, startOfDayIso) as unknown as AppointmentRow[];

  const waitlist = db
    .prepare(
      `SELECT * FROM waitlist
       WHERE barbershop_id = ? AND status = 'waiting'
       ORDER BY created_at ASC`
    )
    .all(barbershopId) as unknown as WaitlistRow[];

  const sessionByChairId = new Map<string, ServiceSessionRow>();
  for (const s of activeSessions) {
    sessionByChairId.set(s.chair_id, s);
  }

  const completedCountByChair = new Map<string, number>();
  let totalActualSeconds = 0;
  for (const s of completedToday) {
    completedCountByChair.set(s.chair_id, (completedCountByChair.get(s.chair_id) ?? 0) + 1);
    totalActualSeconds += s.actual_duration_seconds ?? s.expected_duration_minutes * 60;
  }

  const nowMs = now.getTime();
  const next2hMs = nowMs + 120 * 60_000;

  const enrichedChairs = chairs.map((chair) => {
    const activeSession = sessionByChairId.get(chair.id) ?? null;
    let sessionMetrics: null | {
      id: string;
      client_name: string;
      service_name: string;
      expected_duration_minutes: number;
      price_cents: number;
      started_at: string;
      elapsed_seconds: number;
      remaining_seconds: number;
      estimated_end_at: string;
      is_overtime: boolean;
      appointment_id: string | null;
    } = null;

    if (activeSession && chair.status === 'busy') {
      const startedMs = new Date(activeSession.started_at).getTime();
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
      const expectedSeconds = activeSession.expected_duration_minutes * 60;
      const remainingSeconds = expectedSeconds - elapsedSeconds;
      sessionMetrics = {
        id: activeSession.id,
        client_name: activeSession.client_name,
        service_name: activeSession.service_name,
        expected_duration_minutes: activeSession.expected_duration_minutes,
        price_cents: activeSession.price_cents,
        started_at: activeSession.started_at,
        elapsed_seconds: elapsedSeconds,
        remaining_seconds: remainingSeconds,
        estimated_end_at: new Date(startedMs + expectedSeconds * 1000).toISOString(),
        is_overtime: remainingSeconds < 0,
        appointment_id: activeSession.appointment_id,
      };
    }

    // Find next upcoming appointment assigned to this chair (from 30 min ago onwards in case client is slightly late)
    const chairUpcoming = upcomingAppointments.filter(
      (a) => a.chair_id === chair.id && new Date(a.scheduled_at).getTime() >= nowMs - 30 * 60_000
    );
    const nextAppt = chairUpcoming[0] ?? null;

    let nextAppointmentInfo: null | {
      id: string;
      client_name: string;
      service_name: string;
      scheduled_at: string;
      minutes_until: number;
      status: string;
      has_overlap_risk: boolean;
    } = null;

    if (nextAppt) {
      const apptMs = new Date(nextAppt.scheduled_at).getTime();
      const minutesUntil = Math.round((apptMs - nowMs) / 60_000);
      const estimatedEndMs = sessionMetrics
        ? new Date(sessionMetrics.estimated_end_at).getTime()
        : nowMs;
      const hasOverlapRisk = Boolean(sessionMetrics && estimatedEndMs > apptMs);

      nextAppointmentInfo = {
        id: nextAppt.id,
        client_name: nextAppt.client_name,
        service_name: nextAppt.service_name,
        scheduled_at: nextAppt.scheduled_at,
        minutes_until: minutesUntil,
        status: nextAppt.status,
        has_overlap_risk: hasOverlapRisk,
      };
    }

    return {
      ...chair,
      active_session: sessionMetrics,
      next_appointment: nextAppointmentInfo,
      completed_today: completedCountByChair.get(chair.id) ?? 0,
    };
  });

  const freeChairs = enrichedChairs.filter((c) => c.status === 'free');
  const busyChairs = enrichedChairs.filter((c) => c.status === 'busy');
  const pausedChairs = enrichedChairs.filter((c) => c.status === 'paused');
  const offlineChairs = enrichedChairs.filter((c) => c.status === 'offline');

  let availabilityCode: 'free' | 'moderate' | 'full' | 'paused' | 'closed' = 'free';
  let availabilityLabel = 'Local Livre — Atendimento Imediato';
  let estimatedWaitMinutes = 0;

  if (!barbershop.is_open) {
    availabilityCode = 'closed';
    availabilityLabel = 'Estabelecimento Fechado';
  } else if (freeChairs.length > 0) {
    if (busyChairs.length === 0 || freeChairs.length >= busyChairs.length) {
      availabilityCode = 'free';
      availabilityLabel =
        freeChairs.length === 1
          ? 'Local Livre — 1 cadeira disponível agora'
          : `Local Livre — ${freeChairs.length} cadeiras disponíveis agora`;
    } else {
      availabilityCode = 'moderate';
      availabilityLabel = `Movimento Moderado — ${freeChairs.length} cadeira(s) livre(s)`;
    }
    estimatedWaitMinutes = 0;
  } else if (busyChairs.length > 0) {
    availabilityCode = 'full';
    availabilityLabel = 'Local Lotado — Todas as cadeiras em atendimento';
    const remainingMinutesList = busyChairs.map((c) => {
      const remSec = c.active_session?.remaining_seconds ?? 600;
      return remSec > 0 ? Math.ceil(remSec / 60) : 5;
    });
    estimatedWaitMinutes = Math.min(...remainingMinutesList);
  } else {
    availabilityCode = 'paused';
    availabilityLabel = 'Sem cadeiras disponíveis no momento';
    estimatedWaitMinutes = 15;
  }

  const upcomingNext2h = upcomingAppointments.filter((a) => {
    const ms = new Date(a.scheduled_at).getTime();
    return ms >= nowMs - 30 * 60_000 && ms <= next2hMs;
  });

  const activeWorkChairsCount = freeChairs.length + busyChairs.length;
  const occupancyPercent =
    activeWorkChairsCount > 0 ? Math.round((busyChairs.length / activeWorkChairsCount) * 100) : 0;

  return {
    server_time: now.toISOString(),
    barbershop: {
      ...barbershop,
      is_open: Boolean(barbershop.is_open),
    },
    availability: {
      code: availabilityCode,
      label: availabilityLabel,
      is_free_now: Boolean(barbershop.is_open) && freeChairs.length > 0,
      free_chairs: freeChairs.length,
      busy_chairs: busyChairs.length,
      paused_chairs: pausedChairs.length,
      offline_chairs: offlineChairs.length,
      total_chairs: enrichedChairs.length,
      occupancy_percent: occupancyPercent,
      estimated_wait_minutes: estimatedWaitMinutes,
    },
    kpis: {
      completed_today: completedToday.length,
      avg_service_minutes:
        completedToday.length > 0
          ? Math.round(totalActualSeconds / completedToday.length / 60)
          : 0,
      upcoming_next_2h: upcomingNext2h.length,
      waitlist_count: waitlist.length,
    },
    chairs: enrichedChairs,
    services,
    upcoming_appointments: upcomingAppointments,
    recent_appointments_today: recentAppointmentsToday,
    waitlist,
  };
}

export function getOwnerSummary(db: DatabaseSync, barbershopId: string, now = new Date()) {
  const snapshot = getDashboardSnapshot(db, barbershopId, now);
  if (!snapshot) return null;

  const startOfDayIso = getStartOfLocalDayIso(now);
  const completedToday = db
    .prepare(
      `SELECT * FROM service_sessions
       WHERE barbershop_id = ? AND status = 'completed' AND ended_at >= ?
       ORDER BY ended_at DESC`
    )
    .all(barbershopId, startOfDayIso) as unknown as ServiceSessionRow[];

  const activeSessions = db
    .prepare("SELECT * FROM service_sessions WHERE barbershop_id = ? AND status = 'in_progress'")
    .all(barbershopId) as unknown as ServiceSessionRow[];

  const revenueTodayCents = completedToday.reduce((sum, s) => sum + (s.price_cents || 0), 0);
  const inProgressRevenueCents = activeSessions.reduce((sum, s) => sum + (s.price_cents || 0), 0);

  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const endOfDayIso = endOfDay.toISOString();

  const remainingApptsToday = snapshot.upcoming_appointments.filter(
    (a) => a.scheduled_at <= endOfDayIso
  );
  const projectedApptsCents = remainingApptsToday.reduce((sum, a) => sum + (a.price_cents || 0), 0);

  const totalActualSeconds = completedToday.reduce(
    (sum, s) => sum + (s.actual_duration_seconds ?? s.expected_duration_minutes * 60),
    0
  );

  // Per-chair / barber breakdown
  const barberMap = new Map<
    string,
    {
      chair_id: string;
      chair_label: string;
      barber_name: string;
      status: string;
      completed_today: number;
      revenue_today_cents: number;
      total_seconds: number;
    }
  >();

  for (const c of snapshot.chairs) {
    barberMap.set(c.id, {
      chair_id: c.id,
      chair_label: c.label,
      barber_name: c.barber_name,
      status: c.status,
      completed_today: 0,
      revenue_today_cents: 0,
      total_seconds: 0,
    });
  }

  const serviceBreakdown = new Map<string, { name: string; count: number; revenue_cents: number }>();

  for (const s of completedToday) {
    const b = barberMap.get(s.chair_id);
    if (b) {
      b.completed_today += 1;
      b.revenue_today_cents += s.price_cents || 0;
      b.total_seconds += s.actual_duration_seconds ?? s.expected_duration_minutes * 60;
    }
    const existingSvc = serviceBreakdown.get(s.service_name) ?? {
      name: s.service_name,
      count: 0,
      revenue_cents: 0,
    };
    existingSvc.count += 1;
    existingSvc.revenue_cents += s.price_cents || 0;
    serviceBreakdown.set(s.service_name, existingSvc);
  }

  return {
    server_time: now.toISOString(),
    barbershop: snapshot.barbershop,
    availability: snapshot.availability,
    financials: {
      revenue_today_cents: revenueTodayCents,
      in_progress_revenue_cents: inProgressRevenueCents,
      projected_appointments_cents: projectedApptsCents,
      projected_total_cents: revenueTodayCents + inProgressRevenueCents + projectedApptsCents,
      completed_today: completedToday.length,
      in_progress_count: activeSessions.length,
      remaining_appointments_today: remainingApptsToday.length,
      avg_ticket_cents:
        completedToday.length > 0 ? Math.round(revenueTodayCents / completedToday.length) : 0,
      avg_service_minutes:
        completedToday.length > 0 ? Math.round(totalActualSeconds / completedToday.length / 60) : 0,
    },
    barber_performance: Array.from(barberMap.values()).map((b) => ({
      chair_id: b.chair_id,
      chair_label: b.chair_label,
      barber_name: b.barber_name,
      status: b.status,
      completed_today: b.completed_today,
      revenue_today_cents: b.revenue_today_cents,
      avg_minutes: b.completed_today > 0 ? Math.round(b.total_seconds / b.completed_today / 60) : 0,
    })),
    top_services_today: Array.from(serviceBreakdown.values()).sort((a, b) => b.count - a.count),
    completed_sessions_today: completedToday,
    services: snapshot.services,
  };
}

export function getPublicShopStatus(db: DatabaseSync, slug: string, now = new Date()) {
  const shop = db
    .prepare('SELECT id FROM barbershops WHERE slug = ?')
    .get(slug) as { id: string } | undefined;
  if (!shop) return null;

  const snapshot = getDashboardSnapshot(db, shop.id, now);
  if (!snapshot) return null;

  // Strip client PII for public/TV kiosk display
  return {
    server_time: snapshot.server_time,
    barbershop: {
      name: snapshot.barbershop.name,
      slug: snapshot.barbershop.slug,
      phone: snapshot.barbershop.phone,
      address: snapshot.barbershop.address,
      open_time: snapshot.barbershop.open_time,
      close_time: snapshot.barbershop.close_time,
      is_open: snapshot.barbershop.is_open,
    },
    availability: snapshot.availability,
    waitlist_count: snapshot.kpis.waitlist_count,
    chairs: snapshot.chairs.map((c) => ({
      id: c.id,
      number: c.number,
      label: c.label,
      barber_name: c.barber_name,
      barber_specialty: c.barber_specialty,
      status: c.status,
      active_service: c.active_session
        ? {
            service_name: c.active_session.service_name,
            elapsed_seconds: c.active_session.elapsed_seconds,
            remaining_seconds: c.active_session.remaining_seconds,
            is_overtime: c.active_session.is_overtime,
          }
        : null,
      next_appointment_time: c.next_appointment
        ? {
            scheduled_at: c.next_appointment.scheduled_at,
            minutes_until: c.next_appointment.minutes_until,
          }
        : null,
    })),
  };
}
