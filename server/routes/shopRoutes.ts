import crypto from 'node:crypto';
import { MiniRouter } from '../http.ts';
import { getDb } from '../db.ts';
import {
  clearOwnerCookie,
  hashPassword,
  isOwnerUnlocked,
  requireAuth,
  requireOwner,
  setOwnerCookie,
  signOwnerToken,
  verifyPassword,
} from '../auth.ts';
import {
  getDashboardSnapshot,
  getOwnerSummary,
  type AppointmentRow,
  type ChairRow,
  type ServiceRow,
  type ServiceSessionRow,
} from '../domain.ts';

export const shopRouter = new MiniRouter();
shopRouter.use(requireAuth);

shopRouter.get('/dashboard', (req, res) => {
  const db = getDb();
  const snapshot = getDashboardSnapshot(db, req.auth!.barbershopId);
  if (!snapshot) {
    res.status(404).json({ error: 'Barbearia não encontrada.' });
    return;
  }
  res.json({ ...snapshot, owner_unlocked: isOwnerUnlocked(req) });
});

shopRouter.patch('/open-status', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { is_open } = req.body ?? {};
  if (typeof is_open !== 'boolean') {
    res.status(400).json({ error: 'Informe o status de abertura (true/false).' });
    return;
  }
  db.prepare('UPDATE barbershops SET is_open = ? WHERE id = ?').run(is_open ? 1 : 0, shopId);
  res.json(getDashboardSnapshot(db, shopId));
});

// --- OWNER ACCESS & REMOTE ANALYTICS ---

shopRouter.post('/owner/unlock', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { ownerPassword } = req.body ?? {};

  if (!ownerPassword || typeof ownerPassword !== 'string') {
    res.status(400).json({ error: 'Informe a senha do dono.' });
    return;
  }

  const shop = db
    .prepare('SELECT id, owner_pin_hash FROM barbershops WHERE id = ?')
    .get(shopId) as { id: string; owner_pin_hash: string } | undefined;

  if (!shop || !verifyPassword(ownerPassword, shop.owner_pin_hash)) {
    res.status(401).json({ error: 'Senha do dono incorreta.' });
    return;
  }

  const ownerToken = signOwnerToken(shopId, req.auth!.userId);
  setOwnerCookie(res, ownerToken);

  res.json({
    owner_unlocked: true,
    ownerToken,
    summary: getOwnerSummary(db, shopId),
  });
});

shopRouter.post('/owner/lock', (_req, res) => {
  clearOwnerCookie(res);
  res.json({ owner_unlocked: false });
});

shopRouter.get('/owner/summary', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const db = getDb();
  const summary = getOwnerSummary(db, req.auth!.barbershopId);
  if (!summary) {
    res.status(404).json({ error: 'Barbearia não encontrada.' });
    return;
  }
  res.json(summary);
});

shopRouter.post('/owner/change-password', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const { currentPassword, newPassword } = req.body ?? {};
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 4) {
    res.status(400).json({ error: 'A nova senha do dono deve ter pelo menos 4 caracteres.' });
    return;
  }

  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const shop = db
    .prepare('SELECT owner_pin_hash FROM barbershops WHERE id = ?')
    .get(shopId) as { owner_pin_hash: string } | undefined;

  if (!shop || !verifyPassword(currentPassword, shop.owner_pin_hash)) {
    res.status(401).json({ error: 'Senha atual do dono incorreta.' });
    return;
  }

  db.prepare('UPDATE barbershops SET owner_pin_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    shopId
  );

  res.json({ ok: true });
});

shopRouter.patch('/settings', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const current = db.prepare('SELECT * FROM barbershops WHERE id = ?').get(shopId) as
    | {
        name: string;
        phone: string;
        address: string;
        open_time: string;
        close_time: string;
        is_open: number;
      }
    | undefined;

  if (!current) {
    res.status(404).json({ error: 'Barbearia não encontrada.' });
    return;
  }

  const { name, phone, address, open_time, close_time, is_open } = req.body ?? {};
  db.prepare(
    `UPDATE barbershops
     SET name = ?, phone = ?, address = ?, open_time = ?, close_time = ?, is_open = ?
     WHERE id = ?`
  ).run(
    typeof name === 'string' && name.trim() ? name.trim() : current.name,
    typeof phone === 'string' ? phone.trim() : current.phone,
    typeof address === 'string' ? address.trim() : current.address,
    typeof open_time === 'string' && open_time.trim() ? open_time.trim() : current.open_time,
    typeof close_time === 'string' && close_time.trim() ? close_time.trim() : current.close_time,
    typeof is_open === 'boolean' ? (is_open ? 1 : 0) : current.is_open,
    shopId
  );

  res.json({
    snapshot: getDashboardSnapshot(db, shopId),
    summary: getOwnerSummary(db, shopId),
  });
});

