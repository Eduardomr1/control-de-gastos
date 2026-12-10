/**
 * Motor determinista de barrido de excedentes base cero (`SavingsSweepEngine`)
 * y redirección de ahorros recuperados hacia metas patrimoniales.
 *
 * Opera estrictamente en centavos enteros (`assertCents`, `allocateCents`) y
 * puntos básicos (`bps`, `10_000 bps = 100.00%`) mediante aritmética entera
 * `BigInt`, garantizando invariante cero-residuos sin deriva de centavos ni
 * llamadas a `Math.round` (BUG-001) y filtrado local con `monthKeyOf` (BUG-002).
 */

import type {
  HallazgoAuditoriaSuscripcion,
  ReporteAuditoriaSuscripciones,
  TipoHallazgoSuscripcion,
} from '@/features/recurrentes';
import {
  DateError,
  esFechaDelCalendario,
  monthKeyOf,
  type MonthKey,
} from '@/shared/lib/date';
import { allocateCents, assertCents, MoneyError, sumCents } from '@/shared/lib/money';

import {
  optimizarDistribucionExcedente,
  type ItemMetaParaAsignacion,
  type PrioridadMeta,
} from './savingsGoalEngine';

const BPS_CIEN_PORCIENTO = 10_000n;
const MESES_POR_ANIO = 12n;
const MAX_MESES_SIMULACION = 60;

export type EstrategiaBarridoMetas =
  | 'cascada_urgencia'
  | 'proporcional_ponderado'
  | 'porcentaje_fijo_bps';

export interface GastoRedondeoInput {
  readonly id: string;
  readonly amountCents: number;
  /** ISO 8601 con offset explícito; requerido si se filtra por `mesFiltro` (BUG-002). */
  readonly occurredAt?: string | undefined;
  readonly deletedAt?: string | undefined;
}

export interface ParametrosRedondeoBarrido {
  readonly gastos: readonly GastoRedondeoInput[];
  /** Múltiplo objetivo en centavos (`>= 100`, ej. `1_000` = $10.00 MXN). Por defecto `1_000`. */
  readonly multiploRedondeoCents?: number | undefined;
  /** Multiplicador entero aplicado al cambio (`1..10`). Por defecto `1`. */
  readonly multiplicador?: number | undefined;
  /** Si `true`, los montos exactos del múltiplo aportan un múltiplo completo. Por defecto `false`. */
  readonly incluirMultiplosExactos?: boolean | undefined;
  /** Tope máximo de redondeo por transacción en centavos. */
  readonly topePorTransaccionCents?: number | undefined;
  /** Tope máximo acumulado de redondeo en el periodo en centavos. */
  readonly topeTotalPeriodoCents?: number | undefined;
  /** Filtro opcional por mes local `YYYY-MM` (BUG-002). */
  readonly mesFiltro?: MonthKey | undefined;
}

export interface DetalleRedondeoTransaccion {
  readonly gastoId: string;
  readonly amountCents: number;
  readonly montoRedondeadoCents: number;
  readonly aporteRedondeoCents: number;
}

export interface ResultadoBarridoRedondeo {
  readonly multiploRedondeoCents: number;
  readonly multiplicador: number;
  readonly transaccionesEvaluadasCount: number;
  readonly transaccionesConRedondeoCount: number;
  readonly totalGastoOriginalCents: number;
  readonly totalRedondeadoCents: number;
  readonly totalRedondeoCents: number;
  readonly topeAplicado: boolean;
  readonly detallePorTransaccion: readonly DetalleRedondeoTransaccion[];
}

export interface OpcionesExtraccionAuditoria {
  readonly tiposIncluidos?: readonly TipoHallazgoSuscripcion[] | undefined;
  readonly hallazgoIdsSeleccionados?: readonly string[] | undefined;
  readonly incluirMicroFugas?: boolean | undefined;
}

export interface DesgloseAhorroRedirigidoPorTipo {
  readonly zombiCents: number;
  readonly duplicadaCents: number;
  readonly priceCreepCents: number;
  readonly microFugaCents: number;
}

export interface ResultadoAhorroRedirigido {
  readonly ahorroMensualRedirigidoCents: number;
  readonly ahorroAnualRedirigidoCents: number;
  readonly hallazgosAplicadosCount: number;
  readonly hallazgoIdsAplicados: readonly string[];
  readonly desgloseMensualPorTipo: DesgloseAhorroRedirigidoPorTipo;
}

export interface FlujoLibrePeriodoInput {
  readonly ingresoNetoCents: number;
  readonly gastoTotalCents: number;
  readonly servicioDeudaCents?: number | undefined;
}

export interface ParametrosPoolBarridoCero {
  /** Excedente presupuestario directo disponible en centavos (`>= 0`). */
  readonly excedentePresupuestarioCents?: number | undefined;
  /** Alternativa al excedente directo: calcula `max(0, ingreso - gasto - deuda)`. */
  readonly flujoLibre?: FlujoLibrePeriodoInput | undefined;
  /** Ahorro generado por redondeo ya calculado en centavos (`>= 0`). */
  readonly ahorroRedondeoCents?: number | undefined;
  /** Configuración para calcular redondeo directamente desde gastos. */
  readonly configRedondeo?: ParametrosRedondeoBarrido | undefined;
  /** Ahorro mensual redirigido manual en centavos (`>= 0`). */
  readonly ahorroRedirigidoManualCents?: number | undefined;
  /** Reporte emitido por `SubscriptionAuditEngine` (`@/features/recurrentes`). */
  readonly auditoriaSuscripciones?: ReporteAuditoriaSuscripciones | undefined;
  readonly opcionesAuditoria?: OpcionesExtraccionAuditoria | undefined;
  /** Reserva líquida mínima que se retiene del pool bruto antes de barrer a metas. */
  readonly reservaSeguridadCents?: number | undefined;
}

