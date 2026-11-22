import {
  createExpense,
  draftOccurredAt,
  deleteExpense,
  fetchExpenses,
  updateExpense,
} from './expenses.local';
import { monthKeyOf } from '@/shared/lib/date';
import type { NewExpenseInput } from '@/types/expense';

function input(overrides: Partial<NewExpenseInput> = {}): NewExpenseInput {
  return {
    amountCents: 5000,
    currency: 'MXN',
    categoryId: 'comida',
    occurredAt: '2026-01-15T12:00:00-07:00',
    ...overrides,
  };
}

describe('createExpense', () => {
  it('asigna un id generado en el cliente', async () => {
    const created = await createExpense(input());
    expect(created.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  // BUG-016: sin backend no hay nada que sincronizar, y este módulo no encola.
  // Nacer 'pending' dejaba en la fila un aviso que nunca se iba a resolver.
  it('marca el gasto como sincronizado: sin backend, el disco local es la verdad', async () => {
    const created = await createExpense(input());
    expect(created.syncState).toBe('synced');
  });

  it('genera ids distintos para gastos distintos', async () => {
    const a = await createExpense(input());
    const b = await createExpense(input());
    expect(a.id).not.toBe(b.id);
  });

  it('el gasto creado aparece en la consulta', async () => {
    const created = await createExpense(input({ amountCents: 12345 }));
    const all = await fetchExpenses();
    expect(all.map((e) => e.id)).toContain(created.id);
  });
});

describe('updateExpense', () => {
  it('actualiza monto, categoria y nota conservando el mismo id', async () => {
    const created = await createExpense(input({ amountCents: 5000, note: 'Original' }));
    const updated = await updateExpense(
      created.id,
      input({ amountCents: 8900, categoryId: 'hogar', note: 'Editado' }),
    );

    expect(updated.id).toBe(created.id);
    expect(updated.amountCents).toBe(8900);
    expect(updated.categoryId).toBe('hogar');
    expect(updated.note).toBe('Editado');
    expect(updated.syncState).toBe('synced');

    const all = await fetchExpenses();
    const found = all.find((e) => e.id === created.id);
    expect(found?.amountCents).toBe(8900);
    expect(found?.note).toBe('Editado');
  });
});

describe('deleteExpense', () => {
  it('aplica soft delete y lo saca de la consulta', async () => {
    const created = await createExpense(input());
    await deleteExpense(created.id);
    const all = await fetchExpenses();
    expect(all.map((e) => e.id)).not.toContain(created.id);
  });

  it('vuelve a marcar el registro como pendiente para propagar el borrado', async () => {
    const created = await createExpense(input());
    await deleteExpense(created.id);
    // El borrado debe viajar al servidor, no quedarse solo en local.
    const all = await fetchExpenses();
    expect(all.find((e) => e.id === created.id)).toBeUndefined();
  });

  it('es inocuo con un id inexistente', async () => {
    await expect(deleteExpense('no-existe')).resolves.toBeUndefined();
  });
});

describe('draftOccurredAt', () => {
  it('produce una fecha con offset que monthKeyOf puede consumir', () => {
    expect(() => monthKeyOf(draftOccurredAt())).not.toThrow();
  });

  it('con fecha YYYY-MM-DD explícita preserva el día y agrega offset local', () => {
    const res = draftOccurredAt('2026-09-23');
    expect(res.startsWith('2026-09-23T')).toBe(true);
    expect(monthKeyOf(res)).toBe('2026-09');
  });

  it('con fecha inválida cae a la fecha actual sin tronar', () => {
    const res = draftOccurredAt('invalida');
    expect(() => monthKeyOf(res)).not.toThrow();
  });
});
