/**
 * Motor puro de Gastos Compartidos y Liquidación de Grupos (`SplitExpenseEngine`).
 *
 * Divide gastos entre múltiples participantes en centavos enteros sin deriva
 * IEEE-754 (modos `equitativo`, `porcentaje_bps`, `pesos` y `montos_exactos`),
 * consolida saldos netos multi-gasto y multi-pagador incluyendo liquidaciones
 * parciales previas, y minimiza el número de transferencias necesarias para
 * saldar el grupo preservando la conservación exacta de centavos (`Σ saldos === 0`).
 */

import {
  MoneyError,
  allocateCents,
  assertCents,
  splitCents,
  sumCents,
} from '../../shared/lib/money';

export const BPS_TOTAL = 10_000;

export type ModoDivisionGasto =
  | 'equitativo'
  | 'porcentaje_bps'
  | 'pesos'
  | 'montos_exactos';

export interface AportePagador {
  readonly participanteId: string;
  readonly montoCents: number;
}

export interface ParticipanteDivision {
  readonly participanteId: string;
  /** Requerido en modo `porcentaje_bps` (entero 0..10000, suma exacta 10000). */
  readonly porcentajeBps?: number;
  /** Requerido en modo `pesos` (entero >= 0, suma > 0). */
  readonly peso?: number;
  /** Requerido en modo `montos_exactos` (entero >= 0 en centavos, suma === montoTotalCents). */
  readonly montoExactoCents?: number;
}

export interface GastoCompartidoInput {
  readonly id: string;
  readonly concepto: string;
  readonly montoTotalCents: number;
  /** Pagador único (mutuamente excluyente con `pagadores` si se desea reparto simple). */
  readonly pagadoPor?: string;
  /** Soporte para cuentas cubiertas por varios pagadores simultáneamente. */
  readonly pagadores?: readonly AportePagador[];
  readonly modo: ModoDivisionGasto;
  readonly participantes: readonly ParticipanteDivision[];
}

export interface CuotaParticipanteGasto {
  readonly participanteId: string;
  readonly pagadoCents: number;
  readonly correspondeCents: number;
  /** Positivo = acreedor (le deben); negativo = deudor (debe). */
  readonly saldoNetoCents: number;
}

export interface ResultadoDivisionGasto {
  readonly gastoId: string;
  readonly concepto: string;
  readonly modo: ModoDivisionGasto;
  readonly montoTotalCents: number;
  readonly cuotas: readonly CuotaParticipanteGasto[];
}

export interface LiquidacionPrevia {
  readonly id?: string;
  readonly deParticipanteId: string;
  readonly aParticipanteId: string;
  readonly montoCents: number;
}

export interface SaldoParticipanteGrupo {
  readonly participanteId: string;
  readonly totalPagadoCents: number;
  readonly totalConsumidoCents: number;
  readonly totalLiquidadoEnviadoCents: number;
  readonly totalLiquidadoRecibidoCents: number;
  /** Positivo = le deben; negativo = debe pagar; 0 = saldado. */
  readonly saldoNetoCents: number;
}

export interface TransferenciaLiquidacion {
  readonly deParticipanteId: string;
  readonly aParticipanteId: string;
  readonly montoCents: number;
}

export interface ReporteLiquidacionGrupo {
  readonly gastosDivididos: readonly ResultadoDivisionGasto[];
  readonly saldos: readonly SaldoParticipanteGrupo[];
  readonly transferencias: readonly TransferenciaLiquidacion[];
  readonly totalGastadoCents: number;
  readonly totalLiquidadoPrevioCents: number;
  readonly totalPendienteLiquidarCents: number;
  readonly transferenciasBrutasEstimadas: number;
  readonly transferenciasAhorradas: number;
  readonly estaSaldado: boolean;
}

function normalizarId(id: string | undefined, etiqueta: string): string {
  const limpio = id?.trim() ?? '';
  if (!limpio) {
    throw new MoneyError(`${etiqueta} debe ser un identificador no vacío`);
  }
  return limpio;
}