export interface PoolBarridoCero {
  readonly excedentePresupuestarioCents: number;
  readonly ahorroPorRedondeoCents: number;
  readonly ahorroRedirigidoRecurrentesCents: number;
  readonly ahorroRedirigidoAnualProyectadoCents: number;
  readonly poolBrutoCents: number;
  readonly reservaRetenidaCents: number;
  readonly poolDisponibleParaBarridoCents: number;
  readonly desgloseAuditoriaAplicado: ResultadoAhorroRedirigido | null;
  readonly resultadoRedondeo: ResultadoBarridoRedondeo | null;
}

export interface MetaBarridoInput {
  readonly id: string;
  readonly nombre: string;
  readonly prioridad: PrioridadMeta;
  readonly objetivoCents: number;
  readonly actualCents: number;
  /** Fecha límite opcional `YYYY-MM-DD`. */
  readonly fechaLimite?: string | undefined;
  /** Cuota mínima sugerida para modo `'proporcional_ponderado'`. */
  readonly cuotaMinimaSugeridaCents?: number | undefined;
  /** Tope máximo por periodo en modo `'cascada_urgencia'` (el sobrante se redistribuye si hay capacidad). */
  readonly cuotaMaximaPeriodoCents?: number | undefined;
  /** Peso entero no negativo personalizado para `'proporcional_ponderado'`. */
  readonly pesoAsignacion?: number | undefined;
  /** Porcentaje entero en `bps` (`0..10_000`) para modo `'porcentaje_fijo_bps'`. */
  readonly porcentajeObjetivoBps?: number | undefined;
  /** Aporte mensual base ya comprometido por el usuario en centavos (`>= 0`). */
  readonly aporteMensualBaseCents?: number | undefined;
}

export interface ParametrosBarridoAhorro {
  readonly pool: PoolBarridoCero | ParametrosPoolBarridoCero;
  readonly metas: readonly MetaBarridoInput[];
  readonly estrategia?: EstrategiaBarridoMetas | undefined;
  /** En `'porcentaje_fijo_bps'`, exige que los porcentajes de metas incompletas sumen `10_000 bps`. Por defecto `true`. */
  readonly exigirSuma100Porc?: boolean | undefined;
}

export interface AsignacionBarridoMeta {
  readonly id: string;
  readonly nombre: string;
  readonly prioridad: PrioridadMeta;
  readonly objetivoCents: number;
  readonly actualPrevioCents: number;
  readonly aporteAsignadoCents: number;
  readonly nuevoActualCents: number;
  readonly faltanteRestanteCents: number;
  readonly metaCompletada: boolean;
  readonly completadaEnEsteBarrido: boolean;
  readonly progresoPrevioBps: number;
  readonly progresoNuevoBps: number;
  readonly avanceProgresoBps: number;
  readonly aporteMensualBaseCents: number;
  readonly aporteMensualRecurrenteExtraCents: number;
  readonly mesesRestantesSinBarrido: number | null;
  readonly mesesRestantesConBarrido: number | null;
  readonly mesesAcelerados: number | null;
}

export interface ResultadoBarridoAhorro {
  readonly estrategia: EstrategiaBarridoMetas;
  readonly pool: PoolBarridoCero;
  readonly asignaciones: readonly AsignacionBarridoMeta[];
  readonly totalDistribuidoCents: number;
  readonly excedenteNoAsignadoCents: number;
  readonly metasCompletadasPreviasCount: number;
  readonly metasCompletadasPostBarridoCount: number;
  readonly nuevasMetasCompletadasCount: number;
  readonly invarianteCeroResiduosValido: boolean;
  readonly maximoMesesAcelerados: number;
}

export interface ParametrosSimulacionMultiPeriodo {
  readonly metas: readonly MetaBarridoInput[];
  readonly meses: number;
  readonly estrategia?: EstrategiaBarridoMetas | undefined;
  /** Excedente base mensual destinado al barrido en cada mes (`>= 0`). */
  readonly excedenteMensualCents?: number | undefined;
  /** Redondeo promedio mensual estimado (`>= 0`). */
  readonly ahorroRedondeoMensualCents?: number | undefined;
  /** Ahorro mensual recurrente proveniente de `SubscriptionAuditEngine`. */
  readonly auditoriaSuscripciones?: ReporteAuditoriaSuscripciones | undefined;
  readonly opcionesAuditoria?: OpcionesExtraccionAuditoria | undefined;
  readonly reservaSeguridadMensualCents?: number | undefined;
  readonly exigirSuma100Porc?: boolean | undefined;
}

export interface SnapshotMesBarrido {
  readonly mesNumero: number;
  readonly poolDisponibleCents: number;
  readonly totalAsignadoMetasCents: number;
  readonly excedenteSaturacionCents: number;
  readonly metasCompletadasAcumuladasCount: number;
  readonly asignacionesPorMetaId: Readonly<Record<string, number>>;
}

export interface SimulacionBarridoMultiPeriodo {
  readonly mesesSimulados: number;
  readonly estrategia: EstrategiaBarridoMetas;
  readonly totalAportadoBaseCents: number;
  readonly totalBarridoDistribuidoCents: number;
  readonly totalExcedenteSaturacionCents: number;
  readonly mesesHastaTodasCompletas: number | null;
  readonly estadoFinalMetas: readonly AsignacionBarridoMeta[];
  readonly trayectoriaMensual: readonly SnapshotMesBarrido[];
}

const ORDEN_PRIORIDAD: Record<PrioridadMeta, number> = {
  alta: 0,
  media: 1,
  baja: 2,
};

