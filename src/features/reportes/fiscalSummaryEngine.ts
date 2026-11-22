/**
 * Motor de resumen fiscal, desglose de IVA y control de topes de deducibilidad.
 *
 * Opera estrictamente con aritmética entera en centavos y puntos básicos (`bps`,
 * donde `10_000 bps = 100.00%`) mediante `BigInt`, garantizando conservación exacta
 * de centavos (`subtotalCents + ivaCents === totalBrutoCents`) sin errores de
 * punto flotante ni llamadas a `Math.round` (BUG-001).
 */

import { DateError, monthKeyOf, type MonthKey } from '@/shared/lib/date';
import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

const BPS_CIEN_PORCIENTO = 10_000n;
const CIEN_PORCIENTO = 100n;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Tasa general de IVA en México (16.00%). */
export const TASA_IVA_GENERAL_BPS = 1_600;
/** Tasa reducida de IVA en región fronteriza (8.00%). */
export const TASA_IVA_FRONTERA_BPS = 800;
/** Tasa exenta o tasa cero de IVA (0.00%). */
export const TASA_IVA_EXENTO_BPS = 0;

export interface DesgloseImpuestos {
  readonly totalBrutoCents: number;
  readonly subtotalCents: number;
  readonly ivaCents: number;
  readonly tasaIvaBps: number;
}

export interface GastoFiscalInput {
  readonly id?: string | undefined;
  readonly amountCents: number;
  readonly categoryId: string;
  /** ISO 8601 con offset explícito; requerido al filtrar por `mes` (BUG-002). */
  readonly occurredAt?: string | undefined;
  readonly deletedAt?: string | undefined;
  /** Sobrescribe la tasa de IVA en `bps` para este gasto puntual (`0..10_000`). */
  readonly tasaIvaBps?: number | undefined;
}

export interface ReglaDeducibilidadCategoria {
  readonly categoryId: string;
  /** Nombre legible opcional para mostrar en el desglose por categoría. */
  readonly nombre?: string | undefined;
  readonly deducible: boolean;
  /**
   * Porcentaje entero del subtotal que es deducible (`0..100`).
   * Por defecto `100` cuando `deducible` es `true`, o `0` cuando es `false`.
   */
  readonly porcentajeDeducible?: number | undefined;
  /**
   * Tope máximo deducible en centavos enteros para la categoría en el periodo.
   * Si se omite, no se aplica tope mensual.
   */
  readonly topeMensualDeducibleCents?: number | undefined;
  /**
   * Tasa de IVA aplicable a los gastos de esta categoría en `bps` (`0..10_000`).
   * Si se omite, utiliza `tasaIvaDefaultBps`.
   */
  readonly tasaIvaBps?: number | undefined;
}

export interface ParametrosResumenFiscal {
  readonly gastos: readonly GastoFiscalInput[];
  /** Reglas de deducibilidad por `categoryId` (lista o mapa). */
  readonly reglas:
    | readonly ReglaDeducibilidadCategoria[]
    | ReadonlyMap<string, ReglaDeducibilidadCategoria>;
  /** Tasa marginal de ISR en `bps` (`0..10_000`, ej. `3_000` = 30%). Por defecto `0`. */
  readonly tasaIsrBps?: number | undefined;
  /** Tasa de IVA por defecto en `bps` (`0..10_000`). Por defecto `1_600` (16%). */
  readonly tasaIvaDefaultBps?: number | undefined;
  /** Mes local `YYYY-MM` opcional para filtrar los gastos del periodo. */
  readonly mes?: MonthKey | undefined;
}

export interface ResumenFiscalCategoria {
  readonly categoryId: string;
  readonly nombre: string;
  readonly cantidadGastos: number;
  readonly deducible: boolean;
  readonly porcentajeDeducibleAplicado: number;
  readonly topeMensualDeducibleCents: number | null;
  readonly topeAplicado: boolean;
  readonly remanenteTopeCents: number | null;
  readonly totalBrutoCents: number;
  readonly subtotalCents: number;
  readonly ivaCents: number;
  readonly deducibleAntesDeTopeCents: number;
  readonly deducibleCents: number;
  readonly excedenteTopeCents: number;
  readonly noDeducibleCents: number;
  readonly ivaAcreditableCents: number;
  readonly ivaNoAcreditableCents: number;
  readonly escudoFiscalIsrCents: number;
}

