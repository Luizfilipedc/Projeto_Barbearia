import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setDbForTest } from '../server/db.ts';
import { createApp } from '../server/index.ts';
import type { MiniApp } from '../server/http.ts';

let app: MiniApp;

async function apiFetch(
  method: string,
  path: string,
  options: { token?: string; ownerToken?: string; body?: Record<string, unknown> } = {}
) {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.ownerToken) {
    headers['x-owner-token'] = options.ownerToken;
  }
  const res = await app.dispatch(method, path, { headers, body: options.body });
  return { status: res.status, data: res.data as Record<string, any> };
}

describe('BarberFlow Multi-Tenant API', () => {
  before(() => {
    const memDb = new DatabaseSync(':memory:');
    setDbForTest(memDb);
    app = createApp();
  });

  it('registers two separate barbershops and isolates their chairs and appointments', async () => {
    const regA = await apiFetch('POST', '/api/auth/register', {
      body: {
        barbershopName: 'Barbearia Alpha',
        ownerName: 'Dono Alpha',
        email: 'alpha@barber.com',
        password: 'password123',
        ownerPassword: 'pinA',
        chairsCount: 2,
      },
    });
    assert.equal(regA.status, 201);
    assert.ok(regA.data.token);

    const regB = await apiFetch('POST', '/api/auth/register', {
      body: {
        barbershopName: 'Barbearia Beta',
        ownerName: 'Dono Beta',
        email: 'beta@barber.com',
        password: 'password123',
        ownerPassword: 'pinB',
        chairsCount: 1,
      },
    });
    assert.equal(regB.status, 201);
    assert.ok(regB.data.token);

    const dashA = await apiFetch('GET', '/api/shop/dashboard', { token: regA.data.token });
    const dashB = await apiFetch('GET', '/api/shop/dashboard', { token: regB.data.token });

    assert.equal(dashA.status, 200);
    assert.equal(dashB.status, 200);
    assert.equal(dashA.data.chairs.length, 2);
    assert.equal(dashB.data.chairs.length, 1);
    assert.equal(dashA.data.barbershop.name, 'Barbearia Alpha');
    assert.equal(dashB.data.barbershop.name, 'Barbearia Beta');
    // Unprivileged dashboard must not expose financial totals or pin hash
    assert.equal(dashA.data.kpis.revenue_today_cents, undefined);
    assert.equal(dashA.data.barbershop.owner_pin_hash, undefined);

    // Cross-tenant chair update must be rejected (404)
    const chairAId = dashA.data.chairs[0].id;
    const crossUpdate = await apiFetch('PATCH', `/api/shop/chairs/${chairAId}`, {
      token: regB.data.token,
      body: { barberName: 'Invasor' },
    });
    assert.equal(crossUpdate.status, 404);
  });

  it('tracks live chair service timer, availability status, and upcoming appointments', async () => {
    const login = await apiFetch('POST', '/api/auth/login', {
      body: {
        email: 'admin@navalhadeouro.com',
        password: '123456',
      },
    });
    assert.equal(login.status, 200);
    const token = login.data.token as string;

    const dash1 = await apiFetch('GET', '/api/shop/dashboard', { token });
    assert.equal(dash1.status, 200);
    assert.equal(dash1.data.availability.is_free_now, true);
    assert.equal(dash1.data.availability.free_chairs, 1);

    const freeChair = dash1.data.chairs.find((c: { status: string }) => c.status === 'free');
    assert.ok(freeChair);
    assert.ok(freeChair.next_appointment);

    // Start the upcoming appointment on the free chair -> shop becomes full (3rd chair is paused)
    const startRes = await apiFetch('POST', `/api/shop/chairs/${freeChair.id}/start`, {
      token,
      body: { appointmentId: freeChair.next_appointment.id },
    });
    assert.equal(startRes.status, 201);
    assert.equal(startRes.data.snapshot.availability.code, 'full');
    assert.equal(startRes.data.snapshot.availability.is_free_now, false);

    // Public status endpoint reflects "full" without leaking client names
    const pubRes = await apiFetch('GET', '/api/public/barbershops/navalha-de-ouro/status');
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.data.availability.code, 'full');
    assert.equal(pubRes.data.chairs[0].active_service.client_name, undefined);

    // Finish session -> chair becomes free again
    const finishRes = await apiFetch('POST', `/api/shop/chairs/${freeChair.id}/finish`, {
      token,
      body: { pauseAfter: false },
    });
    assert.equal(finishRes.status, 200);
    assert.equal(finishRes.data.snapshot.availability.is_free_now, true);
    assert.equal(finishRes.data.snapshot.kpis.completed_today, 3);
  });

  it('protects owner financials, services/prices, and settings with owner password', async () => {
    const login = await apiFetch('POST', '/api/auth/login', {
      body: {
        email: 'admin@corteebrasa.com',
        password: '123456',
      },
    });
    assert.equal(login.status, 200);
    const token = login.data.token as string;

    // Reception cannot read owner summary or create/edit services or update settings
    const blockedSummary = await apiFetch('GET', '/api/shop/owner/summary', { token });
    assert.equal(blockedSummary.status, 403);
    assert.equal(blockedSummary.data.code, 'OWNER_LOCKED');

    const blockedService = await apiFetch('POST', '/api/shop/services', {
      token,
      body: { name: 'Hidratação', durationMinutes: 20, priceCents: 3000 },
    });
    assert.equal(blockedService.status, 403);

    const blockedSettings = await apiFetch('PATCH', '/api/shop/settings', {
      token,
      body: { name: 'Nome Alterado' },
    });
    assert.equal(blockedSettings.status, 403);

    // Wrong owner password fails
    const badUnlock = await apiFetch('POST', '/api/shop/owner/unlock', {
      token,
      body: { ownerPassword: 'wrong' },
    });
    assert.equal(badUnlock.status, 401);

    // Valid owner password unlocks remote daily progress + service CRUD
    const unlock = await apiFetch('POST', '/api/shop/owner/unlock', {
      token,
      body: { ownerPassword: '9999' },
    });
    assert.equal(unlock.status, 200);
    assert.equal(unlock.data.owner_unlocked, true);
    const ownerToken = unlock.data.ownerToken as string;
    assert.ok(unlock.data.summary.financials);
    assert.ok(Array.isArray(unlock.data.summary.barber_performance));

    const svcCreate = await apiFetch('POST', '/api/shop/services', {
      token,
      ownerToken,
      body: { name: 'Hidratação', durationMinutes: 20, priceCents: 3000 },
    });
    assert.equal(svcCreate.status, 201);

    const svcEdit = await apiFetch('PATCH', `/api/shop/services/${svcCreate.data.id}`, {
      token,
      ownerToken,
      body: { name: 'Hidratação Premium', durationMinutes: 25, priceCents: 4500 },
    });
    assert.equal(svcEdit.status, 200);
    const edited = svcEdit.data.summary.services.find((s: { id: string }) => s.id === svcCreate.data.id);
    assert.equal(edited.name, 'Hidratação Premium');
    assert.equal(edited.price_cents, 4500);

    // Change owner password and verify new password works
    const changePin = await apiFetch('POST', '/api/shop/owner/change-password', {
      token,
      ownerToken,
      body: { currentPassword: '9999', newPassword: 'nova-senha-dono' },
    });
    assert.equal(changePin.status, 200);

    const unlockNew = await apiFetch('POST', '/api/shop/owner/unlock', {
      token,
      body: { ownerPassword: 'nova-senha-dono' },
    });
    assert.equal(unlockNew.status, 200);

    // Reception can still toggle open/closed status
    const closeShop = await apiFetch('PATCH', '/api/shop/open-status', {
      token,
      body: { is_open: false },
    });
    assert.equal(closeShop.status, 200);
    assert.equal(closeShop.data.availability.code, 'closed');
  });
});