const PESOS_PRIORIDAD: Record<PrioridadMeta, number> = {
  alta: 5,
  media: 3,
  baja: 1,
};

function dividirHalfUp(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  if (numerador < 0n) {
    throw new MoneyError('El numerador debe ser no negativo');
  }
  const resultado = Number((numerador * 2n + denominador) / (denominador * 2n));
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

function validarMontoNoNegativo(montoCents: number, etiqueta: string): void {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo`);
  }
}

function validarMeta(meta: MetaBarridoInput): void {
  assertCents(meta.objetivoCents);
  assertCents(meta.actualCents);
  if (meta.objetivoCents <= 0) {
    throw new MoneyError(`El objetivo de "${meta.nombre}" debe ser positivo`);
  }
  if (meta.actualCents < 0) {
    throw new MoneyError(`El saldo actual de "${meta.nombre}" no puede ser negativo`);
  }
  if (meta.fechaLimite !== undefined && !esFechaDelCalendario(meta.fechaLimite)) {
    throw new DateError(
      `Fecha límite inválida para "${meta.nombre}": "${meta.fechaLimite}"`,
    );
  }
  if (meta.cuotaMinimaSugeridaCents !== undefined) {
    validarMontoNoNegativo(meta.cuotaMinimaSugeridaCents, 'La cuota mínima sugerida');
  }
  if (meta.cuotaMaximaPeriodoCents !== undefined) {
    validarMontoNoNegativo(meta.cuotaMaximaPeriodoCents, 'La cuota máxima de periodo');
  }
  if (meta.pesoAsignacion !== undefined) {
    if (!Number.isSafeInteger(meta.pesoAsignacion) || meta.pesoAsignacion < 0) {
      throw new MoneyError('El peso de asignación debe ser un entero no negativo');
    }
  }
  if (meta.porcentajeObjetivoBps !== undefined) {
    if (
      !Number.isSafeInteger(meta.porcentajeObjetivoBps) ||
      meta.porcentajeObjetivoBps < 0 ||
      meta.porcentajeObjetivoBps > 10_000
    ) {
      throw new MoneyError(
        'El porcentaje objetivo en bps debe ser un entero entre 0 y 10_000',
      );
    }
  }
  if (meta.aporteMensualBaseCents !== undefined) {
    validarMontoNoNegativo(meta.aporteMensualBaseCents, 'El aporte mensual base');
  }
}

function compararMetasDeterminista(a: MetaBarridoInput, b: MetaBarridoInput): number {
  const diffPrio = ORDEN_PRIORIDAD[a.prioridad] - ORDEN_PRIORIDAD[b.prioridad];
  if (diffPrio !== 0) return diffPrio;

  const fechaA = a.fechaLimite ?? '9999-12-31';
  const fechaB = b.fechaLimite ?? '9999-12-31';
  if (fechaA !== fechaB) return fechaA.localeCompare(fechaB);

  return a.id.localeCompare(b.id);
}

function calcularProgresoBps(actualCents: number, objetivoCents: number): number {
  if (actualCents >= objetivoCents) return 10_000;
  return Math.min(
    10_000,
    dividirHalfUp(BigInt(actualCents) * BPS_CIEN_PORCIENTO, BigInt(objetivoCents)),
  );
}

function calcularMesesRestantes(
  faltanteCents: number,
  aporteMensualCents: number,
): number | null {
  if (faltanteCents <= 0) return 0;
  if (aporteMensualCents <= 0) return null;
  const num = BigInt(faltanteCents);
  const den = BigInt(aporteMensualCents);
  return Number((num + den - 1n) / den);
}

/**
 * Calcula el micro-ahorro acumulado por redondeo automático de gastos al
 * siguiente múltiplo entero en centavos (`$10.00`, `$50.00`, `$100.00`, etc.).
 */
export function calcularAhorroPorRedondeo(
  params: ParametrosRedondeoBarrido,
): ResultadoBarridoRedondeo {
  const {
    gastos,
    multiploRedondeoCents = 1_000,
    multiplicador = 1,
    incluirMultiplosExactos = false,
    topePorTransaccionCents,
    topeTotalPeriodoCents,
    mesFiltro,
  } = params;

  assertCents(multiploRedondeoCents);
  if (multiploRedondeoCents < 100) {
    throw new MoneyError(
      'El múltiplo de redondeo debe ser de al menos 100 centavos ($1.00)',
    );
  }
  if (!Number.isInteger(multiplicador) || multiplicador < 1 || multiplicador > 10) {
    throw new MoneyError('El multiplicador de redondeo debe ser un entero entre 1 y 10');
  }
  if (topePorTransaccionCents !== undefined) {
    validarMontoNoNegativo(topePorTransaccionCents, 'El tope por transacción');
  }
  if (topeTotalPeriodoCents !== undefined) {
    validarMontoNoNegativo(topeTotalPeriodoCents, 'El tope total de periodo');
  }
  if (mesFiltro !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(mesFiltro)) {
    throw new DateError(`MonthKey inválido para filtro de redondeo: "${mesFiltro}"`);
  }

  let acumuladoTotal = 0;
  let totalOriginal = 0;
  let totalRedondeado = 0;
  let evaluadas = 0;
  let conRedondeo = 0;
  let topeAplicado = false;
  const detalle: DetalleRedondeoTransaccion[] = [];

  for (const gasto of gastos) {
    if (gasto.deletedAt) continue;
    validarMontoNoNegativo(gasto.amountCents, `El gasto ${gasto.id}`);
    if (mesFiltro !== undefined) {
      if (gasto.occurredAt === undefined) {
        throw new DateError(
          `Se requiere occurredAt con offset para filtrar el gasto ${gasto.id}`,
        );
      }
      if (monthKeyOf(gasto.occurredAt) !== mesFiltro) continue;
    } else if (gasto.occurredAt !== undefined) {
      monthKeyOf(gasto.occurredAt);
    }

    if (gasto.amountCents === 0) continue;
    evaluadas += 1;
    totalOriginal += gasto.amountCents;

    const residuo = gasto.amountCents % multiploRedondeoCents;
    const deltaBase =
      residuo === 0
        ? incluirMultiplosExactos
          ? multiploRedondeoCents
          : 0
        : multiploRedondeoCents - residuo;

    let aporteTx = deltaBase * multiplicador;
    if (topePorTransaccionCents !== undefined && aporteTx > topePorTransaccionCents) {
      aporteTx = topePorTransaccionCents;
      topeAplicado = true;
    }

    if (topeTotalPeriodoCents !== undefined) {
      const restanteTope = Math.max(0, topeTotalPeriodoCents - acumuladoTotal);
      if (aporteTx > restanteTope) {
        aporteTx = restanteTope;
        topeAplicado = true;
      }
    }

    const montoRedondeado =
      gasto.amountCents +
      (residuo === 0 && !incluirMultiplosExactos ? 0 : deltaBase);

    if (aporteTx > 0) {
      conRedondeo += 1;
      acumuladoTotal += aporteTx;
    }
    totalRedondeado += montoRedondeado;

    detalle.push({
      gastoId: gasto.id,
      amountCents: gasto.amountCents,
      montoRedondeadoCents: montoRedondeado,
      aporteRedondeoCents: aporteTx,
    });
  }

  return {
    multiploRedondeoCents,
    multiplicador,
    transaccionesEvaluadasCount: evaluadas,
    transaccionesConRedondeoCount: conRedondeo,
    totalGastoOriginalCents: totalOriginal,
    totalRedondeadoCents: totalRedondeado,
    totalRedondeoCents: acumuladoTotal,
    topeAplicado,
    detallePorTransaccion: detalle,
  };
}

/**
 * Extrae el flujo mensual y anual recuperable desde un reporte emitido por
 * `SubscriptionAuditEngine`, preservando la deduplicación de hallazgos solapados.
 */
export function extraerAhorroRedirigidoDeAuditoria(
  reporte: ReporteAuditoriaSuscripciones,
  opciones: OpcionesExtraccionAuditoria = {},
): ResultadoAhorroRedirigido {
  const {
    tiposIncluidos,
    hallazgoIdsSeleccionados,
    incluirMicroFugas = true,
  } = opciones;

  const setTipos = tiposIncluidos ? new Set(tiposIncluidos) : null;
  const setIds = hallazgoIdsSeleccionados
    ? new Set(hallazgoIdsSeleccionados)
    : null;

  const filtrados: HallazgoAuditoriaSuscripcion[] = [];
  for (const h of reporte.hallazgos) {
    if (!incluirMicroFugas && h.tipo === 'micro_fuga') continue;
    if (setTipos !== null && !setTipos.has(h.tipo)) continue;
    if (setIds !== null && !setIds.has(h.id)) continue;
    filtrados.push(h);
  }

  const usarModoSubconjunto = setIds !== null || setTipos !== null;
  const suscripcionesYaContadas = new Set<string>();

  let zombiCents = 0;
  let duplicadaCents = 0;
  let priceCreepCents = 0;
  let microFugaCents = 0;
  let totalMensual = 0;
  let totalAnual = 0;
  const idsAplicados: string[] = [];

  for (const h of filtrados) {
    let mensual = h.ahorroMensualNetoCents;
    let anual = h.ahorroAnualNetoCents;

    if (usarModoSubconjunto) {
      if (h.suscripcionId !== undefined && suscripcionesYaContadas.has(h.suscripcionId)) {
        mensual = 0;
        anual = 0;
      } else {
        mensual = h.ahorroMensualBrutoCents;
        anual = h.ahorroAnualBrutoCents;
      }
    }

    if (h.suscripcionId !== undefined && mensual > 0) {
      suscripcionesYaContadas.add(h.suscripcionId);
    }

    if (mensual > 0 || anual > 0) {
      idsAplicados.push(h.id);
      totalMensual += mensual;
      totalAnual += anual;
      if (h.tipo === 'zombi') zombiCents += mensual;
      else if (h.tipo === 'duplicada') duplicadaCents += mensual;
      else if (h.tipo === 'price_creep') priceCreepCents += mensual;
      else microFugaCents += mensual;
    }
  }

  return {
    ahorroMensualRedirigidoCents: totalMensual,
    ahorroAnualRedirigidoCents: totalAnual,
    hallazgosAplicadosCount: idsAplicados.length,
    hallazgoIdsAplicados: idsAplicados,
    desgloseMensualPorTipo: {
      zombiCents,
      duplicadaCents,
      priceCreepCents,
      microFugaCents,
    },
  };
}

/**
 * Construye el pool neto barrible a metas integrando excedente presupuestario,
 * redondeo de gastos y ahorros redirigidos de suscripciones, descontando la
 * reserva mínima de liquidez.
 */
export function construirPoolBarridoCero(
  params: ParametrosPoolBarridoCero,
): PoolBarridoCero {
  const {
    excedentePresupuestarioCents,
    flujoLibre,
    ahorroRedondeoCents,
    configRedondeo,
    ahorroRedirigidoManualCents = 0,
    auditoriaSuscripciones,
    opcionesAuditoria,
    reservaSeguridadCents = 0,
  } = params;

  if (excedentePresupuestarioCents !== undefined && flujoLibre !== undefined) {
    throw new MoneyError(
      'Especifique excedentePresupuestarioCents o flujoLibre, no ambos simultáneamente',
    );
  }
  if (ahorroRedondeoCents !== undefined && configRedondeo !== undefined) {
    throw new MoneyError(
      'Especifique ahorroRedondeoCents o configRedondeo, no ambos simultáneamente',
    );
  }

  let excedenteFinal = 0;
  if (excedentePresupuestarioCents !== undefined) {
    validarMontoNoNegativo(excedentePresupuestarioCents, 'El excedente presupuestario');
    excedenteFinal = excedentePresupuestarioCents;
  } else if (flujoLibre !== undefined) {
    validarMontoNoNegativo(flujoLibre.ingresoNetoCents, 'El ingreso neto');
    validarMontoNoNegativo(flujoLibre.gastoTotalCents, 'El gasto total');
    const deuda = flujoLibre.servicioDeudaCents ?? 0;
    validarMontoNoNegativo(deuda, 'El servicio de deuda');
    excedenteFinal = Math.max(
      0,
      flujoLibre.ingresoNetoCents - flujoLibre.gastoTotalCents - deuda,
    );
  }

  let resultadoRedondeo: ResultadoBarridoRedondeo | null = null;
  let redondeoFinal = 0;
  if (ahorroRedondeoCents !== undefined) {
    validarMontoNoNegativo(ahorroRedondeoCents, 'El ahorro por redondeo');
    redondeoFinal = ahorroRedondeoCents;
  } else if (configRedondeo !== undefined) {
    resultadoRedondeo = calcularAhorroPorRedondeo(configRedondeo);
    redondeoFinal = resultadoRedondeo.totalRedondeoCents;
  }

  validarMontoNoNegativo(ahorroRedirigidoManualCents, 'El ahorro redirigido manual');
  validarMontoNoNegativo(reservaSeguridadCents, 'La reserva de seguridad');

  const desgloseAuditoria = auditoriaSuscripciones
    ? extraerAhorroRedirigidoDeAuditoria(auditoriaSuscripciones, opcionesAuditoria)
    : null;

  const redirigidoAuditoriaMensual =
    desgloseAuditoria?.ahorroMensualRedirigidoCents ?? 0;
  const redirigidoAuditoriaAnual =
    desgloseAuditoria?.ahorroAnualRedirigidoCents ?? 0;

  const ahorroRedirigidoRecurrentesCents = sumCents([
    ahorroRedirigidoManualCents,
    redirigidoAuditoriaMensual,
  ]);
  const ahorroRedirigidoAnualProyectadoCents = sumCents([
    ahorroRedirigidoManualCents * 12,
    redirigidoAuditoriaAnual,
  ]);

  const poolBrutoCents = sumCents([
    excedenteFinal,
    redondeoFinal,
    ahorroRedirigidoRecurrentesCents,
  ]);

  const reservaRetenidaCents = Math.min(poolBrutoCents, reservaSeguridadCents);
  const poolDisponibleParaBarridoCents = poolBrutoCents - reservaRetenidaCents;

  return {
    excedentePresupuestarioCents: excedenteFinal,
    ahorroPorRedondeoCents: redondeoFinal,
    ahorroRedirigidoRecurrentesCents,
    ahorroRedirigidoAnualProyectadoCents,
    poolBrutoCents,
    reservaRetenidaCents,
    poolDisponibleParaBarridoCents,
    desgloseAuditoriaAplicado: desgloseAuditoria,
    resultadoRedondeo,
  };
}

function esPoolConstruido(
  pool: PoolBarridoCero | ParametrosPoolBarridoCero,
): pool is PoolBarridoCero {
  return 'poolDisponibleParaBarridoCents' in pool;
}

function distribuirIterativoConPesos(
  montoTotalCents: number,
  metasOrdenadas: readonly MetaBarridoInput[],
  obtenerPeso: (meta: MetaBarridoInput) => number,
): ReadonlyMap<string, number> {
  const asignadoPorId = new Map<string, number>();
  const faltantePorId = new Map<string, number>();
  for (const m of metasOrdenadas) {
    asignadoPorId.set(m.id, 0);
    faltantePorId.set(m.id, Math.max(0, m.objetivoCents - m.actualCents));
  }

  let restante = montoTotalCents;

  while (restante > 0) {
    const candidatas = metasOrdenadas.filter(
      (m) => (faltantePorId.get(m.id) ?? 0) > 0 && obtenerPeso(m) > 0,
    );
    if (candidatas.length === 0) break;

    const pesos = candidatas.map((m) => obtenerPeso(m));
    const porciones = allocateCents(restante, pesos);

    let progreso = false;
    for (let i = 0; i < candidatas.length; i += 1) {
      const meta = candidatas[i]!;
      const porcion = porciones[i]!;
      const faltante = faltantePorId.get(meta.id) ?? 0;
      const efectivo = Math.min(porcion, faltante);

      if (efectivo > 0) {
        asignadoPorId.set(meta.id, (asignadoPorId.get(meta.id) ?? 0) + efectivo);
        faltantePorId.set(meta.id, faltante - efectivo);
        restante -= efectivo;
        progreso = true;
      }
    }

    if (!progreso) break;
  }

  return asignadoPorId;
}

function asignarCascadaUrgencia(
  montoTotalCents: number,
  metasOrdenadas: readonly MetaBarridoInput[],
): ReadonlyMap<string, number> {
  const asignadoPorId = new Map<string, number>();
  const faltantePorId = new Map<string, number>();

  for (const m of metasOrdenadas) {
    asignadoPorId.set(m.id, 0);
    faltantePorId.set(m.id, Math.max(0, m.objetivoCents - m.actualCents));
  }

  let restante = montoTotalCents;

  // Pasada 1: respeta cuotaMaximaPeriodoCents si se definió para repartir antes de saturar
  for (const m of metasOrdenadas) {
    if (restante === 0) break;
    const faltante = faltantePorId.get(m.id) ?? 0;
    if (faltante === 0) continue;

    const topePeriodo = m.cuotaMaximaPeriodoCents ?? faltante;
    const abono = Math.min(restante, faltante, topePeriodo);
    if (abono > 0) {
      asignadoPorId.set(m.id, abono);
      faltantePorId.set(m.id, faltante - abono);
      restante -= abono;
    }
  }

  // Pasada 2 (base cero): cualquier remanente se barre en cascada al resto de metas abiertas
  for (const m of metasOrdenadas) {
    if (restante === 0) break;
    const faltante = faltantePorId.get(m.id) ?? 0;
    if (faltante === 0) continue;

    const abono = Math.min(restante, faltante);
    if (abono > 0) {
      asignadoPorId.set(m.id, (asignadoPorId.get(m.id) ?? 0) + abono);
      faltantePorId.set(m.id, faltante - abono);
      restante -= abono;
    }
  }

  return asignadoPorId;
}

function asignarPorcentajesFijosBps(
  montoTotalCents: number,
  metasOrdenadas: readonly MetaBarridoInput[],
  exigirSuma100Porc: boolean,
): ReadonlyMap<string, number> {
  const incompletas = metasOrdenadas.filter((m) => m.actualCents < m.objetivoCents);
  if (incompletas.length > 0) {
    const sumaPorc = incompletas.reduce(
      (acc, m) => acc + (m.porcentajeObjetivoBps ?? 0),
      0,
    );
    if (exigirSuma100Porc && sumaPorc !== 10_000) {
      throw new MoneyError(
        `Los porcentajes objetivo de metas activas deben sumar 10,000 bps (100.00%), suman ${sumaPorc}`,
      );
    }
    if (sumaPorc <= 0 && montoTotalCents > 0) {
      throw new MoneyError(
        'La suma de porcentajes objetivo en bps debe ser mayor a cero',
      );
    }
  }

  return distribuirIterativoConPesos(
    montoTotalCents,
    metasOrdenadas,
    (m) => m.porcentajeObjetivoBps ?? 0,
  );
}

/**
 * Ejecuta el barrido base cero determinista del pool disponible hacia las metas
 * de ahorro activas, calculando el avance porcentual en `bps` y la aceleración
 * en meses lograda por los ahorros redirigidos recurrentes.
 */
export function ejecutarBarridoAhorro(
  params: ParametrosBarridoAhorro,
): ResultadoBarridoAhorro {
  const {
    pool: poolInput,
    metas,
    estrategia = 'cascada_urgencia',
    exigirSuma100Porc = true,
  } = params;

  const pool = esPoolConstruido(poolInput)
    ? poolInput
    : construirPoolBarridoCero(poolInput);

  const idsVistos = new Set<string>();
  for (const m of metas) {
    if (idsVistos.has(m.id)) {
      throw new MoneyError(`Id de meta duplicado en barrido: "${m.id}"`);
    }
    idsVistos.add(m.id);
    validarMeta(m);
  }

  // Orden canónico independiente de la permutación de entrada
  const metasOrdenadas = [...metas].sort(compararMetasDeterminista);
  const disponible = pool.poolDisponibleParaBarridoCents;

  let mapaAsignado = new Map<string, number>();

  if (disponible > 0 && metasOrdenadas.length > 0) {
    if (estrategia === 'cascada_urgencia') {
      mapaAsignado = new Map(asignarCascadaUrgencia(disponible, metasOrdenadas));
    } else if (estrategia === 'porcentaje_fijo_bps') {
      mapaAsignado = new Map(
        asignarPorcentajesFijosBps(disponible, metasOrdenadas, exigirSuma100Porc),
      );
    } else {
      const usaPesosPersonalizados = metasOrdenadas.some(
        (m) => m.pesoAsignacion !== undefined,
      );
      if (usaPesosPersonalizados) {
        mapaAsignado = new Map(
          distribuirIterativoConPesos(
            disponible,
            metasOrdenadas,
            (m) => m.pesoAsignacion ?? PESOS_PRIORIDAD[m.prioridad],
          ),
        );
      } else {
        const items: ItemMetaParaAsignacion[] = metasOrdenadas.map((m) => ({
          id: m.id,
          nombre: m.nombre,
          prioridad: m.prioridad,
          objetivoCents: m.objetivoCents,
          actualCents: m.actualCents,
          ...(m.cuotaMinimaSugeridaCents !== undefined
            ? { cuotaMinimaSugeridaCents: m.cuotaMinimaSugeridaCents }
            : {}),
        }));
        const plan = optimizarDistribucionExcedente({
          excedenteDisponibleCents: disponible,
          metas: items,
        });
        for (const asig of plan.asignaciones) {
          mapaAsignado.set(asig.id, asig.aporteAsignadoCents);
        }
      }
    }
  }

  const totalDistribuidoCents = sumCents(
    metas.map((m) => mapaAsignado.get(m.id) ?? 0),
  );
  const excedenteNoAsignadoCents = disponible - totalDistribuidoCents;

  // Repartir el flujo recurrente mensual extra entre las metas abiertas en proporción a lo asignado
  const flujoRecurrenteExtraTotal =
    pool.ahorroRedirigidoRecurrentesCents + pool.ahorroPorRedondeoCents;
  const extrasMensualesPorId = new Map<string, number>();
  const metasAbiertasPost = metasOrdenadas.filter(
    (m) => m.actualCents + (mapaAsignado.get(m.id) ?? 0) < m.objetivoCents,
  );

  if (flujoRecurrenteExtraTotal > 0 && metasAbiertasPost.length > 0) {
    const pesosExtra = metasAbiertasPost.map((m) => {
      const asig = mapaAsignado.get(m.id) ?? 0;
      return asig > 0 ? asig : PESOS_PRIORIDAD[m.prioridad];
    });
    const porcionesExtra = allocateCents(flujoRecurrenteExtraTotal, pesosExtra);
    metasAbiertasPost.forEach((m, idx) => {
      extrasMensualesPorId.set(m.id, porcionesExtra[idx] ?? 0);
    });
  }

  let maximoMesesAcelerados = 0;

  const asignaciones: AsignacionBarridoMeta[] = metas.map((m) => {
    const aporte = mapaAsignado.get(m.id) ?? 0;
    const nuevoActual = m.actualCents + aporte;
    const faltantePrevio = Math.max(0, m.objetivoCents - m.actualCents);
    const faltanteNuevo = Math.max(0, m.objetivoCents - nuevoActual);
    const yaCompleta = m.actualCents >= m.objetivoCents;
    const metaCompletada = nuevoActual >= m.objetivoCents;
    const completadaEnEsteBarrido = !yaCompleta && metaCompletada;

    const progresoPrevioBps = calcularProgresoBps(m.actualCents, m.objetivoCents);
    const progresoNuevoBps = calcularProgresoBps(nuevoActual, m.objetivoCents);
    const avanceProgresoBps = Math.max(0, progresoNuevoBps - progresoPrevioBps);

    const aporteBase = m.aporteMensualBaseCents ?? 0;
    const extraMensual = extrasMensualesPorId.get(m.id) ?? 0;
    const mesesSin = calcularMesesRestantes(faltantePrevio, aporteBase);
    const mesesCon = calcularMesesRestantes(faltanteNuevo, aporteBase + extraMensual);
    const mesesAcelerados =
      mesesSin !== null && mesesCon !== null
        ? Math.max(0, mesesSin - mesesCon)
        : null;

    if (mesesAcelerados !== null && mesesAcelerados > maximoMesesAcelerados) {
      maximoMesesAcelerados = mesesAcelerados;
    }

    return {
      id: m.id,
      nombre: m.nombre,
      prioridad: m.prioridad,
      objetivoCents: m.objetivoCents,
      actualPrevioCents: m.actualCents,
      aporteAsignadoCents: aporte,
      nuevoActualCents: nuevoActual,
      faltanteRestanteCents: faltanteNuevo,
      metaCompletada,
      completadaEnEsteBarrido,
      progresoPrevioBps,
      progresoNuevoBps,
      avanceProgresoBps,
      aporteMensualBaseCents: aporteBase,
      aporteMensualRecurrenteExtraCents: extraMensual,
      mesesRestantesSinBarrido: mesesSin,
      mesesRestantesConBarrido: mesesCon,
      mesesAcelerados,
    };
  });

  const metasCompletadasPreviasCount = metas.filter(
    (m) => m.actualCents >= m.objetivoCents,
  ).length;
  const metasCompletadasPostBarridoCount = asignaciones.filter(
    (a) => a.metaCompletada,
  ).length;
  const nuevasMetasCompletadasCount =
    metasCompletadasPostBarridoCount - metasCompletadasPreviasCount;

  const todasCompletas = metas.every(
    (m) => m.actualCents + (mapaAsignado.get(m.id) ?? 0) >= m.objetivoCents,
  );
  const invarianteCeroResiduosValido =
    totalDistribuidoCents + excedenteNoAsignadoCents === disponible &&
    (excedenteNoAsignadoCents === 0 || todasCompletas);

  return {
    estrategia,
    pool,
    asignaciones,
    totalDistribuidoCents,
    excedenteNoAsignadoCents,
    metasCompletadasPreviasCount,
    metasCompletadasPostBarridoCount,
    nuevasMetasCompletadasCount,
    invarianteCeroResiduosValido,
    maximoMesesAcelerados,
  };
}

/**
 * Simula múltiples meses consecutivos de barrido base cero con rollover
 * automático conforme se liquidan metas prioritarias.
 */
export function simularBarridoMultiPeriodo(
  params: ParametrosSimulacionMultiPeriodo,
): SimulacionBarridoMultiPeriodo {
  const {
    metas,
    meses,
    estrategia = 'cascada_urgencia',
    excedenteMensualCents = 0,
    ahorroRedondeoMensualCents = 0,
    auditoriaSuscripciones,
    opcionesAuditoria,
    reservaSeguridadMensualCents = 0,
    exigirSuma100Porc = true,
  } = params;

  if (!Number.isInteger(meses) || meses < 1 || meses > MAX_MESES_SIMULACION) {
    throw new MoneyError(
      `El horizonte de simulación debe ser un entero entre 1 y ${MAX_MESES_SIMULACION}`,
    );
  }
  validarMontoNoNegativo(excedenteMensualCents, 'El excedente mensual');
  validarMontoNoNegativo(ahorroRedondeoMensualCents, 'El redondeo mensual');
  validarMontoNoNegativo(reservaSeguridadMensualCents, 'La reserva mensual');

  for (const m of metas) {
    validarMeta(m);
  }

  let estadoActual: MetaBarridoInput[] = metas.map((m) => ({ ...m }));
  let totalBase = 0;
  let totalBarrido = 0;
  let totalSaturacion = 0;
  let mesesHastaTodasCompletas: number | null =
    metas.length > 0 && metas.every((m) => m.actualCents >= m.objetivoCents)
      ? 0
      : null;

  const trayectoria: SnapshotMesBarrido[] = [];

  for (let mes = 1; mes <= meses; mes += 1) {
    // 1. Aplicar aporte base mensual de cada meta sin exceder objetivo
    estadoActual = estadoActual.map((m) => {
      const base = m.aporteMensualBaseCents ?? 0;
      const faltante = Math.max(0, m.objetivoCents - m.actualCents);
      const abonoBase = Math.min(base, faltante);
      totalBase += abonoBase;
      return {
        ...m,
        actualCents: m.actualCents + abonoBase,
      };
    });

    // 2. Ejecutar barrido base cero con el pool mensual
    const poolMes = construirPoolBarridoCero({
      excedentePresupuestarioCents: excedenteMensualCents,
      ahorroRedondeoCents: ahorroRedondeoMensualCents,
      auditoriaSuscripciones,
      opcionesAuditoria,
      reservaSeguridadCents: reservaSeguridadMensualCents,
    });

    // En modo porcentaje fijo multi-mes, si quedan metas abiertas con porcentaje < 10_000 tras completar otras,
    // normalizamos dinámicamente solo si no todas están completas cuando exigirSuma100Porc era para el mes 1.
    const usarExigencia100 = mes === 1 && exigirSuma100Porc;
    const resMes = ejecutarBarridoAhorro({
      pool: poolMes,
      metas: estadoActual,
      estrategia,
      exigirSuma100Porc: usarExigencia100,
    });

    totalBarrido += resMes.totalDistribuidoCents;
    totalSaturacion += resMes.excedenteNoAsignadoCents;

    const asignacionesMapa: Record<string, number> = {};
    const nuevosSaldos = new Map(
      resMes.asignaciones.map((a) => {
        asignacionesMapa[a.id] = a.aporteAsignadoCents;
        return [a.id, a.nuevoActualCents];
      }),
    );

    estadoActual = estadoActual.map((m) => ({
      ...m,
      actualCents: nuevosSaldos.get(m.id) ?? m.actualCents,
    }));

    if (
      mesesHastaTodasCompletas === null &&
      estadoActual.length > 0 &&
      estadoActual.every((m) => m.actualCents >= m.objetivoCents)
    ) {
      mesesHastaTodasCompletas = mes;
    }

    trayectoria.push({
      mesNumero: mes,
      poolDisponibleCents: poolMes.poolDisponibleParaBarridoCents,
      totalAsignadoMetasCents: resMes.totalDistribuidoCents,
      excedenteSaturacionCents: resMes.excedenteNoAsignadoCents,
      metasCompletadasAcumuladasCount: resMes.metasCompletadasPostBarridoCount,
      asignacionesPorMetaId: asignacionesMapa,
    });
  }

  // Construir estado final consolidado frente al saldo inicial original
  const saldosFinalesPorId = new Map(
    estadoActual.map((m) => [m.id, m.actualCents]),
  );
  const estadoFinalMetas: AsignacionBarridoMeta[] = metas.map((m) => {
    const finalCents = saldosFinalesPorId.get(m.id) ?? m.actualCents;
    const faltante = Math.max(0, m.objetivoCents - finalCents);
    const prevBps = calcularProgresoBps(m.actualCents, m.objetivoCents);
    const nuevoBps = calcularProgresoBps(finalCents, m.objetivoCents);
    const yaCompleta = m.actualCents >= m.objetivoCents;
    const completaFinal = finalCents >= m.objetivoCents;
    return {
      id: m.id,
      nombre: m.nombre,
      prioridad: m.prioridad,
      objetivoCents: m.objetivoCents,
      actualPrevioCents: m.actualCents,
      aporteAsignadoCents: finalCents - m.actualCents,
      nuevoActualCents: finalCents,
      faltanteRestanteCents: faltante,
      metaCompletada: completaFinal,
      completadaEnEsteBarrido: !yaCompleta && completaFinal,
      progresoPrevioBps: prevBps,
      progresoNuevoBps: nuevoBps,
      avanceProgresoBps: Math.max(0, nuevoBps - prevBps),
      aporteMensualBaseCents: m.aporteMensualBaseCents ?? 0,
      aporteMensualRecurrenteExtraCents: 0,
      mesesRestantesSinBarrido: calcularMesesRestantes(
        Math.max(0, m.objetivoCents - m.actualCents),
        m.aporteMensualBaseCents ?? 0,
      ),
      mesesRestantesConBarrido: calcularMesesRestantes(
        faltante,
        m.aporteMensualBaseCents ?? 0,
      ),
      mesesAcelerados: null,
    };
  });

  return {
    mesesSimulados: meses,
    estrategia,
    totalAportadoBaseCents: totalBase,
    totalBarridoDistribuidoCents: totalBarrido,
    totalExcedenteSaturacionCents: totalSaturacion,
    mesesHastaTodasCompletas,
    estadoFinalMetas,
    trayectoriaMensual: trayectoria,
  };
}

/**
 * Proyecta en `BigInt` el impacto anualizado (12 meses) de un monto mensual de barrido.
 */
export function anualizarFlujoBarridoCents(montoMensualCents: number): number {
  validarMontoNoNegativo(montoMensualCents, 'El monto mensual de barrido');
  const anual = Number(BigInt(montoMensualCents) * MESES_POR_ANIO);
  if (!Number.isSafeInteger(anual)) {
    throw new MoneyError('El monto anualizado de barrido excede el máximo seguro');
  }
  return anual;
}

/**
 * Fachada cohesiva del motor de barrido base cero de ahorro.
 */
export const SavingsSweepEngine = {
  calcularRedondeo: calcularAhorroPorRedondeo,
  extraerAhorroAuditoria: extraerAhorroRedirigidoDeAuditoria,
  construirPool: construirPoolBarridoCero,
  ejecutarBarrido: ejecutarBarridoAhorro,
  simularMultiPeriodo: simularBarridoMultiPeriodo,
  anualizarFlujo: anualizarFlujoBarridoCents,
} as const;