shopRouter.post('/chairs', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { label, barberName, barberSpecialty = '', number } = req.body ?? {};

  if (!barberName || typeof barberName !== 'string' || !barberName.trim()) {
    res.status(400).json({ error: 'Informe o nome do barbeiro responsável pela cadeira.' });
    return;
  }

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(number), 0) as max_num FROM chairs WHERE barbershop_id = ?')
    .get(shopId) as { max_num: number };
  const nextNumber = Number(number) > 0 ? Number(number) : maxRow.max_num + 1;
  const finalLabel =
    typeof label === 'string' && label.trim()
      ? label.trim()
      : `Cadeira ${String(nextNumber).padStart(2, '0')}`;

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO chairs (id, barbershop_id, number, label, barber_name, barber_specialty, status, current_service_session_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'free', NULL, ?)`
  ).run(id, shopId, nextNumber, finalLabel, barberName.trim(), String(barberSpecialty).trim(), nowIso);

  res.status(201).json({ id, snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.patch('/chairs/:id', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const chair = db
    .prepare('SELECT * FROM chairs WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as ChairRow | undefined;

  if (!chair) {
    res.status(404).json({ error: 'Cadeira não encontrada.' });
    return;
  }

  const { label, barberName, barberSpecialty, number, status } = req.body ?? {};
  let nextStatus = chair.status;

  if (status !== undefined) {
    if (typeof status !== 'string' || !['free', 'paused', 'offline'].includes(status)) {
      res.status(400).json({ error: 'Status inválido. Use livre, pausa ou indisponível.' });
      return;
    }
    if (chair.status === 'busy') {
      res.status(400).json({ error: 'Finalize ou cancele o atendimento atual antes de alterar o status da cadeira.' });
      return;
    }
    nextStatus = status as ChairRow['status'];
  }

  db.prepare(
    `UPDATE chairs
     SET label = ?, barber_name = ?, barber_specialty = ?, number = ?, status = ?, updated_at = ?
     WHERE id = ? AND barbershop_id = ?`
  ).run(
    typeof label === 'string' && label.trim() ? label.trim() : chair.label,
    typeof barberName === 'string' && barberName.trim() ? barberName.trim() : chair.barber_name,
    typeof barberSpecialty === 'string' ? barberSpecialty.trim() : chair.barber_specialty,
    Number(number) > 0 ? Number(number) : chair.number,
    nextStatus,
    new Date().toISOString(),
    chair.id,
    shopId
  );

  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.delete('/chairs/:id', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const chair = db
    .prepare('SELECT * FROM chairs WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as ChairRow | undefined;

  if (!chair) {
    res.status(404).json({ error: 'Cadeira não encontrada.' });
    return;
  }
  if (chair.status === 'busy') {
    res.status(400).json({ error: 'Não é possível remover uma cadeira em atendimento ativo.' });
    return;
  }

  db.prepare('DELETE FROM chairs WHERE id = ? AND barbershop_id = ?').run(chair.id, shopId);
  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.post('/chairs/:id/start', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const chair = db
    .prepare('SELECT * FROM chairs WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as ChairRow | undefined;

  if (!chair) {
    res.status(404).json({ error: 'Cadeira não encontrada.' });
    return;
  }
  if (chair.status === 'busy') {
    res.status(409).json({ error: 'Esta cadeira já está em atendimento.' });
    return;
  }

  const {
    appointmentId,
    waitlistId,
    serviceId,
    clientName,
    serviceName: customServiceName,
    durationMinutes: customDuration,
    priceCents: customPrice,
  } = req.body ?? {};

  let resolvedClientName = typeof clientName === 'string' ? clientName.trim() : '';
  let resolvedServiceId: string | null = null;
  let resolvedServiceName = typeof customServiceName === 'string' ? customServiceName.trim() : '';
  let resolvedDuration = Number(customDuration) || 30;
  let resolvedPrice = Number(customPrice) || 0;
  let resolvedAppointmentId: string | null = null;

  if (typeof appointmentId === 'string' && appointmentId) {
    const appt = db
      .prepare('SELECT * FROM appointments WHERE id = ? AND barbershop_id = ?')
      .get(appointmentId, shopId) as AppointmentRow | undefined;

    if (!appt) {
      res.status(404).json({ error: 'Agendamento não encontrado.' });
      return;
    }
    if (!['scheduled', 'arrived'].includes(appt.status)) {
      res.status(400).json({ error: 'Este agendamento não está mais pendente.' });
      return;
    }

    resolvedClientName = appt.client_name;
    resolvedServiceId = appt.service_id;
    resolvedServiceName = appt.service_name;
    resolvedDuration = appt.duration_minutes;
    resolvedPrice = appt.price_cents;
    resolvedAppointmentId = appt.id;
  } else if (typeof serviceId === 'string' && serviceId) {
    const service = db
      .prepare('SELECT * FROM services WHERE id = ? AND barbershop_id = ?')
      .get(serviceId, shopId) as ServiceRow | undefined;
    if (!service) {
      res.status(404).json({ error: 'Serviço não encontrado.' });
      return;
    }
    resolvedServiceId = service.id;
    resolvedServiceName = resolvedServiceName || service.name;
    resolvedDuration = Number(customDuration) > 0 ? Number(customDuration) : service.duration_minutes;
    resolvedPrice = Number(customPrice) >= 0 && customPrice !== undefined ? Number(customPrice) : service.price_cents;
  }

  if (!resolvedClientName) resolvedClientName = 'Cliente Avulso';
  if (!resolvedServiceName) resolvedServiceName = 'Corte';
  if (resolvedDuration <= 0) resolvedDuration = 30;

  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO service_sessions (
       id, barbershop_id, chair_id, barber_name, appointment_id, service_id,
       service_name, client_name, expected_duration_minutes, price_cents,
       started_at, ended_at, actual_duration_seconds, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'in_progress')`
  ).run(
    sessionId,
    shopId,
    chair.id,
    chair.barber_name,
    resolvedAppointmentId,
    resolvedServiceId,
    resolvedServiceName,
    resolvedClientName,
    resolvedDuration,
    resolvedPrice,
    nowIso
  );

  db.prepare(
    `UPDATE chairs
     SET status = 'busy', current_service_session_id = ?, updated_at = ?
     WHERE id = ? AND barbershop_id = ?`
  ).run(sessionId, nowIso, chair.id, shopId);

  if (resolvedAppointmentId) {
    db.prepare(
      `UPDATE appointments SET status = 'in_progress', chair_id = ? WHERE id = ? AND barbershop_id = ?`
    ).run(chair.id, resolvedAppointmentId, shopId);
  }

  if (typeof waitlistId === 'string' && waitlistId) {
    db.prepare(`UPDATE waitlist SET status = 'seated' WHERE id = ? AND barbershop_id = ?`).run(
      waitlistId,
      shopId
    );
  }

  res.status(201).json({ sessionId, snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.post('/chairs/:id/finish', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const chair = db
    .prepare('SELECT * FROM chairs WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as ChairRow | undefined;

  if (!chair) {
    res.status(404).json({ error: 'Cadeira não encontrada.' });
    return;
  }
  if (chair.status !== 'busy' || !chair.current_service_session_id) {
    res.status(400).json({ error: 'Não há atendimento ativo nesta cadeira.' });
    return;
  }

  const session = db
    .prepare('SELECT * FROM service_sessions WHERE id = ? AND barbershop_id = ?')
    .get(chair.current_service_session_id, shopId) as ServiceSessionRow | undefined;

  const now = new Date();
  const nowIso = now.toISOString();

  if (session) {
    const actualSeconds = Math.max(
      1,
      Math.round((now.getTime() - new Date(session.started_at).getTime()) / 1000)
    );
    db.prepare(
      `UPDATE service_sessions
       SET ended_at = ?, actual_duration_seconds = ?, status = 'completed'
       WHERE id = ? AND barbershop_id = ?`
    ).run(nowIso, actualSeconds, session.id, shopId);

    if (session.appointment_id) {
      db.prepare(`UPDATE appointments SET status = 'completed' WHERE id = ? AND barbershop_id = ?`).run(
        session.appointment_id,
        shopId
      );
    }
  }

  const nextStatus = req.body?.pauseAfter ? 'paused' : 'free';
  db.prepare(
    `UPDATE chairs SET status = ?, current_service_session_id = NULL, updated_at = ? WHERE id = ? AND barbershop_id = ?`
  ).run(nextStatus, nowIso, chair.id, shopId);

  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.post('/chairs/:id/cancel-session', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const chair = db
    .prepare('SELECT * FROM chairs WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as ChairRow | undefined;

  if (!chair || chair.status !== 'busy' || !chair.current_service_session_id) {
    res.status(400).json({ error: 'Não há atendimento ativo para cancelar nesta cadeira.' });
    return;
  }

  const session = db
    .prepare('SELECT * FROM service_sessions WHERE id = ? AND barbershop_id = ?')
    .get(chair.current_service_session_id, shopId) as ServiceSessionRow | undefined;

  const nowIso = new Date().toISOString();
  if (session) {
    db.prepare(
      `UPDATE service_sessions SET ended_at = ?, status = 'cancelled' WHERE id = ? AND barbershop_id = ?`
    ).run(nowIso, session.id, shopId);

    if (session.appointment_id) {
      db.prepare(`UPDATE appointments SET status = 'arrived' WHERE id = ? AND barbershop_id = ?`).run(
        session.appointment_id,
        shopId
      );
    }
  }

  db.prepare(
    `UPDATE chairs SET status = 'free', current_service_session_id = NULL, updated_at = ? WHERE id = ? AND barbershop_id = ?`
  ).run(nowIso, chair.id, shopId);

  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.post('/services', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { name, durationMinutes, priceCents } = req.body ?? {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Informe o nome do serviço.' });
    return;
  }

  const duration = Number(durationMinutes);
  const price = Number(priceCents);
  if (!Number.isFinite(duration) || duration <= 0) {
    res.status(400).json({ error: 'Informe a duração em minutos.' });
    return;
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO services (id, barbershop_id, name, duration_minutes, price_cents, active)
     VALUES (?, ?, ?, ?, ?, 1)`
  ).run(id, shopId, name.trim(), Math.round(duration), Number.isFinite(price) && price >= 0 ? Math.round(price) : 0);

  res.status(201).json({
    id,
    snapshot: getDashboardSnapshot(db, shopId),
    summary: getOwnerSummary(db, shopId),
  });
});

shopRouter.patch('/services/:id', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const existing = db
    .prepare('SELECT * FROM services WHERE id = ? AND barbershop_id = ? AND active = 1')
    .get(req.params.id, shopId) as ServiceRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Serviço não encontrado.' });
    return;
  }

  const { name, durationMinutes, priceCents } = req.body ?? {};
  const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
  const nextDuration =
    Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0
      ? Math.round(Number(durationMinutes))
      : existing.duration_minutes;
  const nextPrice =
    priceCents !== undefined && Number.isFinite(Number(priceCents)) && Number(priceCents) >= 0
      ? Math.round(Number(priceCents))
      : existing.price_cents;

  db.prepare(
    `UPDATE services SET name = ?, duration_minutes = ?, price_cents = ? WHERE id = ? AND barbershop_id = ?`
  ).run(nextName, nextDuration, nextPrice, existing.id, shopId);

  res.json({
    snapshot: getDashboardSnapshot(db, shopId),
    summary: getOwnerSummary(db, shopId),
  });
});

shopRouter.delete('/services/:id', (req, res) => {
  requireOwner(req, res);
  if (res.ended()) return;

  const db = getDb();
  const shopId = req.auth!.barbershopId;
  db.prepare('UPDATE services SET active = 0 WHERE id = ? AND barbershop_id = ?').run(req.params.id, shopId);
  res.json({
    snapshot: getDashboardSnapshot(db, shopId),
    summary: getOwnerSummary(db, shopId),
  });
});

shopRouter.post('/appointments', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const {
    clientName,
    clientPhone = '',
    chairId = null,
    serviceId,
    scheduledAt,
    notes = '',
  } = req.body ?? {};

  if (!clientName || typeof clientName !== 'string' || !clientName.trim()) {
    res.status(400).json({ error: 'Informe o nome do cliente.' });
    return;
  }
  if (typeof scheduledAt !== 'string' || !scheduledAt || Number.isNaN(new Date(scheduledAt).getTime())) {
    res.status(400).json({ error: 'Informe data e hora válidas para o agendamento.' });
    return;
  }

  let resolvedChairId: string | null = null;
  if (typeof chairId === 'string' && chairId) {
    const chair = db.prepare('SELECT id FROM chairs WHERE id = ? AND barbershop_id = ?').get(chairId, shopId);
    if (!chair) {
      res.status(404).json({ error: 'Cadeira selecionada não pertence a esta barbearia.' });
      return;
    }
    resolvedChairId = chairId;
  }

  let resolvedServiceId: string | null = null;
  let resolvedServiceName = 'Corte Masculino';
  let resolvedDuration = 30;
  let resolvedPrice = 0;

  if (typeof serviceId === 'string' && serviceId) {
    const service = db
      .prepare('SELECT * FROM services WHERE id = ? AND barbershop_id = ?')
      .get(serviceId, shopId) as ServiceRow | undefined;
    if (!service) {
      res.status(404).json({ error: 'Serviço selecionado não encontrado.' });
      return;
    }
    resolvedServiceId = service.id;
    resolvedServiceName = service.name;
    resolvedDuration = service.duration_minutes;
    resolvedPrice = service.price_cents;
  }

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO appointments (
       id, barbershop_id, chair_id, service_id, service_name, duration_minutes,
       price_cents, client_name, client_phone, scheduled_at, status, notes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`
  ).run(
    id,
    shopId,
    resolvedChairId,
    resolvedServiceId,
    resolvedServiceName,
    resolvedDuration,
    resolvedPrice,
    clientName.trim(),
    String(clientPhone).trim(),
    new Date(scheduledAt).toISOString(),
    String(notes).trim(),
    nowIso
  );

  res.status(201).json({ id, snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.patch('/appointments/:id', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const appt = db
    .prepare('SELECT * FROM appointments WHERE id = ? AND barbershop_id = ?')
    .get(req.params.id, shopId) as AppointmentRow | undefined;

  if (!appt) {
    res.status(404).json({ error: 'Agendamento não encontrado.' });
    return;
  }

  const { status, chairId, scheduledAt, notes } = req.body ?? {};
  const allowedStatuses = ['scheduled', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show'];
  const nextStatus = typeof status === 'string' && allowedStatuses.includes(status) ? status : appt.status;

  let nextChairId = appt.chair_id;
  if (chairId !== undefined) {
    if (chairId === null || chairId === '') {
      nextChairId = null;
    } else if (typeof chairId === 'string') {
      const chair = db.prepare('SELECT id FROM chairs WHERE id = ? AND barbershop_id = ?').get(chairId, shopId);
      if (!chair) {
        res.status(404).json({ error: 'Cadeira não encontrada.' });
        return;
      }
      nextChairId = chairId;
    }
  }

  const nextScheduledAt =
    typeof scheduledAt === 'string' && scheduledAt && !Number.isNaN(new Date(scheduledAt).getTime())
      ? new Date(scheduledAt).toISOString()
      : appt.scheduled_at;

  db.prepare(
    `UPDATE appointments SET status = ?, chair_id = ?, scheduled_at = ?, notes = ? WHERE id = ? AND barbershop_id = ?`
  ).run(
    nextStatus,
    nextChairId,
    nextScheduledAt,
    typeof notes === 'string' ? notes.trim() : appt.notes,
    appt.id,
    shopId
  );

  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.delete('/appointments/:id', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  db.prepare('DELETE FROM appointments WHERE id = ? AND barbershop_id = ?').run(req.params.id, shopId);
  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.post('/waitlist', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { clientName, clientPhone = '', preferredChairId = null, serviceId } = req.body ?? {};

  if (!clientName || typeof clientName !== 'string' || !clientName.trim()) {
    res.status(400).json({ error: 'Informe o nome do cliente para a fila de espera.' });
    return;
  }

  let serviceName = 'Corte';
  let durationMinutes = 30;
  let resolvedServiceId: string | null = null;

  if (typeof serviceId === 'string' && serviceId) {
    const service = db
      .prepare('SELECT * FROM services WHERE id = ? AND barbershop_id = ?')
      .get(serviceId, shopId) as ServiceRow | undefined;
    if (service) {
      resolvedServiceId = service.id;
      serviceName = service.name;
      durationMinutes = service.duration_minutes;
    }
  }

  let resolvedChairId: string | null = null;
  if (typeof preferredChairId === 'string' && preferredChairId) {
    const chair = db
      .prepare('SELECT id FROM chairs WHERE id = ? AND barbershop_id = ?')
      .get(preferredChairId, shopId);
    if (chair) resolvedChairId = preferredChairId;
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO waitlist (id, barbershop_id, client_name, client_phone, preferred_chair_id, service_id, service_name, duration_minutes, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`
  ).run(
    id,
    shopId,
    clientName.trim(),
    String(clientPhone).trim(),
    resolvedChairId,
    resolvedServiceId,
    serviceName,
    durationMinutes,
    new Date().toISOString()
  );

  res.status(201).json({ id, snapshot: getDashboardSnapshot(db, shopId) });
});

shopRouter.patch('/waitlist/:id', (req, res) => {
  const db = getDb();
  const shopId = req.auth!.barbershopId;
  const { status } = req.body ?? {};
  if (typeof status !== 'string' || !['waiting', 'seated', 'cancelled'].includes(status)) {
    res.status(400).json({ error: 'Status inválido.' });
    return;
  }
  db.prepare('UPDATE waitlist SET status = ? WHERE id = ? AND barbershop_id = ?').run(
    status,
    req.params.id,
    shopId
  );
  res.json({ snapshot: getDashboardSnapshot(db, shopId) });
});