export interface ResumenFiscalPeriodo {
  readonly mes: MonthKey | null;
  readonly cantidadGastosEvaluados: number;
  readonly tasaIsrBps: number;
  readonly tasaIvaDefaultBps: number;
  readonly totalGastoBrutoCents: number;
  readonly totalSubtotalCents: number;
  readonly totalIvaCents: number;
  readonly totalDeducibleCents: number;
  readonly totalNoDeducibleCents: number;
  readonly totalExcedenteTopesCents: number;
  readonly ivaAcreditableCents: number;
  readonly ivaNoAcreditableCents: number;
  readonly escudoFiscalIsrCents: number;
  readonly beneficioFiscalTotalCents: number;
  readonly costoNetoPostFiscalCents: number;
  readonly tasaEfectivaRecuperacionBps: number;
  readonly categoriasConTopeAplicado: readonly string[];
  readonly desglosePorCategoria: readonly ResumenFiscalCategoria[];
}

/**
 * División entera con redondeo half-up (`>= 0.5` sube) mediante `BigInt`,
 * evitando punto flotante y `Math.round`.
 */
function dividirHalfUp(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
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

function validarTasaBps(tasaBps: number, etiqueta: string): void {
  if (!Number.isSafeInteger(tasaBps) || tasaBps < 0 || tasaBps > 10_000) {
    throw new MoneyError(
      `${etiqueta} en puntos básicos debe ser un entero entre 0 y 10000`,
    );
  }
}

function validarPorcentajeDeducible(porcentaje: number): void {
  if (!Number.isSafeInteger(porcentaje) || porcentaje < 0 || porcentaje > 100) {
    throw new MoneyError(
      'El porcentaje deducible debe ser un entero entre 0 y 100',
    );
  }
}

function normalizarReglas(
  reglas:
    | readonly ReglaDeducibilidadCategoria[]
    | ReadonlyMap<string, ReglaDeducibilidadCategoria>,
): Map<string, ReglaDeducibilidadCategoria> {
  const mapa = new Map<string, ReglaDeducibilidadCategoria>();
  const entradas: readonly [string | null, ReglaDeducibilidadCategoria][] =
    reglas instanceof Map
      ? [...reglas.entries()]
      : (reglas as readonly ReglaDeducibilidadCategoria[]).map((r) => [null, r]);

  for (const [claveMapa, regla] of entradas) {
    const categoryId = regla.categoryId.trim();
    if (categoryId === '') {
      throw new Error('Cada regla fiscal requiere un categoryId no vacío');
    }
    if (claveMapa !== null && claveMapa.trim() !== categoryId) {
      throw new Error(
        `La clave de regla "${claveMapa}" no coincide con categoryId "${categoryId}"`,
      );
    }
    if (mapa.has(categoryId)) {
      throw new Error(`Regla de deducibilidad duplicada para categoría "${categoryId}"`);
    }

    if (regla.porcentajeDeducible !== undefined) {
      validarPorcentajeDeducible(regla.porcentajeDeducible);
    }
    if (regla.topeMensualDeducibleCents !== undefined) {
      validarMontoNoNegativo(
        regla.topeMensualDeducibleCents,
        'El tope mensual deducible',
      );
    }
    if (regla.tasaIvaBps !== undefined) {
      validarTasaBps(regla.tasaIvaBps, 'La tasa de IVA de la categoría');
    }

    const nombreLimpio = regla.nombre?.trim();
    mapa.set(categoryId, {
      ...regla,
      categoryId,
      ...(nombreLimpio ? { nombre: nombreLimpio } : {}),
    });
  }

  return mapa;
}

/**
 * Desglosa un monto bruto en centavos en su base gravable (`subtotalCents`) e
 * impuesto (`ivaCents`) utilizando puntos básicos enteros (`bps`, ej. `1_600` = 16%).
 *
 * Garantiza conservación exacta de centavos (`subtotalCents + ivaCents === totalBrutoCents`)
 * mediante aritmética entera `BigInt` con redondeo half-up sobre la base.
 */
export function desglosarImpuestosEnCentavos(
  totalBrutoCents: number,
  tasaIvaBps: number = TASA_IVA_GENERAL_BPS,
): DesgloseImpuestos {
  validarMontoNoNegativo(totalBrutoCents, 'El monto bruto en centavos');
  validarTasaBps(tasaIvaBps, 'La tasa de IVA');

  if (totalBrutoCents === 0 || tasaIvaBps === 0) {
    return {
      totalBrutoCents,
      subtotalCents: totalBrutoCents,
      ivaCents: 0,
      tasaIvaBps,
    };
  }

  const subtotalCents = dividirHalfUp(
    BigInt(totalBrutoCents) * BPS_CIEN_PORCIENTO,
    BPS_CIEN_PORCIENTO + BigInt(tasaIvaBps),
  );
  const ivaCents = totalBrutoCents - subtotalCents;

  return {
    totalBrutoCents,
    subtotalCents,
    ivaCents,
    tasaIvaBps,
  };
}

interface AcumuladoCategoria {
  readonly categoryId: string;
  readonly brutos: number[];
  readonly subtotales: number[];
  readonly ivas: number[];
}

/**
 * Agrega gastos por categoría aplicando reglas configurables de deducibilidad
 * (`deducible`, porcentaje parcial y tope mensual), calculando bases deducibles,
 * IVA acreditable proporcional (LIVA) y estimación del escudo fiscal de ISR.
 */
export function evaluarResumenFiscalPeriodo(
  params: ParametrosResumenFiscal,
): ResumenFiscalPeriodo {
  const {
    gastos,
    reglas,
    tasaIsrBps = 0,
    tasaIvaDefaultBps = TASA_IVA_GENERAL_BPS,
    mes,
  } = params;

  validarTasaBps(tasaIsrBps, 'La tasa de ISR');
  validarTasaBps(tasaIvaDefaultBps, 'La tasa de IVA por defecto');

  if (mes !== undefined && !MONTH_KEY_RE.test(mes)) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }

  const reglasPorCategoria = normalizarReglas(reglas);
  const acumulados = new Map<string, AcumuladoCategoria>();
  let cantidadGastosEvaluados = 0;

  for (const gasto of gastos) {
    if (gasto.deletedAt) continue;

    if (mes !== undefined) {
      if (gasto.occurredAt === undefined) {
        throw new DateError(
          'Cada gasto requiere occurredAt con offset explícito al filtrar por mes',
        );
      }
      if (monthKeyOf(gasto.occurredAt) !== mes) continue;
    }

    const categoryId = gasto.categoryId.trim();
    if (categoryId === '') {
      throw new Error('Cada gasto requiere un categoryId no vacío');
    }

    validarMontoNoNegativo(gasto.amountCents, 'El monto del gasto');
    if (gasto.tasaIvaBps !== undefined) {
      validarTasaBps(gasto.tasaIvaBps, 'La tasa de IVA del gasto');
    }

    const regla = reglasPorCategoria.get(categoryId);
    const tasaAplicadaBps =
      gasto.tasaIvaBps ?? regla?.tasaIvaBps ?? tasaIvaDefaultBps;
    const desglose = desglosarImpuestosEnCentavos(gasto.amountCents, tasaAplicadaBps);

    let bucket = acumulados.get(categoryId);
    if (!bucket) {
      bucket = {
        categoryId,
        brutos: [],
        subtotales: [],
        ivas: [],
      };
      acumulados.set(categoryId, bucket);
    }

    bucket.brutos.push(desglose.totalBrutoCents);
    bucket.subtotales.push(desglose.subtotalCents);
    bucket.ivas.push(desglose.ivaCents);
    cantidadGastosEvaluados += 1;
  }

  const desglosePorCategoria: ResumenFiscalCategoria[] = [];

  for (const bucket of acumulados.values()) {
    const regla = reglasPorCategoria.get(bucket.categoryId);
    const totalBrutoCents = sumCents(bucket.brutos);
    const subtotalCents = sumCents(bucket.subtotales);
    const ivaCents = sumCents(bucket.ivas);

    const deducible = regla?.deducible ?? false;
    const porcentajeDeducibleAplicado = deducible
      ? (regla?.porcentajeDeducible ?? 100)
      : 0;
    const topeMensualDeducibleCents =
      regla?.topeMensualDeducibleCents ?? null;

    let deducibleAntesDeTopeCents = 0;
    let deducibleCents = 0;

    if (deducible && porcentajeDeducibleAplicado > 0) {
      deducibleAntesDeTopeCents =
        porcentajeDeducibleAplicado === 100
          ? subtotalCents
          : dividirHalfUp(
              BigInt(subtotalCents) * BigInt(porcentajeDeducibleAplicado),
              CIEN_PORCIENTO,
            );

      deducibleCents =
        topeMensualDeducibleCents !== null
          ? Math.min(deducibleAntesDeTopeCents, topeMensualDeducibleCents)
          : deducibleAntesDeTopeCents;
    }

    const excedenteTopeCents = deducibleAntesDeTopeCents - deducibleCents;
    const topeAplicado = excedenteTopeCents > 0;
    const remanenteTopeCents =
      topeMensualDeducibleCents !== null
        ? Math.max(0, topeMensualDeducibleCents - deducibleCents)
        : null;
    const noDeducibleCents = subtotalCents - deducibleCents;

    // El IVA acreditable sigue estrictamente la proporción deducible efectiva
    // de la categoría (criterio de acreditamiento proporcional).
    let ivaAcreditableCents = 0;
    if (ivaCents > 0 && deducibleCents > 0 && subtotalCents > 0) {
      ivaAcreditableCents =
        deducibleCents === subtotalCents
          ? ivaCents
          : dividirHalfUp(
              BigInt(ivaCents) * BigInt(deducibleCents),
              BigInt(subtotalCents),
            );
    }
    const ivaNoAcreditableCents = ivaCents - ivaAcreditableCents;

    const escudoFiscalIsrCents =
      deducibleCents > 0 && tasaIsrBps > 0
        ? dividirHalfUp(
            BigInt(deducibleCents) * BigInt(tasaIsrBps),
            BPS_CIEN_PORCIENTO,
          )
        : 0;

    desglosePorCategoria.push({
      categoryId: bucket.categoryId,
      nombre: regla?.nombre ?? bucket.categoryId,
      cantidadGastos: bucket.brutos.length,
      deducible,
      porcentajeDeducibleAplicado,
      topeMensualDeducibleCents,
      topeAplicado,
      remanenteTopeCents,
      totalBrutoCents,
      subtotalCents,
      ivaCents,
      deducibleAntesDeTopeCents,
      deducibleCents,
      excedenteTopeCents,
      noDeducibleCents,
      ivaAcreditableCents,
      ivaNoAcreditableCents,
      escudoFiscalIsrCents,
    });
  }

  desglosePorCategoria.sort((a, b) => {
    if (b.totalBrutoCents !== a.totalBrutoCents) {
      return b.totalBrutoCents - a.totalBrutoCents;
    }
    return a.categoryId.localeCompare(b.categoryId);
  });

  const totalGastoBrutoCents = sumCents(
    desglosePorCategoria.map((c) => c.totalBrutoCents),
  );
  const totalSubtotalCents = sumCents(
    desglosePorCategoria.map((c) => c.subtotalCents),
  );
  const totalIvaCents = sumCents(desglosePorCategoria.map((c) => c.ivaCents));
  const totalDeducibleCents = sumCents(
    desglosePorCategoria.map((c) => c.deducibleCents),
  );
  const totalNoDeducibleCents = sumCents(
    desglosePorCategoria.map((c) => c.noDeducibleCents),
  );
  const totalExcedenteTopesCents = sumCents(
    desglosePorCategoria.map((c) => c.excedenteTopeCents),
  );
  const ivaAcreditableCents = sumCents(
    desglosePorCategoria.map((c) => c.ivaAcreditableCents),
  );
  const ivaNoAcreditableCents = sumCents(
    desglosePorCategoria.map((c) => c.ivaNoAcreditableCents),
  );

  const escudoFiscalIsrCents =
    totalDeducibleCents > 0 && tasaIsrBps > 0
      ? dividirHalfUp(
          BigInt(totalDeducibleCents) * BigInt(tasaIsrBps),
          BPS_CIEN_PORCIENTO,
        )
      : 0;

  const beneficioFiscalTotalCents = sumCents([
    escudoFiscalIsrCents,
    ivaAcreditableCents,
  ]);
  const costoNetoPostFiscalCents =
    totalGastoBrutoCents - beneficioFiscalTotalCents;
  const tasaEfectivaRecuperacionBps =
    totalGastoBrutoCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(beneficioFiscalTotalCents) * BPS_CIEN_PORCIENTO,
          BigInt(totalGastoBrutoCents),
        );

  const categoriasConTopeAplicado = desglosePorCategoria
    .filter((c) => c.topeAplicado)
    .map((c) => c.categoryId);

  return {
    mes: mes ?? null,
    cantidadGastosEvaluados,
    tasaIsrBps,
    tasaIvaDefaultBps,
    totalGastoBrutoCents,
    totalSubtotalCents,
    totalIvaCents,
    totalDeducibleCents,
    totalNoDeducibleCents,
    totalExcedenteTopesCents,
    ivaAcreditableCents,
    ivaNoAcreditableCents,
    escudoFiscalIsrCents,
    beneficioFiscalTotalCents,
    costoNetoPostFiscalCents,
    tasaEfectivaRecuperacionBps,
    categoriasConTopeAplicado,
    desglosePorCategoria,
  };
}
