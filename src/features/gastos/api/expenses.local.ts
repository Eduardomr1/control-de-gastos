/**
 * Backend en memoria.
 *
 * Se usa cuando no hay credenciales de Supabase configuradas, para poder
 * desarrollar y correr la suite completa sin depender de un backend.
 * `api/index.ts` elige entre este y el remoto en tiempo de ejecución.
 *
 * La persistencia (SQLite en el dispositivo, memoria en Node) vive en
 * `../store/expenseCache`, compartida con el backend remoto: un solo respaldo
 * físico de "todos los gastos conocidos", sin importar cuál backend escribió.
 */

import type { Expense, NewExpenseInput } from '@/types/expense';
import {
  componentesLocales,
  esFechaDelCalendario,
  isoLocal,
  nowLocalIso,
} from '@/shared/lib/date';
import { generarId } from '@/shared/lib/id';
import { expenseCache } from '../store/expenseCache';

export async function fetchExpenses(): Promise<Expense[]> {
  return expenseCache.read().filter((e) => !e.deletedAt);
}

/**
 * Crea un gasto. El id se genera aquí, en el cliente, lo que hace idempotente
 * cualquier reenvío y neutraliza el doble tap. Ver BUG-003.
 *
 * Nace `synced` y no `pending`: sin backend, esta copia local ES la fuente de
 * verdad, y este módulo nunca encola nada. Marcarlo pendiente ponía en la fila
 * un "Pendiente de sincronizar" que no existía forma de resolver. Ver BUG-016.
 */
export async function createExpense(input: NewExpenseInput): Promise<Expense> {
  const expense: Expense = {
    ...input,
    id: generarId(),
    syncState: 'synced',
    updatedAt: new Date().toISOString(),
  };
  expenseCache.upsert(expense);
  return expense;
}

export async function updateExpense(
  id: string,
  input: NewExpenseInput,
): Promise<Expense> {
  const expense: Expense = {
    id,
    amountCents: input.amountCents,
    currency: input.currency,
    categoryId: input.categoryId,
    occurredAt: input.occurredAt,
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.cuentaId !== undefined ? { cuentaId: input.cuentaId } : {}),
    ...(input.reciboUri !== undefined ? { reciboUri: input.reciboUri } : {}),
    syncState: 'synced',
    updatedAt: new Date().toISOString(),
  };
  expenseCache.upsert(expense);
  return expense;
}

export async function deleteExpense(id: string): Promise<void> {
  const now = new Date().toISOString();
  expenseCache.write(
    expenseCache
      .read()
      .map((e) => (e.id === id ? { ...e, deletedAt: now, updatedAt: now, syncState: 'synced' } : e)),
  );
}

export function draftOccurredAt(fechaIso?: string): string {
  if (fechaIso && esFechaDelCalendario(fechaIso)) {
    const partes = fechaIso.split('-').map(Number);
    const y = partes[0];
    const m = partes[1];
    const d = partes[2];
    if (y !== undefined && m !== undefined && d !== undefined) {
      const c = componentesLocales(nowLocalIso());
      return isoLocal({
        ...c,
        anio: y,
        mes: m,
        dia: d,
      });
    }
  }
  return nowLocalIso();
}