function assertMontoNoNegativo(cents: number, etiqueta: string): void {
  assertCents(cents);
  if (cents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo (recibido: ${cents})`);
  }
}

function resolverPagadores(gasto: GastoCompartidoInput): Map<string, number> {
  const pagos = new Map<string, number>();

  if (gasto.pagadores !== undefined && gasto.pagadores.length > 0) {
    let suma = 0;
    for (const aporte of gasto.pagadores) {
      const pid = normalizarId(aporte.participanteId, 'participanteId del pagador');
      assertMontoNoNegativo(aporte.montoCents, `montoCents del pagador "${pid}"`);
      pagos.set(pid, (pagos.get(pid) ?? 0) + aporte.montoCents);
      suma = sumCents([suma, aporte.montoCents]);
    }
    if (suma !== gasto.montoTotalCents) {
      throw new MoneyError(
        `La suma de aportes de pagadores (${suma}) debe igualar montoTotalCents (${gasto.montoTotalCents})`,
      );
    }
    return pagos;
  }

  const pagadorUnico = normalizarId(gasto.pagadoPor, 'pagadoPor');
  pagos.set(pagadorUnico, gasto.montoTotalCents);
  return pagos;
}

/**
 * Divide un gasto compartido entre sus participantes garantizando conservación
 * exacta de centavos (`Σ correspondeCents === montoTotalCents` y `Σ saldoNetoCents === 0`).
 */
export function dividirGastoCompartido(
  gasto: GastoCompartidoInput,
): ResultadoDivisionGasto {
  const gastoId = normalizarId(gasto.id, 'id del gasto');
  const concepto = gasto.concepto?.trim() || 'Gasto compartido';
  assertMontoNoNegativo(gasto.montoTotalCents, 'montoTotalCents');

  if (!gasto.participantes || gasto.participantes.length === 0) {
    throw new MoneyError('Se requiere al menos un participante para dividir el gasto');
  }

  const idsVistos = new Set<string>();
  const participantesNorm = gasto.participantes.map((p) => {
    const pid = normalizarId(p.participanteId, 'participanteId');
    if (idsVistos.has(pid)) {
      throw new MoneyError(`Participante duplicado en la división: "${pid}"`);
    }
    idsVistos.add(pid);
    return { ...p, participanteId: pid };
  });

  const pagos = resolverPagadores(gasto);

  let porciones: number[];
  if (gasto.modo === 'equitativo') {
    porciones = splitCents(gasto.montoTotalCents, participantesNorm.length);
  } else if (gasto.modo === 'porcentaje_bps') {
    const bpsList = participantesNorm.map((p) => {
      const bps = p.porcentajeBps;
      if (bps === undefined || !Number.isSafeInteger(bps) || bps < 0) {
        throw new MoneyError(
          `porcentajeBps inválido para "${p.participanteId}": se espera entero >= 0`,
        );
      }
      return bps;
    });
    const sumaBps = sumCents(bpsList);
    if (sumaBps !== BPS_TOTAL) {
      throw new MoneyError(
        `La suma de porcentajeBps debe ser exactamente ${BPS_TOTAL} (recibido: ${sumaBps})`,
      );
    }
    porciones = allocateCents(gasto.montoTotalCents, bpsList);
  } else if (gasto.modo === 'pesos') {
    const pesos = participantesNorm.map((p) => {
      const peso = p.peso;
      if (peso === undefined || !Number.isSafeInteger(peso) || peso < 0) {
        throw new MoneyError(
          `peso inválido para "${p.participanteId}": se espera entero >= 0`,
        );
      }
      return peso;
    });
    porciones = allocateCents(gasto.montoTotalCents, pesos);
  } else if (gasto.modo === 'montos_exactos') {
    porciones = participantesNorm.map((p) => {
      const monto = p.montoExactoCents;
      if (monto === undefined) {
        throw new MoneyError(
          `montoExactoCents es obligatorio para "${p.participanteId}" en modo montos_exactos`,
        );
      }
      assertMontoNoNegativo(monto, `montoExactoCents de "${p.participanteId}"`);
      return monto;
    });
    const sumaExacta = sumCents(porciones);
    if (sumaExacta !== gasto.montoTotalCents) {
      throw new MoneyError(
        `La suma de montos_exactos (${sumaExacta}) debe igualar montoTotalCents (${gasto.montoTotalCents})`,
      );
    }
  } else {
    throw new MoneyError(`Modo de división no soportado: ${String(gasto.modo)}`);
  }

  const cuotasPorId = new Map<string, { pagado: number; corresponde: number }>();

  for (let i = 0; i < participantesNorm.length; i += 1) {
    const pid = participantesNorm[i]!.participanteId;
    const corresponde = porciones[i]!;
    cuotasPorId.set(pid, { pagado: pagos.get(pid) ?? 0, corresponde });
  }

  // Incluye pagadores que cubrieron la cuenta aunque no consuman parte del gasto
  for (const [pid, pagado] of pagos.entries()) {
    if (!cuotasPorId.has(pid)) {
      cuotasPorId.set(pid, { pagado, corresponde: 0 });
    }
  }

  const cuotas: CuotaParticipanteGasto[] = Array.from(cuotasPorId.entries()).map(
    ([participanteId, montos]) => ({
      participanteId,
      pagadoCents: montos.pagado,
      correspondeCents: montos.corresponde,
      saldoNetoCents: montos.pagado - montos.corresponde,
    }),
  );

  return {
    gastoId,
    concepto,
    modo: gasto.modo,
    montoTotalCents: gasto.montoTotalCents,
    cuotas,
  };
}

/**
 * Consolida saldos netos de un grupo a partir de gastos divididos y
 * liquidaciones parciales ya efectuadas entre participantes.
 */
export function calcularSaldosGrupo(
  gastosDivididos: readonly ResultadoDivisionGasto[],
  liquidacionesPrevias: readonly LiquidacionPrevia[] = [],
): SaldoParticipanteGrupo[] {
  interface Acumulado {
    pagado: number;
    consumido: number;
    enviado: number;
    recibido: number;
  }

  const mapa = new Map<string, Acumulado>();
  const obtener = (pid: string): Acumulado => {
    let acc = mapa.get(pid);
    if (!acc) {
      acc = { pagado: 0, consumido: 0, enviado: 0, recibido: 0 };
      mapa.set(pid, acc);
    }
    return acc;
  };

  for (const gasto of gastosDivididos) {
    for (const cuota of gasto.cuotas) {
      const acc = obtener(cuota.participanteId);
      acc.pagado = sumCents([acc.pagado, cuota.pagadoCents]);
      acc.consumido = sumCents([acc.consumido, cuota.correspondeCents]);
    }
  }

  for (const liq of liquidacionesPrevias) {
    const de = normalizarId(liq.deParticipanteId, 'deParticipanteId');
    const a = normalizarId(liq.aParticipanteId, 'aParticipanteId');
    if (de === a) {
      throw new MoneyError(
        `Una liquidación previa no puede tener el mismo origen y destino ("${de}")`,
      );
    }
    assertMontoNoNegativo(liq.montoCents, 'montoCents de liquidación previa');
    if (liq.montoCents === 0) continue;

    const accDe = obtener(de);
    const accA = obtener(a);
    accDe.enviado = sumCents([accDe.enviado, liq.montoCents]);
    accA.recibido = sumCents([accA.recibido, liq.montoCents]);
  }

  const saldos: SaldoParticipanteGrupo[] = Array.from(mapa.entries()).map(
    ([participanteId, acc]) => {
      const saldoNetoCents =
        acc.pagado - acc.consumido + acc.enviado - acc.recibido;
      return {
        participanteId,
        totalPagadoCents: acc.pagado,
        totalConsumidoCents: acc.consumido,
        totalLiquidadoEnviadoCents: acc.enviado,
        totalLiquidadoRecibidoCents: acc.recibido,
        saldoNetoCents: saldoNetoCents === 0 ? 0 : saldoNetoCents,
      };
    },
  );

  saldos.sort(
    (a, b) =>
      b.saldoNetoCents - a.saldoNetoCents ||
      a.participanteId.localeCompare(b.participanteId),
  );

  return saldos;
}

/**
 * Calcula un plan determinista mínimo de transferencias para saldar las deudas
 * netas del grupo emparejando mayor acreedor con mayor deudor (máximo `N - 1`
 * transferencias, conservación exacta de centavos).
 */
export function simplificarDeudasGrupo(
  saldos: readonly SaldoParticipanteGrupo[],
): TransferenciaLiquidacion[] {
  const sumaGlobal = sumCents(saldos.map((s) => s.saldoNetoCents));
  if (sumaGlobal !== 0) {
    throw new MoneyError(
      `Los saldos del grupo no están balanceados (suma neta: ${sumaGlobal} centavos)`,
    );
  }

  const acreedores = saldos
    .filter((s) => s.saldoNetoCents > 0)
    .map((s) => ({ id: s.participanteId, restante: s.saldoNetoCents }));
  const deudores = saldos
    .filter((s) => s.saldoNetoCents < 0)
    .map((s) => ({ id: s.participanteId, restante: -s.saldoNetoCents }));

  const ordenarDesc = (
    a: { id: string; restante: number },
    b: { id: string; restante: number },
  ): number => b.restante - a.restante || a.id.localeCompare(b.id);

  const transferencias: TransferenciaLiquidacion[] = [];

  while (acreedores.length > 0 && deudores.length > 0) {
    acreedores.sort(ordenarDesc);
    deudores.sort(ordenarDesc);

    const acreedor = acreedores[0]!;
    const deudor = deudores[0]!;
    const montoCents = Math.min(acreedor.restante, deudor.restante);

    if (montoCents > 0) {
      transferencias.push({
        deParticipanteId: deudor.id,
        aParticipanteId: acreedor.id,
        montoCents,
      });
    }

    acreedor.restante -= montoCents;
    deudor.restante -= montoCents;

    if (acreedor.restante === 0) acreedores.shift();
    if (deudor.restante === 0) deudores.shift();
  }

  return transferencias;
}

/**
 * Orquesta división multi-gasto, consolidación de saldos, pagos parciales
 * previos y simplificación de transferencias de un grupo compartido.
 */
export function auditarGrupoGastosCompartidos(
  gastos: readonly GastoCompartidoInput[],
  liquidacionesPrevias: readonly LiquidacionPrevia[] = [],
): ReporteLiquidacionGrupo {
  const gastosDivididos = gastos.map((g) => dividirGastoCompartido(g));
  const saldos = calcularSaldosGrupo(gastosDivididos, liquidacionesPrevias);
  const transferencias = simplificarDeudasGrupo(saldos);

  const totalGastadoCents = sumCents(gastosDivididos.map((g) => g.montoTotalCents));
  const totalLiquidadoPrevioCents = sumCents(
    liquidacionesPrevias.map((l) => l.montoCents),
  );
  const totalPendienteLiquidarCents = sumCents(
    transferencias.map((t) => t.montoCents),
  );

  // Estimación de transferencias sin simplificación (cada deudor pagando por gasto)
  let transferenciasBrutasEstimadas = 0;
  for (const gasto of gastosDivididos) {
    for (const cuota of gasto.cuotas) {
      if (cuota.saldoNetoCents < 0) {
        transferenciasBrutasEstimadas += 1;
      }
    }
  }

  const transferenciasAhorradas = Math.max(
    0,
    transferenciasBrutasEstimadas - transferencias.length,
  );

  return {
    gastosDivididos,
    saldos,
    transferencias,
    totalGastadoCents,
    totalLiquidadoPrevioCents,
    totalPendienteLiquidarCents,
    transferenciasBrutasEstimadas,
    transferenciasAhorradas,
    estaSaldado: totalPendienteLiquidarCents === 0,
  };
}
