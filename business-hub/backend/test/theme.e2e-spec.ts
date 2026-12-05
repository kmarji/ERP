import { INestApplication } from '@nestjs/common';
import { auth, createApp, Http, makeUser, newTenant } from './helpers';

describe('Tenant brand theme', () => {
  let app: INestApplication;
  let http: Http;
  beforeAll(async () => ({ app, http } = await createApp()));
  afterAll(() => app.close());

  it('owner sets it, anyone can read it, others cannot change it, unknown ids are rejected', async () => {
    const t = await newTenant(http, 'theme');
    const other = await newTenant(http, 'theme2');
    expect((await http.get(`/theme/${t.slug}`).expect(200)).body).toEqual({ theme: 'teal', font: 'sans', size: 'md', style: 'classic' });
    await http.put('/org/theme').set(auth(t.token)).send({ theme: 'ocean' }).expect(200);
    expect((await http.get(`/theme/${t.slug}`).expect(200)).body.theme).toBe('ocean');
    expect((await http.get(`/theme/${other.slug}`).expect(200)).body.theme).toBe('teal');
    const cashier = await makeUser(http, t, 'cash', 'CASHIER');
    await http.put('/org/theme').set(auth(cashier.token)).send({ theme: 'rose' }).expect(403);
    await http.put('/org/theme').set(auth(t.token)).send({ theme: 'hotpink' }).expect(400);
    await http.put('/org/theme').set(auth(t.token)).send({ font: 'serif', size: 'lg' }).expect(200);
    expect((await http.get(`/theme/${t.slug}`).expect(200)).body).toEqual({ theme: 'ocean', font: 'serif', size: 'lg', style: 'classic' });
    await http.put('/org/theme').set(auth(t.token)).send({ theme: 'studio', font: 'poppins', style: 'studio' }).expect(200);
    expect((await http.get(`/theme/${t.slug}`).expect(200)).body).toEqual({ theme: 'studio', font: 'poppins', size: 'lg', style: 'studio' });
    await http.put('/org/theme').set(auth(t.token)).send({ size: 'huge' }).expect(400);
    await http.get('/theme/nope-nope').expect(404);
  });
});
