import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.ts';

function isoOffsetMinutes(offsetMinutes: number): string {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

export function seedIfEmpty(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) as total FROM barbershops').get() as { total: number };
  if (countRow.total > 0) return;

  const nowIso = new Date().toISOString();

  // Barbearia 1: Navalha de Ouro (3 cadeiras, 1 em atendimento, 1 livre com agendamento próximo, 1 em pausa)
  const shop1Id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO barbershops (id, name, slug, phone, address, open_time, close_time, is_open, owner_pin_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    shop1Id,
    'Barbearia Navalha de Ouro',
    'navalha-de-ouro',
    '(11) 99876-5432',
    'Rua Augusta, 1420 — Consolação, SP',
    '09:00',
    '20:00',
    1,
    hashPassword('9999'),
    nowIso
  );

  db.prepare(
    `INSERT INTO users (id, barbershop_id, name, email, password_hash, role, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    shop1Id,
    'Carlos Henrique',
    'admin@navalhadeouro.com',
    hashPassword('123456'),
    'owner',
    nowIso
  );

  const s1Corte = crypto.randomUUID();
  const s1Barba = crypto.randomUUID();
  const s1Combo = crypto.randomUUID();
  const s1Acabamento = crypto.randomUUID();

  const insertService = db.prepare(
    `INSERT INTO services (id, barbershop_id, name, duration_minutes, price_cents, active)
     VALUES (?, ?, ?, ?, ?, 1)`
  );
  insertService.run(s1Corte, shop1Id, 'Corte Degradê / Social', 35, 5500);
  insertService.run(s1Barba, shop1Id, 'Barba na Navalha + Toalha Quente', 25, 4000);
  insertService.run(s1Combo, shop1Id, 'Combo Corte + Barba', 55, 8500);
  insertService.run(s1Acabamento, shop1Id, 'Pezinho & Sobrancelha', 15, 2500);

  const c1Id = crypto.randomUUID();
  const c2Id = crypto.randomUUID();
  const c3Id = crypto.randomUUID();
  const session1Id = crypto.randomUUID();

  const insertChair = db.prepare(
    `INSERT INTO chairs (id, barbershop_id, number, label, barber_name, barber_specialty, status, current_service_session_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertChair.run(c1Id, shop1Id, 1, 'Cadeira 01', 'Rafael Moura', 'Degradê & Navalha', 'busy', session1Id, nowIso);
  insertChair.run(c2Id, shop1Id, 2, 'Cadeira 02', 'Lucas Andrade', 'Barboterapia & Clássico', 'free', null, nowIso);
  insertChair.run(c3Id, shop1Id, 3, 'Cadeira 03', 'Thiago Costa', 'Tesoura & Visagismo', 'paused', null, nowIso);

  // Active service session on Chair 1 (started 14 minutes ago, expected 35 min)
  db.prepare(
    `INSERT INTO service_sessions (
       id, barbershop_id, chair_id, barber_name, appointment_id, service_id,
       service_name, client_name, expected_duration_minutes, price_cents,
       started_at, ended_at, actual_duration_seconds, status
     ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 'in_progress')`
  ).run(
    session1Id,
    shop1Id,
    c1Id,
    'Rafael Moura',
    s1Corte,
    'Corte Degradê / Social',
    'Mateus Oliveira',
    35,
    5500,
    isoOffsetMinutes(-14)
  );

  // Two completed sessions earlier today for KPIs & average time
  const insertCompleted = db.prepare(
    `INSERT INTO service_sessions (
       id, barbershop_id, chair_id, barber_name, appointment_id, service_id,
       service_name, client_name, expected_duration_minutes, price_cents,
       started_at, ended_at, actual_duration_seconds, status
     ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')`
  );
  insertCompleted.run(
    crypto.randomUUID(),
    shop1Id,
    c1Id,
    'Rafael Moura',
    s1Combo,
    'Combo Corte + Barba',
    'Bruno Ferreira',
    55,
    8500,
    isoOffsetMinutes(-130),
    isoOffsetMinutes(-78),
    52 * 60
  );
  insertCompleted.run(
    crypto.randomUUID(),
    shop1Id,
    c2Id,
    'Lucas Andrade',
    s1Barba,
    'Barba na Navalha + Toalha Quente',
    'Eduardo Lima',
    25,
    4000,
    isoOffsetMinutes(-90),
    isoOffsetMinutes(-66),
    24 * 60
  );

  // Upcoming appointments (one in 15 min for Chair 2, one in 35 min for Chair 1, one in 70 min unassigned)
  const insertAppt = db.prepare(
    `INSERT INTO appointments (
       id, barbershop_id, chair_id, service_id, service_name, duration_minutes,
       price_cents, client_name, client_phone, scheduled_at, status, notes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertAppt.run(
    crypto.randomUUID(),
    shop1Id,
    c2Id,
    s1Corte,
    'Corte Degradê / Social',
    35,
    5500,
    'Gabriel Santos',
    '(11) 98123-4567',
    isoOffsetMinutes(15),
    'arrived',
    'Prefere máquina 1 na lateral',
    nowIso
  );
  insertAppt.run(
    crypto.randomUUID(),
    shop1Id,
    c1Id,
    s1Combo,
    'Combo Corte + Barba',
    55,
    8500,
    'Felipe Rocha',
    '(11) 97744-1122',
    isoOffsetMinutes(30),
    'scheduled',
    '',
    nowIso
  );
  insertAppt.run(
    crypto.randomUUID(),
    shop1Id,
    null,
    s1Barba,
    'Barba na Navalha + Toalha Quente',
    25,
    4000,
    'Rodrigo Alves',
    '(11) 96555-8899',
    isoOffsetMinutes(75),
    'scheduled',
    'Primeiro horário livre',
    nowIso
  );

  // Barbearia 2: Studio Corte & Brasa (para demonstrar isolamento multi-barbearia)
  const shop2Id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO barbershops (id, name, slug, phone, address, open_time, close_time, is_open, owner_pin_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    shop2Id,
    'Studio Corte & Brasa',
    'corte-e-brasa',
    '(21) 99111-2233',
    'Av. Nossa Senhora de Copacabana, 540 — RJ',
    '10:00',
    '21:00',
    1,
    hashPassword('9999'),
    nowIso
  );

  db.prepare(
    `INSERT INTO users (id, barbershop_id, name, email, password_hash, role, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    shop2Id,
    'Mariana Souza',
    'admin@corteebrasa.com',
    hashPassword('123456'),
    'owner',
    nowIso
  );

  const s2Corte = crypto.randomUUID();
  const s2Combo = crypto.randomUUID();
  insertService.run(s2Corte, shop2Id, 'Corte Executivo', 30, 6000);
  insertService.run(s2Combo, shop2Id, 'Corte + Barba Express', 45, 9000);

  const s2c1 = crypto.randomUUID();
  const s2c2 = crypto.randomUUID();
  const s2Session1 = crypto.randomUUID();
  const s2Session2 = crypto.randomUUID();

  insertChair.run(s2c1, shop2Id, 1, 'Cadeira 01', 'Diego Martins', 'Corte Executivo', 'busy', s2Session1, nowIso);
  insertChair.run(s2c2, shop2Id, 2, 'Cadeira 02', 'Vinícius Prado', 'Barba & Fade', 'busy', s2Session2, nowIso);

  db.prepare(
    `INSERT INTO service_sessions (
       id, barbershop_id, chair_id, barber_name, appointment_id, service_id,
       service_name, client_name, expected_duration_minutes, price_cents,
       started_at, ended_at, actual_duration_seconds, status
     ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 'in_progress')`
  ).run(s2Session1, shop2Id, s2c1, 'Diego Martins', s2Corte, 'Corte Executivo', 'Henrique Dias', 30, 6000, isoOffsetMinutes(-22));

  db.prepare(
    `INSERT INTO service_sessions (
       id, barbershop_id, chair_id, barber_name, appointment_id, service_id,
       service_name, client_name, expected_duration_minutes, price_cents,
       started_at, ended_at, actual_duration_seconds, status
     ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 'in_progress')`
  ).run(s2Session2, shop2Id, s2c2, 'Vinícius Prado', s2Combo, 'Corte + Barba Express', 'Pedro Costa', 45, 9000, isoOffsetMinutes(-10));

  insertAppt.run(
    crypto.randomUUID(),
    shop2Id,
    s2c1,
    s2Corte,
    'Corte Executivo',
    30,
    6000,
    'André Ribeiro',
    '(21) 98888-7766',
    isoOffsetMinutes(20),
    'scheduled',
    '',
    nowIso
  );
}
