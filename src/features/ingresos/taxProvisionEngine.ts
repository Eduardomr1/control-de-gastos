/**
 * Motor determinista de provisión fiscal, estimación de ISR (RESICO y tarifa
 * progresiva), desglose/retenciones de IVA y derivación de ingreso neto real.
 *
 * Opera estrictamente en centavos enteros y puntos básicos (`bps`, donde
 * `10_000 bps = 100.00%`) mediante aritmética entera `BigInt`, garantizando
 * conservación exacta de centavos sin punto flotante ni `Math.round` (BUG-001)
 * y agrupamiento en hora local con `monthKeyOf` (BUG-002).
 */

import { DateError, monthKeyOf, type MonthKey } from '@/shared/lib/date';
import {
  allocateCents,
  assertCents,
  MoneyError,
  sumCents,
} from '@/shared/lib/money';

import {
  analizarVolatilidadIngresos,
  type AnalisisVolatilidadIngresos,
  type ParametrosVolatilidadIngresos,
} from './incomeVolatilityEngine';

const BPS_CIEN_PORCIENTO = 10_000n;
const MESES_POR_ANIO = 12n;
const MAX_MESES_PERIODO = 12;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const QUARTER_KEY_RE = /^(\d{4})-Q([1-4])$/;

/** Clave de trimestre en formato `YYYY-Q1`..`YYYY-Q4`. */
export type QuarterKey = string;

/** Tasa general de IVA en México (16.00%). */
export const TASA_IVA_GENERAL_BPS = 1_600;
/** Tasa reducida de IVA en región fronteriza (8.00%). */
export const TASA_IVA_FRONTERA_BPS = 800;
/** Tasa exenta o tasa cero de IVA (0.00%). */
export const TASA_IVA_EXENTO_BPS = 0;

/** Retención de ISR aplicable a RESICO Persona Física por Persona Moral (1.25%, Art. 113-J LISR). */
export const TASA_RETENCION_ISR_RESICO_PM_BPS = 125;
/** Retención de ISR aplicable a honorarios por Persona Moral (10.00%, Art. 106 LISR). */
export const TASA_RETENCION_ISR_HONORARIOS_PM_BPS = 1_000;
/** Límite máximo de ingresos anuales para permanecer en RESICO ($3,500,000.00 MXN). */
export const LIMITE_ANUAL_RESICO_CENTS = 350_000_000;

export type RegimenFiscalIngreso = 'resico' | 'progresivo' | 'tasa_fija' | 'exento';

export type ModoMontoIngresoFiscal = 'bruto_con_iva' | 'subtotal_sin_iva';

export interface TramoResico {
  /** Límite superior inclusivo en centavos enteros (`null` = sin límite). */
  readonly limiteSuperiorCents: number | null;
  /** Tasa plana aplicada sobre el total del ingreso gravable en `bps`. */
  readonly tasaBps: number;
}

export interface TramoIsrProgresivo {
  readonly limiteInferiorCents: number;
  readonly limiteSuperiorCents: number | null;
  readonly cuotaFijaCents: number;
  /** Tasa marginal aplicada sobre el excedente del límite inferior en `bps`. */
  readonly tasaExcedenteBps: number;
}

/**
 * Tabla mensual oficial RESICO Personas Físicas (Art. 113-E LISR), en centavos
 * enteros y `bps`.
 */
export const TABLA_RESICO_MENSUAL_DEFAULT: readonly TramoResico[] = [
  { limiteSuperiorCents: 2_500_000, tasaBps: 100 },
  { limiteSuperiorCents: 5_000_000, tasaBps: 110 },
  { limiteSuperiorCents: 8_333_333, tasaBps: 150 },
  { limiteSuperiorCents: 20_833_333, tasaBps: 200 },
  { limiteSuperiorCents: 350_000_000, tasaBps: 250 },
] as const;

/**
 * Tabla anual oficial RESICO Personas Físicas (Art. 113-E LISR), en centavos
 * enteros y `bps`.
 */
export const TABLA_RESICO_ANUAL_DEFAULT: readonly TramoResico[] = [
  { limiteSuperiorCents: 30_000_000, tasaBps: 100 },
  { limiteSuperiorCents: 60_000_000, tasaBps: 110 },
  { limiteSuperiorCents: 100_000_000, tasaBps: 150 },
  { limiteSuperiorCents: 250_000_000, tasaBps: 200 },
  { limiteSuperiorCents: 350_000_000, tasaBps: 250 },
] as const;

/**
 * Tarifa mensual progresiva de ISR (Art. 96 / Art. 106 LISR), en centavos
 * enteros y `bps`.
 */
export const TABLA_ISR_PROGRESIVO_MENSUAL_DEFAULT: readonly TramoIsrProgresivo[] = [
  {
    limiteInferiorCents: 0,
    limiteSuperiorCents: 74_604,
    cuotaFijaCents: 0,
    tasaExcedenteBps: 192,
  },
  {
    limiteInferiorCents: 74_605,
    limiteSuperiorCents: 633_205,
    cuotaFijaCents: 1_432,
    tasaExcedenteBps: 640,
  },
  {
    limiteInferiorCents: 633_206,
    limiteSuperiorCents: 1_112_801,
    cuotaFijaCents: 37_183,
    tasaExcedenteBps: 1_088,
  },
  {
    limiteInferiorCents: 1_112_802,
    limiteSuperiorCents: 1_293_582,
    cuotaFijaCents: 89_363,
    tasaExcedenteBps: 1_600,
  },
  {
    limiteInferiorCents: 1_293_583,
    limiteSuperiorCents: 1_548_771,
    cuotaFijaCents: 118_288,
    tasaExcedenteBps: 1_792,
  },
  {
    limiteInferiorCents: 1_548_772,
    limiteSuperiorCents: 3_123_649,
    cuotaFijaCents: 164_018,
    tasaExcedenteBps: 2_136,
  },
  {
    limiteInferiorCents: 3_123_650,
    limiteSuperiorCents: 4_923_300,
    cuotaFijaCents: 500_412,
    tasaExcedenteBps: 2_352,
  },
  {
    limiteInferiorCents: 4_923_301,
    limiteSuperiorCents: 9_399_390,
    cuotaFijaCents: 923_689,
    tasaExcedenteBps: 3_000,
  },
  {
    limiteInferiorCents: 9_399_391,
    limiteSuperiorCents: 12_532_520,
    cuotaFijaCents: 2_266_517,
    tasaExcedenteBps: 3_200,
  },
  {
    limiteInferiorCents: 12_532_521,
    limiteSuperiorCents: 37_597_561,
    cuotaFijaCents: 3_269_118,
    tasaExcedenteBps: 3_400,
  },
  {
    limiteInferiorCents: 37_597_562,
    limiteSuperiorCents: null,
    cuotaFijaCents: 11_791_232,
    tasaExcedenteBps: 3_500,
  },
] as const;

export interface IngresoFiscalInput {
  readonly id?: string | undefined;
  readonly amountCents: number;
  readonly fuente?: string | undefined;
  /** ISO 8601 con offset explícito; requerido si se filtra por periodo local (BUG-002). */
  readonly occurredAt?: string | undefined;
  readonly deletedAt?: string | undefined;
  /** Indica si `amountCents` ya incluye IVA (`'bruto_con_iva'`) o es subtotal base (`'subtotal_sin_iva'`). */
  readonly modoMonto?: ModoMontoIngresoFiscal | undefined;
  /** Tasa de IVA aplicable a este ingreso en `bps` (`0..10_000`). */
  readonly tasaIvaBps?: number | undefined;
  /** Si el pagador es Persona Moral que efectúa retenciones de ISR e IVA (2/3 del IVA). */
  readonly aplicaRetencionPersonaMoral?: boolean | undefined;
  /** Sobrescribe la tasa de retención de ISR sobre el subtotal en `bps` (`0..10_000`). */
  readonly tasaRetencionIsrBps?: number | undefined;
  /** Sobrescribe la proporción de IVA retenido sobre el IVA trasladado en `bps` (`0..10_000`). */
  readonly tasaRetencionIvaSobreIvaBps?: number | undefined;
  /** Monto exacto retenido de ISR en centavos (anula cálculo por tasa). */
  readonly isrRetenidoDirectoCents?: number | undefined;
  /** Monto exacto retenido de IVA en centavos (anula cálculo de 2/3 o tasa). */
  readonly ivaRetenidoDirectoCents?: number | undefined;
  /** Si `true`, este ingreso no acumula para la base gravable de ISR (ej. reembolso/donativo exento). */
  readonly exentoIsr?: boolean | undefined;
}

export interface DesgloseIngresoFiscal {
  readonly montoOriginalCents: number;
  readonly modoMonto: ModoMontoIngresoFiscal;
  readonly subtotalCents: number;
  readonly ivaTrasladadoCents: number;
  readonly totalFacturadoCents: number;
  readonly tasaIvaBps: number;
  readonly retencionIsrCents: number;
  readonly retencionIvaCents: number;
  readonly flujoEfectivoRecibidoCents: number;
}

export interface OpcionesDesgloseIngresoFiscal {
  readonly regimen?: RegimenFiscalIngreso | undefined;
  readonly modoMonto?: ModoMontoIngresoFiscal | undefined;
  readonly tasaIvaBps?: number | undefined;
  readonly aplicaRetencionPersonaMoral?: boolean | undefined;
  readonly tasaRetencionIsrBps?: number | undefined;
  readonly tasaRetencionIvaSobreIvaBps?: number | undefined;
  readonly isrRetenidoDirectoCents?: number | undefined;
  readonly ivaRetenidoDirectoCents?: number | undefined;
}

export interface ParametrosCalculoIsr {
  readonly baseGravableCents: number;
  readonly regimen: RegimenFiscalIngreso;
  /** Número de meses del periodo (`1..12`). Por defecto `1`. */
  readonly mesesPeriodo?: number | undefined;
  /** Requerido cuando `regimen === 'tasa_fija'` (`0..10_000 bps`). */
  readonly tasaIsrFijaBps?: number | undefined;
  /** Tabla RESICO mensual personalizada opcional (escalada automáticamente según `mesesPeriodo`). */
  readonly tablaResico?: readonly TramoResico[] | undefined;
  /** Tarifa progresiva mensual personalizada opcional (escalada automáticamente según `mesesPeriodo`). */
  readonly tablaProgresiva?: readonly TramoIsrProgresivo[] | undefined;
}

export interface ResultadoCalculoIsr {
  readonly regimen: RegimenFiscalIngreso;
  readonly mesesPeriodo: number;
  readonly baseGravableCents: number;
  readonly isrCausadoCents: number;
  readonly tasaMarginalBps: number;
  readonly tasaEfectivaIsrBps: number;
  readonly cuotaFijaAplicadaCents: number;
  readonly excedenteLimiteInferiorCents: number;
  readonly impuestoMarginalExcedenteCents: number;
  readonly tramoAplicadoIndice: number;
  readonly limiteInferiorTramoCents: number;
  readonly limiteSuperiorTramoCents: number | null;
  readonly excedeLimiteResico: boolean;
  readonly proyeccionAnualExcedeLimiteResico: boolean;
}

export interface IngresoEvaluadoFiscal {
  readonly id: string | undefined;
  readonly fuente: string;
  readonly occurredAt: string | undefined;
  readonly mes: MonthKey | null;
  readonly exentoIsr: boolean;
  readonly desglose: DesgloseIngresoFiscal;
}

export interface ParametrosEstimacionProvisionFiscal {
  readonly ingresos: readonly IngresoFiscalInput[];
  readonly regimen: RegimenFiscalIngreso;
  /** Filtro opcional por mes local `YYYY-MM` (BUG-002). */
  readonly mes?: MonthKey | undefined;
  /** Número de meses que abarca el periodo evaluado (`1..12`). Por defecto `1`. */
  readonly mesesPeriodo?: number | undefined;
  readonly modoMontoDefault?: ModoMontoIngresoFiscal | undefined;
  readonly tasaIvaDefaultBps?: number | undefined;
  readonly aplicaRetencionPersonaMoralDefault?: boolean | undefined;
  readonly tasaRetencionIsrDefaultBps?: number | undefined;
  readonly tasaRetencionIvaSobreIvaDefaultBps?: number | undefined;
  readonly tasaIsrFijaBps?: number | undefined;
  readonly deduccionesAutorizadasCents?: number | undefined;
  readonly ivaAcreditableCents?: number | undefined;
  readonly tablaResico?: readonly TramoResico[] | undefined;
  readonly tablaProgresiva?: readonly TramoIsrProgresivo[] | undefined;
}

export interface ResultadoProvisionFiscal {
  readonly regimen: RegimenFiscalIngreso;
  readonly mes: MonthKey | null;
  readonly mesesPeriodo: number;
  readonly cantidadIngresosEvaluados: number;
  readonly ingresoSubtotalTotalCents: number;
  readonly ingresoGravableIsrBrutoCents: number;
  readonly ingresosExentosIsrCents: number;
  readonly deduccionesAutorizadasCents: number;
  readonly deduccionesAplicadasIsrCents: number;
  readonly deduccionesIgnoradasResicoCents: number;
  readonly baseGravableIsrCents: number;
  readonly ivaTrasladadoTotalCents: number;
  readonly ivaAcreditableCents: number;
  readonly totalFacturadoCents: number;
  readonly isrRetenidoTotalCents: number;
  readonly ivaRetenidoTotalCents: number;
  readonly retencionTotalCents: number;
  readonly flujoEfectivoRecibidoCents: number;
  readonly calculoIsr: ResultadoCalculoIsr;
  readonly isrCausadoCents: number;
  readonly isrNetoPorPagarCents: number;
  readonly saldoAFavorIsrCents: number;
  readonly ivaNetoPorPagarCents: number;
  readonly saldoAFavorIvaCents: number;
  readonly provisionTotalPorPagarCents: number;
  readonly ingresoNetoDisponibleCents: number;
  readonly ingresoNetoTrasIsrCents: number;
  readonly tasaMarginalIsrBps: number;
  readonly tasaEfectivaIsrBps: number;
  readonly tasaEfectivaSobreBaseBps: number;
  readonly tasaEfectivaProvisionSobreFlujoBps: number;
  readonly tasaEfectivaCargaTotalBps: number;
  readonly excedeLimiteResico: boolean;
  readonly proyeccionAnualExcedeLimiteResico: boolean;
  readonly ingresosEvaluados: readonly IngresoEvaluadoFiscal[];
}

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

function dividirSignedHalfUp(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  const absNum = numerador < 0n ? -numerador : numerador;
  const absRes = dividirHalfUp(absNum, denominador);
  if (absRes === 0) return 0;
  return numerador < 0n ? -absRes : absRes;
}

function multiplicarSeguro(valor: number, factor: number, etiqueta: string): number {
  const prod = BigInt(valor) * BigInt(factor);
  const num = Number(prod);
  if (!Number.isSafeInteger(num)) {
    throw new MoneyError(`${etiqueta} excede el máximo seguro de centavos`);
  }
  return num;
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

function validarMesesPeriodo(mesesPeriodo: number): void {
  if (
    !Number.isInteger(mesesPeriodo) ||
    mesesPeriodo < 1 ||
    mesesPeriodo > MAX_MESES_PERIODO
  ) {
    throw new MoneyError(
      `Los meses del periodo deben ser un entero entre 1 y ${MAX_MESES_PERIODO}`,
    );
  }
}

function validarMonthKey(mes: MonthKey): void {
  if (!MONTH_KEY_RE.test(mes)) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }
}

function validarTablaResico(tabla: readonly TramoResico[]): void {
  if (tabla.length === 0) {
    throw new MoneyError('La tabla RESICO requiere al menos un tramo');
  }
  let previoSuperior = -1;
  for (let i = 0; i < tabla.length; i += 1) {
    const tramo = tabla[i]!;
    validarTasaBps(tramo.tasaBps, `La tasa del tramo RESICO ${i + 1}`);
    if (tramo.limiteSuperiorCents === null) {
      if (i !== tabla.length - 1) {
        throw new MoneyError('Solo el último tramo RESICO puede omitir límite superior');
      }
    } else {
      validarMontoNoNegativo(
        tramo.limiteSuperiorCents,
        `El límite superior del tramo RESICO ${i + 1}`,
      );
      if (tramo.limiteSuperiorCents <= previoSuperior) {
        throw new MoneyError('Los límites superiores de la tabla RESICO deben ser estrictamente crecientes');
      }
      previoSuperior = tramo.limiteSuperiorCents;
    }
  }
}

function validarTablaProgresiva(tabla: readonly TramoIsrProgresivo[]): void {
  if (tabla.length === 0) {
    throw new MoneyError('La tarifa progresiva de ISR requiere al menos un tramo');
  }
  for (let i = 0; i < tabla.length; i += 1) {
    const tramo = tabla[i]!;
    validarMontoNoNegativo(
      tramo.limiteInferiorCents,
      `El límite inferior del tramo ISR ${i + 1}`,
    );
    validarMontoNoNegativo(tramo.cuotaFijaCents, `La cuota fija del tramo ISR ${i + 1}`);
    validarTasaBps(
      tramo.tasaExcedenteBps,
      `La tasa excedente del tramo ISR ${i + 1}`,
    );

    if (i === 0 && tramo.limiteInferiorCents !== 0) {
      throw new MoneyError('El primer tramo de la tarifa progresiva debe iniciar en 0');
    }

    if (i > 0) {
      const anterior = tabla[i - 1]!;
      if (anterior.limiteSuperiorCents === null) {
        throw new MoneyError(
          'Solo el último tramo de la tarifa progresiva puede tener límite superior abierto',
        );
      }
      if (tramo.limiteInferiorCents <= anterior.limiteInferiorCents) {
        throw new MoneyError(
          'Los límites inferiores de la tarifa progresiva deben ser estrictamente crecientes',
        );
      }
    }

    if (tramo.limiteSuperiorCents !== null) {
      validarMontoNoNegativo(
        tramo.limiteSuperiorCents,
        `El límite superior del tramo ISR ${i + 1}`,
      );
      if (tramo.limiteSuperiorCents < tramo.limiteInferiorCents) {
        throw new MoneyError(
          `El límite superior del tramo ISR ${i + 1} no puede ser menor al inferior`,
        );
      }
    } else if (i !== tabla.length - 1) {
      throw new MoneyError(
        'Solo el último tramo de la tarifa progresiva puede tener límite superior abierto',
      );
    }
  }
}

function resolverTablaResicoParaPeriodo(
  mesesPeriodo: number,
  tablaPersonalizada?: readonly TramoResico[],
): readonly TramoResico[] {
  if (tablaPersonalizada !== undefined) {
    validarTablaResico(tablaPersonalizada);
    if (mesesPeriodo === 1) return tablaPersonalizada;
    return tablaPersonalizada.map((tramo) => ({
      limiteSuperiorCents:
        tramo.limiteSuperiorCents === null
          ? null
          : multiplicarSeguro(
              tramo.limiteSuperiorCents,
              mesesPeriodo,
              'El límite RESICO escalado',
            ),
      tasaBps: tramo.tasaBps,
    }));
  }

  if (mesesPeriodo === 1) return TABLA_RESICO_MENSUAL_DEFAULT;
  if (mesesPeriodo === 12) return TABLA_RESICO_ANUAL_DEFAULT;

  return TABLA_RESICO_ANUAL_DEFAULT.map((tramo, idx) => {
    if (tramo.limiteSuperiorCents === null) return tramo;
    // El tope máximo legal ($3.5M) no se reduce proporcionalmente si se concentra en menos meses.
    if (idx === TABLA_RESICO_ANUAL_DEFAULT.length - 1) {
      return tramo;
    }
    return {
      limiteSuperiorCents: dividirHalfUp(
        BigInt(tramo.limiteSuperiorCents) * BigInt(mesesPeriodo),
        MESES_POR_ANIO,
      ),
      tasaBps: tramo.tasaBps,
    };
  });
}

function resolverTablaProgresivaParaPeriodo(
  mesesPeriodo: number,
  tablaBase: readonly TramoIsrProgresivo[],
): readonly TramoIsrProgresivo[] {
  validarTablaProgresiva(tablaBase);
  if (mesesPeriodo === 1) return tablaBase;

  const escalada: TramoIsrProgresivo[] = [];
  let limiteSuperiorPrevio: number | null = null;

  for (let i = 0; i < tablaBase.length; i += 1) {
    const tramo = tablaBase[i]!;
    const limiteInferiorCents =
      i === 0
        ? 0
        : limiteSuperiorPrevio !== null
          ? limiteSuperiorPrevio + 1
          : multiplicarSeguro(
              tramo.limiteInferiorCents,
              mesesPeriodo,
              'El límite inferior escalado',
            );
    const limiteSuperiorCents =
      tramo.limiteSuperiorCents === null
        ? null
        : multiplicarSeguro(
            tramo.limiteSuperiorCents,
            mesesPeriodo,
            'El límite superior escalado',
          );
    const cuotaFijaCents = multiplicarSeguro(
      tramo.cuotaFijaCents,
      mesesPeriodo,
      'La cuota fija escalada',
    );
    escalada.push({
      limiteInferiorCents,
      limiteSuperiorCents,
      cuotaFijaCents,
      tasaExcedenteBps: tramo.tasaExcedenteBps,
    });
    limiteSuperiorPrevio = limiteSuperiorCents;
  }

  return escalada;
}

/**
 * Desglosa un ingreso en centavos enteros en su base (`subtotalCents`), IVA
 * trasladado (`ivaTrasladadoCents`), retenciones de ISR/IVA y flujo efectivo
 * depositado (`flujoEfectivoRecibidoCents`), garantizando conservación exacta
 * de centavos en aritmética `BigInt`.
 */
export function desglosarIngresoConIva(
  montoCents: number,
  opciones: OpcionesDesgloseIngresoFiscal = {},
): DesgloseIngresoFiscal {
  validarMontoNoNegativo(montoCents, 'El monto del ingreso');

  const {
    regimen = 'resico',
    modoMonto = 'bruto_con_iva',
    tasaIvaBps = TASA_IVA_GENERAL_BPS,
    aplicaRetencionPersonaMoral = false,
    tasaRetencionIsrBps,
    tasaRetencionIvaSobreIvaBps,
    isrRetenidoDirectoCents,
    ivaRetenidoDirectoCents,
  } = opciones;

  validarTasaBps(tasaIvaBps, 'La tasa de IVA del ingreso');
  if (tasaRetencionIsrBps !== undefined) {
    validarTasaBps(tasaRetencionIsrBps, 'La tasa de retención de ISR');
  }
  if (tasaRetencionIvaSobreIvaBps !== undefined) {
    validarTasaBps(
      tasaRetencionIvaSobreIvaBps,
      'La tasa de retención sobre IVA',
    );
  }
  if (isrRetenidoDirectoCents !== undefined) {
    validarMontoNoNegativo(isrRetenidoDirectoCents, 'El ISR retenido directo');
  }
  if (ivaRetenidoDirectoCents !== undefined) {
    validarMontoNoNegativo(ivaRetenidoDirectoCents, 'El IVA retenido directo');
  }

  let subtotalCents: number;
  let ivaTrasladadoCents: number;
  let totalFacturadoCents: number;

  if (tasaIvaBps === 0 || montoCents === 0) {
    subtotalCents = montoCents;
    ivaTrasladadoCents = 0;
    totalFacturadoCents = montoCents;
  } else if (modoMonto === 'bruto_con_iva') {
    totalFacturadoCents = montoCents;
    subtotalCents = dividirHalfUp(
      BigInt(montoCents) * BPS_CIEN_PORCIENTO,
      BPS_CIEN_PORCIENTO + BigInt(tasaIvaBps),
    );
    ivaTrasladadoCents = totalFacturadoCents - subtotalCents;
  } else {
    subtotalCents = montoCents;
    ivaTrasladadoCents = dividirHalfUp(
      BigInt(montoCents) * BigInt(tasaIvaBps),
      BPS_CIEN_PORCIENTO,
    );
    const suma = subtotalCents + ivaTrasladadoCents;
    if (!Number.isSafeInteger(suma)) {
      throw new MoneyError('El total facturado excede el máximo seguro de centavos');
    }
    totalFacturadoCents = suma;
  }

  let retencionIsrCents = 0;
  if (isrRetenidoDirectoCents !== undefined) {
    if (isrRetenidoDirectoCents > totalFacturadoCents) {
      throw new MoneyError(
        'El ISR retenido directo no puede superar el total facturado',
      );
    }
    retencionIsrCents = isrRetenidoDirectoCents;
  } else if (tasaRetencionIsrBps !== undefined) {
    retencionIsrCents = dividirHalfUp(
      BigInt(subtotalCents) * BigInt(tasaRetencionIsrBps),
      BPS_CIEN_PORCIENTO,
    );
  } else if (aplicaRetencionPersonaMoral) {
    const tasaDefaultPm =
      regimen === 'resico'
        ? TASA_RETENCION_ISR_RESICO_PM_BPS
        : regimen === 'progresivo'
          ? TASA_RETENCION_ISR_HONORARIOS_PM_BPS
          : 0;
    retencionIsrCents =
      tasaDefaultPm === 0
        ? 0
        : dividirHalfUp(
            BigInt(subtotalCents) * BigInt(tasaDefaultPm),
            BPS_CIEN_PORCIENTO,
          );
  }

  let retencionIvaCents = 0;
  if (ivaRetenidoDirectoCents !== undefined) {
    if (ivaRetenidoDirectoCents > ivaTrasladadoCents) {
      throw new MoneyError(
        'El IVA retenido directo no puede superar el IVA trasladado',
      );
    }
    retencionIvaCents = ivaRetenidoDirectoCents;
  } else if (tasaRetencionIvaSobreIvaBps !== undefined) {
    retencionIvaCents =
      ivaTrasladadoCents === 0
        ? 0
        : dividirHalfUp(
            BigInt(ivaTrasladadoCents) * BigInt(tasaRetencionIvaSobreIvaBps),
            BPS_CIEN_PORCIENTO,
          );
  } else if (aplicaRetencionPersonaMoral && ivaTrasladadoCents > 0) {
    // Retención de 2/3 del IVA trasladado (Art. 1-A LIVA / RLIVA Art. 3).
    retencionIvaCents = dividirHalfUp(BigInt(ivaTrasladadoCents) * 2n, 3n);
  }

  const totalRetenciones = retencionIsrCents + retencionIvaCents;
  if (totalRetenciones > totalFacturadoCents) {
    throw new MoneyError(
      'La suma de retenciones no puede superar el total facturado del ingreso',
    );
  }

  return {
    montoOriginalCents: montoCents,
    modoMonto,
    subtotalCents,
    ivaTrasladadoCents,
    totalFacturadoCents,
    tasaIvaBps,
    retencionIsrCents,
    retencionIvaCents,
    flujoEfectivoRecibidoCents: totalFacturadoCents - totalRetenciones,
  };
}

/**
 * Calcula el ISR causado, tramo aplicado, cuota fija, tasa marginal y tasa
 * efectiva en `bps` según el régimen fiscal configurado.
 */
export function calcularIsrPorRegimen(
  params: ParametrosCalculoIsr,
): ResultadoCalculoIsr {
  const {
    baseGravableCents,
    regimen,
    mesesPeriodo = 1,
    tasaIsrFijaBps,
    tablaResico,
    tablaProgresiva,
  } = params;

  validarMontoNoNegativo(baseGravableCents, 'La base gravable de ISR');
  validarMesesPeriodo(mesesPeriodo);

  if (tasaIsrFijaBps !== undefined) {
    validarTasaBps(tasaIsrFijaBps, 'La tasa fija de ISR');
  }
  if (regimen === 'tasa_fija' && tasaIsrFijaBps === undefined) {
    throw new MoneyError('El régimen tasa_fija requiere especificar tasaIsrFijaBps');
  }

  if (regimen === 'exento') {
    return {
      regimen,
      mesesPeriodo,
      baseGravableCents,
      isrCausadoCents: 0,
      tasaMarginalBps: 0,
      tasaEfectivaIsrBps: 0,
      cuotaFijaAplicadaCents: 0,
      excedenteLimiteInferiorCents: 0,
      impuestoMarginalExcedenteCents: 0,
      tramoAplicadoIndice: 0,
      limiteInferiorTramoCents: 0,
      limiteSuperiorTramoCents: null,
      excedeLimiteResico: false,
      proyeccionAnualExcedeLimiteResico: false,
    };
  }

  if (regimen === 'tasa_fija') {
    const tasa = tasaIsrFijaBps!;
    const isrCausadoCents =
      baseGravableCents === 0 || tasa === 0
        ? 0
        : dividirHalfUp(BigInt(baseGravableCents) * BigInt(tasa), BPS_CIEN_PORCIENTO);
    const tasaEfectivaIsrBps =
      baseGravableCents === 0
        ? 0
        : dividirHalfUp(
            BigInt(isrCausadoCents) * BPS_CIEN_PORCIENTO,
            BigInt(baseGravableCents),
          );

    return {
      regimen,
      mesesPeriodo,
      baseGravableCents,
      isrCausadoCents,
      tasaMarginalBps: baseGravableCents === 0 ? 0 : tasa,
      tasaEfectivaIsrBps,
      cuotaFijaAplicadaCents: 0,
      excedenteLimiteInferiorCents: baseGravableCents,
      impuestoMarginalExcedenteCents: isrCausadoCents,
      tramoAplicadoIndice: 0,
      limiteInferiorTramoCents: 0,
      limiteSuperiorTramoCents: null,
      excedeLimiteResico: false,
      proyeccionAnualExcedeLimiteResico: false,
    };
  }

  if (regimen === 'resico') {
    const tabla = resolverTablaResicoParaPeriodo(mesesPeriodo, tablaResico);
    const excedeLimiteResico = baseGravableCents > LIMITE_ANUAL_RESICO_CENTS;
    const proyeccionAnualExcedeLimiteResico =
      BigInt(baseGravableCents) * MESES_POR_ANIO >
      BigInt(LIMITE_ANUAL_RESICO_CENTS) * BigInt(mesesPeriodo);

    if (baseGravableCents === 0) {
      return {
        regimen,
        mesesPeriodo,
        baseGravableCents: 0,
        isrCausadoCents: 0,
        tasaMarginalBps: 0,
        tasaEfectivaIsrBps: 0,
        cuotaFijaAplicadaCents: 0,
        excedenteLimiteInferiorCents: 0,
        impuestoMarginalExcedenteCents: 0,
        tramoAplicadoIndice: 0,
        limiteInferiorTramoCents: 0,
        limiteSuperiorTramoCents: tabla[0]?.limiteSuperiorCents ?? null,
        excedeLimiteResico: false,
        proyeccionAnualExcedeLimiteResico: false,
      };
    }

    let indiceSeleccionado = tabla.length - 1;
    let limiteInferior = 0;

    for (let i = 0; i < tabla.length; i += 1) {
      const tramo = tabla[i]!;
      if (
        tramo.limiteSuperiorCents === null ||
        baseGravableCents <= tramo.limiteSuperiorCents
      ) {
        indiceSeleccionado = i;
        break;
      }
      limiteInferior = tramo.limiteSuperiorCents + 1;
    }

    const tramoAplicado = tabla[indiceSeleccionado]!;
    const isrCausadoCents = dividirHalfUp(
      BigInt(baseGravableCents) * BigInt(tramoAplicado.tasaBps),
      BPS_CIEN_PORCIENTO,
    );
    const tasaEfectivaIsrBps = dividirHalfUp(
      BigInt(isrCausadoCents) * BPS_CIEN_PORCIENTO,
      BigInt(baseGravableCents),
    );

    return {
      regimen,
      mesesPeriodo,
      baseGravableCents,
      isrCausadoCents,
      tasaMarginalBps: tramoAplicado.tasaBps,
      tasaEfectivaIsrBps,
      cuotaFijaAplicadaCents: 0,
      excedenteLimiteInferiorCents: baseGravableCents,
      impuestoMarginalExcedenteCents: isrCausadoCents,
      tramoAplicadoIndice: indiceSeleccionado,
      limiteInferiorTramoCents: limiteInferior,
      limiteSuperiorTramoCents: tramoAplicado.limiteSuperiorCents,
      excedeLimiteResico,
      proyeccionAnualExcedeLimiteResico,
    };
  }

  // Régimen progresivo
  const tabla = resolverTablaProgresivaParaPeriodo(
    mesesPeriodo,
    tablaProgresiva ?? TABLA_ISR_PROGRESIVO_MENSUAL_DEFAULT,
  );

  if (baseGravableCents === 0) {
    return {
      regimen,
      mesesPeriodo,
      baseGravableCents: 0,
      isrCausadoCents: 0,
      tasaMarginalBps: 0,
      tasaEfectivaIsrBps: 0,
      cuotaFijaAplicadaCents: 0,
      excedenteLimiteInferiorCents: 0,
      impuestoMarginalExcedenteCents: 0,
      tramoAplicadoIndice: 0,
      limiteInferiorTramoCents: 0,
      limiteSuperiorTramoCents: tabla[0]?.limiteSuperiorCents ?? null,
      excedeLimiteResico: false,
      proyeccionAnualExcedeLimiteResico: false,
    };
  }

  let indiceSeleccionado = 0;
  for (let i = 0; i < tabla.length; i += 1) {
    const tramo = tabla[i]!;
    if (baseGravableCents >= tramo.limiteInferiorCents) {
      indiceSeleccionado = i;
    }
    if (
      tramo.limiteSuperiorCents === null ||
      baseGravableCents <= tramo.limiteSuperiorCents
    ) {
      break;
    }
  }

  const tramo = tabla[indiceSeleccionado]!;
  const excedenteLimiteInferiorCents = Math.max(
    0,
    baseGravableCents - tramo.limiteInferiorCents,
  );
  const impuestoMarginalExcedenteCents =
    excedenteLimiteInferiorCents === 0 || tramo.tasaExcedenteBps === 0
      ? 0
      : dividirHalfUp(
          BigInt(excedenteLimiteInferiorCents) * BigInt(tramo.tasaExcedenteBps),
          BPS_CIEN_PORCIENTO,
        );
  const isrCausadoCents = tramo.cuotaFijaCents + impuestoMarginalExcedenteCents;
  if (!Number.isSafeInteger(isrCausadoCents)) {
    throw new MoneyError('El ISR causado excede el máximo seguro de centavos');
  }

  const tasaEfectivaIsrBps = dividirHalfUp(
    BigInt(isrCausadoCents) * BPS_CIEN_PORCIENTO,
    BigInt(baseGravableCents),
  );

  return {
    regimen,
    mesesPeriodo,
    baseGravableCents,
    isrCausadoCents,
    tasaMarginalBps: tramo.tasaExcedenteBps,
    tasaEfectivaIsrBps,
    cuotaFijaAplicadaCents: tramo.cuotaFijaCents,
    excedenteLimiteInferiorCents,
    impuestoMarginalExcedenteCents,
    tramoAplicadoIndice: indiceSeleccionado,
    limiteInferiorTramoCents: tramo.limiteInferiorCents,
    limiteSuperiorTramoCents: tramo.limiteSuperiorCents,
    excedeLimiteResico: false,
    proyeccionAnualExcedeLimiteResico: false,
  };
}

/**
 * Estima la provisión fiscal consolidada de un conjunto de ingresos (ISR por
 * régimen, IVA trasladado neto de IVA acreditable y retenciones, saldo a favor,
 * ingreso neto disponible y tasas efectivas en `bps`).
 */
export function estimarProvisionFiscal(
  params: ParametrosEstimacionProvisionFiscal,
): ResultadoProvisionFiscal {
  const {
    ingresos,
    regimen,
    mes,
    mesesPeriodo = 1,
    modoMontoDefault = 'bruto_con_iva',
    tasaIvaDefaultBps = 0,
    aplicaRetencionPersonaMoralDefault = false,
    tasaRetencionIsrDefaultBps,
    tasaRetencionIvaSobreIvaDefaultBps,
    tasaIsrFijaBps,
    deduccionesAutorizadasCents = 0,
    ivaAcreditableCents = 0,
    tablaResico,
    tablaProgresiva,
  } = params;

  validarMesesPeriodo(mesesPeriodo);
  if (mes !== undefined) {
    validarMonthKey(mes);
  }
  validarTasaBps(tasaIvaDefaultBps, 'La tasa de IVA por defecto');
  if (tasaRetencionIsrDefaultBps !== undefined) {
    validarTasaBps(
      tasaRetencionIsrDefaultBps,
      'La tasa de retención de ISR por defecto',
    );
  }
  if (tasaRetencionIvaSobreIvaDefaultBps !== undefined) {
    validarTasaBps(
      tasaRetencionIvaSobreIvaDefaultBps,
      'La tasa de retención sobre IVA por defecto',
    );
  }
  validarMontoNoNegativo(
    deduccionesAutorizadasCents,
    'Las deducciones autorizadas',
  );
  validarMontoNoNegativo(ivaAcreditableCents, 'El IVA acreditable');

  const ingresosEvaluados: IngresoEvaluadoFiscal[] = [];

  for (const item of ingresos) {
    if (item.deletedAt) continue;

    validarMontoNoNegativo(item.amountCents, 'El monto del ingreso');
    let mesItem: MonthKey | null = null;
    if (item.occurredAt !== undefined) {
      mesItem = monthKeyOf(item.occurredAt);
    } else if (mes !== undefined) {
      throw new DateError(
        'Cada ingreso requiere occurredAt con offset explícito al filtrar por mes',
      );
    }

    if (mes !== undefined && mesItem !== mes) {
      continue;
    }

    const tasaIsrRetItem = item.tasaRetencionIsrBps ?? tasaRetencionIsrDefaultBps;
    const tasaIvaRetItem =
      item.tasaRetencionIvaSobreIvaBps ?? tasaRetencionIvaSobreIvaDefaultBps;

    const desglose = desglosarIngresoConIva(item.amountCents, {
      regimen,
      modoMonto: item.modoMonto ?? modoMontoDefault,
      tasaIvaBps: item.tasaIvaBps ?? tasaIvaDefaultBps,
      aplicaRetencionPersonaMoral:
        item.aplicaRetencionPersonaMoral ?? aplicaRetencionPersonaMoralDefault,
      ...(tasaIsrRetItem !== undefined ? { tasaRetencionIsrBps: tasaIsrRetItem } : {}),
      ...(tasaIvaRetItem !== undefined
        ? { tasaRetencionIvaSobreIvaBps: tasaIvaRetItem }
        : {}),
      ...(item.isrRetenidoDirectoCents !== undefined
        ? { isrRetenidoDirectoCents: item.isrRetenidoDirectoCents }
        : {}),
      ...(item.ivaRetenidoDirectoCents !== undefined
        ? { ivaRetenidoDirectoCents: item.ivaRetenidoDirectoCents }
        : {}),
    });

    ingresosEvaluados.push({
      id: item.id,
      fuente: item.fuente?.trim() || 'Otro',
      occurredAt: item.occurredAt,
      mes: mesItem,
      exentoIsr: item.exentoIsr === true,
      desglose,
    });
  }

  const ingresoSubtotalTotalCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.subtotalCents),
  );
  const ingresoGravableIsrBrutoCents = sumCents(
    ingresosEvaluados
      .filter((i) => !i.exentoIsr)
      .map((i) => i.desglose.subtotalCents),
  );
  const ingresosExentosIsrCents =
    ingresoSubtotalTotalCents - ingresoGravableIsrBrutoCents;
  const ivaTrasladadoTotalCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.ivaTrasladadoCents),
  );
  const totalFacturadoCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.totalFacturadoCents),
  );
  const isrRetenidoTotalCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.retencionIsrCents),
  );
  const ivaRetenidoTotalCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.retencionIvaCents),
  );
  const retencionTotalCents = sumCents([
    isrRetenidoTotalCents,
    ivaRetenidoTotalCents,
  ]);
  const flujoEfectivoRecibidoCents = sumCents(
    ingresosEvaluados.map((i) => i.desglose.flujoEfectivoRecibidoCents),
  );

  const permiteDeduccionesIsr =
    regimen === 'progresivo' || regimen === 'tasa_fija';
  const deduccionesAplicadasIsrCents = permiteDeduccionesIsr
    ? Math.min(ingresoGravableIsrBrutoCents, deduccionesAutorizadasCents)
    : 0;
  const deduccionesIgnoradasResicoCents =
    regimen === 'resico' ? deduccionesAutorizadasCents : 0;

  const baseGravableIsrCents =
    regimen === 'exento'
      ? 0
      : ingresoGravableIsrBrutoCents - deduccionesAplicadasIsrCents;

  const calculoIsr = calcularIsrPorRegimen({
    baseGravableCents: baseGravableIsrCents,
    regimen,
    mesesPeriodo,
    ...(tasaIsrFijaBps !== undefined ? { tasaIsrFijaBps } : {}),
    ...(tablaResico !== undefined ? { tablaResico } : {}),
    ...(tablaProgresiva !== undefined ? { tablaProgresiva } : {}),
  });

  const isrCausadoCents = calculoIsr.isrCausadoCents;
  const isrNetoPorPagarCents = Math.max(0, isrCausadoCents - isrRetenidoTotalCents);
  const saldoAFavorIsrCents = Math.max(0, isrRetenidoTotalCents - isrCausadoCents);

  const creditoIvaTotal = sumCents([ivaAcreditableCents, ivaRetenidoTotalCents]);
  const ivaNetoPorPagarCents = Math.max(
    0,
    ivaTrasladadoTotalCents - creditoIvaTotal,
  );
  const saldoAFavorIvaCents = Math.max(
    0,
    creditoIvaTotal - ivaTrasladadoTotalCents,
  );

  const provisionTotalPorPagarCents = sumCents([
    isrNetoPorPagarCents,
    ivaNetoPorPagarCents,
  ]);
  const ingresoNetoDisponibleCents =
    flujoEfectivoRecibidoCents - provisionTotalPorPagarCents;
  const ingresoNetoTrasIsrCents = ingresoSubtotalTotalCents - isrCausadoCents;

  const tasaEfectivaIsrBps =
    ingresoSubtotalTotalCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(isrCausadoCents) * BPS_CIEN_PORCIENTO,
          BigInt(ingresoSubtotalTotalCents),
        );

  const tasaEfectivaSobreBaseBps = calculoIsr.tasaEfectivaIsrBps;

  const tasaEfectivaProvisionSobreFlujoBps =
    flujoEfectivoRecibidoCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(provisionTotalPorPagarCents) * BPS_CIEN_PORCIENTO,
          BigInt(flujoEfectivoRecibidoCents),
        );

  const ivaNetoSinRetencion = Math.max(
    0,
    ivaTrasladadoTotalCents - ivaAcreditableCents,
  );
  const cargaFiscalTotalCents = sumCents([isrCausadoCents, ivaNetoSinRetencion]);
  const tasaEfectivaCargaTotalBps =
    totalFacturadoCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(cargaFiscalTotalCents) * BPS_CIEN_PORCIENTO,
          BigInt(totalFacturadoCents),
        );

  return {
    regimen,
    mes: mes ?? null,
    mesesPeriodo,
    cantidadIngresosEvaluados: ingresosEvaluados.length,
    ingresoSubtotalTotalCents,
    ingresoGravableIsrBrutoCents,
    ingresosExentosIsrCents,
    deduccionesAutorizadasCents,
    deduccionesAplicadasIsrCents,
    deduccionesIgnoradasResicoCents,
    baseGravableIsrCents,
    ivaTrasladadoTotalCents,
    ivaAcreditableCents,
    totalFacturadoCents,
    isrRetenidoTotalCents,
    ivaRetenidoTotalCents,
    retencionTotalCents,
    flujoEfectivoRecibidoCents,
    calculoIsr,
    isrCausadoCents,
    isrNetoPorPagarCents,
    saldoAFavorIsrCents,
    ivaNetoPorPagarCents,
    saldoAFavorIvaCents,
    provisionTotalPorPagarCents,
    ingresoNetoDisponibleCents,
    ingresoNetoTrasIsrCents,
    tasaMarginalIsrBps: calculoIsr.tasaMarginalBps,
    tasaEfectivaIsrBps,
    tasaEfectivaSobreBaseBps,
    tasaEfectivaProvisionSobreFlujoBps,
    tasaEfectivaCargaTotalBps,
    excedeLimiteResico: calculoIsr.excedeLimiteResico,
    proyeccionAnualExcedeLimiteResico:
      calculoIsr.proyeccionAnualExcedeLimiteResico,
    ingresosEvaluados,
  };
}

export type TipoSubcuentaFiscal =
  | 'isr'
  | 'iva'
  | 'contingencia'
  | 'personalizada';

export interface SubcuentaReservaFiscalInput {
  readonly id: string;
  readonly nombre: string;
  /** Participación objetivo sobre la reserva total requerida en `bps` (deben sumar `10_000`). */
  readonly pesoBps: number;
  readonly saldoPrevioCents?: number | undefined;
}

export interface ParametrosAsignacionSubcuentasFiscal
  extends ParametrosEstimacionProvisionFiscal {
  /** Saldo ya apartado en la subcuenta de ISR al inicio del periodo. Por defecto `0`. */
  readonly saldoPrevioIsrCents?: number | undefined;
  /** Saldo ya apartado en la subcuenta de IVA al inicio del periodo. Por defecto `0`. */
  readonly saldoPrevioIvaCents?: number | undefined;
  /** Saldo ya apartado en la subcuenta de contingencia fiscal. Por defecto `0`. */
  readonly saldoPrevioContingenciaCents?: number | undefined;
  /**
   * Margen adicional sobre el ISR causado para amortiguar ajustes anuales/trimestrales
   * en `bps` (`0..10_000`). Por defecto `0`.
   */
  readonly margenContingenciaBps?: number | undefined;
  /**
   * Si `true` (por defecto), descuenta los saldos previos de cada subcuenta antes de
   * calcular el monto a retener de los nuevos depósitos.
   */
  readonly aplicarSaldoPrevioComoCobertura?: boolean | undefined;
  /**
   * Subcuentas personalizadas que reemplazan el esquema por defecto (`isr`, `iva`,
   * `contingencia`) manteniendo conservación exacta de centavos vía `allocateCents`.
   */
  readonly subcuentasPersonalizadas?: readonly SubcuentaReservaFiscalInput[] | undefined;
}

export interface ApartadoDepositoFiscal {
  readonly depositoIndice: number;
  readonly id: string | undefined;
  readonly fuente: string;
  readonly occurredAt: string | undefined;
  readonly flujoEfectivoRecibidoCents: number;
  readonly apartadoIsrCents: number;
  readonly apartadoIvaCents: number;
  readonly apartadoContingenciaCents: number;
  readonly apartadoTotalCents: number;
  readonly netoLibreDepositoCents: number;
  readonly tasaApartadoEfectivaBps: number;
  readonly apartadoPorSubcuentaCents: Readonly<Record<string, number>>;
}

export interface DistribucionSubcuentaFiscal {
  readonly id: string;
  readonly nombre: string;
  readonly tipo: TipoSubcuentaFiscal;
  readonly objetivoRequeridoCents: number;
  readonly saldoPrevioCents: number;
  readonly transferenciaRequeridaCents: number;
  readonly montoTransferidoCents: number;
  readonly faltantePorLiquidezCents: number;
  readonly saldoFinalCents: number;
  readonly excedentePrevioCents: number;
  readonly participacionSobreTransferenciaBps: number;
}

export interface ResultadoAsignacionSubcuentasFiscal {
  readonly provision: ResultadoProvisionFiscal;
  readonly reservaObjetivoTotalCents: number;
  readonly saldoPrevioTotalCents: number;
  readonly transferenciaRequeridaTotalCents: number;
  readonly totalApartadoAsignadoCents: number;
  readonly deficitLiquidezApartadoCents: number;
  readonly totalNetoLibreDepositosCents: number;
  readonly excedentePrevioSubcuentasCents: number;
  readonly asignacionPorDeposito: readonly ApartadoDepositoFiscal[];
  readonly distribucionSubcuentas: readonly DistribucionSubcuentaFiscal[];
  readonly invarianteConservacionCentavosValido: boolean;
}

export interface PagoProvisionalMensualInput {
  readonly mes: MonthKey;
  readonly isrPagadoCents: number;
  readonly ivaPagadoCents?: number | undefined;
}

export type EstadoAjusteTrimestral =
  | 'al_corriente'
  | 'faltante_por_enterar'
  | 'saldo_a_favor';

export interface ParametrosConciliacionTrimestral {
  readonly ingresos: readonly IngresoFiscalInput[];
  readonly regimen: RegimenFiscalIngreso;
  /** Trimestre calendario `YYYY-Q1`..`YYYY-Q4`. Mutuamente excluyente con `meses`. */
  readonly trimestre?: QuarterKey | undefined;
  /** Lista explícita de meses locales `YYYY-MM` a conciliar (`1..12`). */
  readonly meses?: readonly MonthKey[] | undefined;
  /** Pagos provisionales enterados por mes. Mutuamente excluyente con totales directos. */
  readonly pagosProvisionales?: readonly PagoProvisionalMensualInput[] | undefined;
  /** Total de pagos provisionales de ISR enterados en el trimestre. */
  readonly isrProvisionalPagadoTotalCents?: number | undefined;
  /** Total de pagos provisionales de IVA enterados en el trimestre. */
  readonly ivaProvisionalPagadoTotalCents?: number | undefined;
  /** Total de deducciones autorizadas del trimestre (para regímenes que deducen). */
  readonly deduccionesAutorizadasTrimestreCents?: number | undefined;
  /** Total de IVA acreditable del trimestre. */
  readonly ivaAcreditableTrimestreCents?: number | undefined;
  /** Deducciones autorizadas por mes (`YYYY-MM`). Se suman si se omite el total trimestral. */
  readonly deduccionesPorMes?: Readonly<Record<MonthKey, number>> | undefined;
  /** IVA acreditable por mes (`YYYY-MM`). Se suman si se omite el total trimestral. */
  readonly ivaAcreditablePorMes?: Readonly<Record<MonthKey, number>> | undefined;
  /** Saldo acumulado en la subcuenta de reserva fiscal para cubrir el ajuste. */
  readonly reservaActualSubcuentaCents?: number | undefined;
  readonly modoMontoDefault?: ModoMontoIngresoFiscal | undefined;
  readonly tasaIvaDefaultBps?: number | undefined;
  readonly aplicaRetencionPersonaMoralDefault?: boolean | undefined;
  readonly tasaRetencionIsrDefaultBps?: number | undefined;
  readonly tasaRetencionIvaSobreIvaDefaultBps?: number | undefined;
  readonly tasaIsrFijaBps?: number | undefined;
  readonly tablaResico?: readonly TramoResico[] | undefined;
  readonly tablaProgresiva?: readonly TramoIsrProgresivo[] | undefined;
}

export interface DetalleMesAjusteTrimestral {
  readonly mes: MonthKey;
  readonly ingresoSubtotalCents: number;
  readonly ivaTrasladadoCents: number;
  readonly isrNetoEstimadoMesCents: number;
  readonly ivaNetoEstimadoMesCents: number;
  readonly isrProvisionalPagadoCents: number;
  readonly ivaProvisionalPagadoCents: number;
  readonly deltaIsrMesCents: number;
  readonly deltaIvaMesCents: number;
}

export interface ResultadoAjusteTrimestralFiscal {
  readonly trimestre: QuarterKey | null;
  readonly mesesEvaluados: readonly MonthKey[];
  readonly mesesPeriodo: number;
  readonly estadoAjuste: EstadoAjusteTrimestral;
  readonly provisionConsolidada: ResultadoProvisionFiscal;
  readonly isrNetoObligacionTrimestralCents: number;
  readonly ivaNetoObligacionTrimestralCents: number;
  readonly obligacionNetaTotalTrimestralCents: number;
  readonly isrProvisionalPagadoCents: number;
  readonly ivaProvisionalPagadoCents: number;
  readonly totalProvisionalPagadoCents: number;
  /** Positivo = falta por pagar al SAT; negativo = saldo a favor por exceso pagado. */
  readonly deltaIsrTrimestralCents: number;
  /** Positivo = IVA pendiente de enterar; negativo = saldo a favor de IVA. */
  readonly deltaIvaTrimestralCents: number;
  /** Suma firmada (`deltaIsrTrimestralCents + deltaIvaTrimestralCents`). */
  readonly deltaTotalTrimestralCents: number;
  readonly faltantePorPagarCents: number;
  readonly saldoAFavorCents: number;
  readonly reservaActualSubcuentaCents: number;
  readonly brechaSubcuentaCents: number;
  readonly excedenteLiberableSubcuentaCents: number;
  readonly desviacionProvisionalBps: number;
  readonly detalleMensual: readonly DetalleMesAjusteTrimestral[];
}

export interface ParametrosIntegracionFiscalVolatilidad {
  /** Análisis precalculado por `analizarVolatilidadIngresos`. Mutuamente excluyente con `parametrosVolatilidad`. */
  readonly analisisVolatilidad?: AnalisisVolatilidadIngresos | undefined;
  /** Parámetros para invocar `IncomeVolatilityEngine` directamente. */
  readonly parametrosVolatilidad?: ParametrosVolatilidadIngresos | undefined;
  readonly regimen: RegimenFiscalIngreso;
  readonly modoMontoDefault?: ModoMontoIngresoFiscal | undefined;
  readonly tasaIvaDefaultBps?: number | undefined;
  readonly aplicaRetencionPersonaMoralDefault?: boolean | undefined;
  readonly tasaRetencionIsrDefaultBps?: number | undefined;
  readonly tasaRetencionIvaSobreIvaDefaultBps?: number | undefined;
  readonly tasaIsrFijaBps?: number | undefined;
  readonly deduccionesMensualesCents?: number | undefined;
  readonly ivaAcreditableMensualCents?: number | undefined;
  readonly tablaResico?: readonly TramoResico[] | undefined;
  readonly tablaProgresiva?: readonly TramoIsrProgresivo[] | undefined;
  /** Gasto esencial mensual para contrastar excedente real post-impuestos. Por defecto `0`. */
  readonly gastoEsencialMensualCents?: number | undefined;
  /** Reserva fiscal actualmente disponible en subcuenta para medir brecha fiscal. Por defecto `0`. */
  readonly reservaFiscalActualCents?: number | undefined;
  /** Porcentaje del excedente libre post-impuestos y post-suavizador destinado a metas (`0..10_000`). Por defecto `10_000`. */
  readonly porcentajeExcedenteLibreAMetasBps?: number | undefined;
}

export interface ResultadoIntegracionFiscalVolatilidad {
  readonly analisisVolatilidad: AnalisisVolatilidadIngresos;
  readonly provisionBaselineMensual: ResultadoProvisionFiscal;
  readonly provisionConservadoraMensual: ResultadoProvisionFiscal;
  readonly provisionPicoUnaSigma: ResultadoProvisionFiscal;
  readonly ingresoBrutoBaselineMensualCents: number;
  readonly ingresoNetoBaselineMensualCents: number;
  readonly ingresoBrutoConservadorMensualCents: number;
  readonly ingresoNetoConservadorMensualCents: number;
  readonly provisionFiscalBaselineMensualCents: number;
  readonly provisionFiscalConservadoraMensualCents: number;
  /** Incremento de ISR causado cuando un mes alcanza `baseline + 1 sigma`. */
  readonly impactoFiscalPicoUnaSigmaCents: number;
  /** Sobrecosto no lineal de ISR por salto de tramo ante volatilidad `+1 sigma`. */
  readonly sobrecostoEscalonVolatilidadCents: number;
  /** Provisión base mensual más reserva preventiva de salto de tramo por volatilidad. */
  readonly colchonFiscalRecomendadoCents: number;
  readonly reservaFiscalActualCents: number;
  readonly brechaColchonFiscalCents: number;
  readonly gastoEsencialMensualCents: number;
  readonly excedenteBrutoSinImpuestosCents: number;
  readonly excedenteNetoPostImpuestosCents: number;
  /** Excedente ficticio que habría asumido el presupuesto si ignorara impuestos. */
  readonly sobreestimacionExcedenteSinImpuestosCents: number;
  readonly deficitBaselinePostImpuestosCents: number;
  readonly excedenteConservadorPostImpuestosCents: number;
  readonly aporteSuavizadorOriginalVolatilidadCents: number;
  readonly aporteSuavizadorViablePostImpuestosCents: number;
  readonly excedenteLibreFinalCents: number;
  readonly montoSugeridoMetasCents: number;
  readonly montoSugeridoLiquidezLibreCents: number;
  readonly presupuestoMensualSeguroPostImpuestosCents: number;
  readonly coberturaEsencialConservadoraPostImpuestosBps: number;
  readonly alertaRiesgoSustentoPostImpuestos: boolean;
}

function repartirConTopePorCapacidad(
  totalARepartirCents: number,
  capacidades: readonly number[],
  pesos: readonly number[],
): number[] {
  const resultado = Array.from({ length: capacidades.length }, () => 0);
  if (totalARepartirCents <= 0 || capacidades.length === 0) {
    return resultado;
  }

  let restante = totalARepartirCents;
  while (restante > 0) {
    const capRestante = capacidades.map((cap, idx) =>
      Math.max(0, cap - (resultado[idx] ?? 0)),
    );
    const sumaCapRestante = sumCents(capRestante);
    if (sumaCapRestante === 0) break;

    let pesosActivos = capRestante.map((cap, idx) =>
      cap > 0 ? Math.max(0, pesos[idx] ?? 0) : 0,
    );
    let sumaPesos = 0n;
    for (const p of pesosActivos) sumaPesos += BigInt(p);
    if (sumaPesos === 0n) {
      pesosActivos = capRestante;
    }

    const aRepartirLote = Math.min(restante, sumaCapRestante);
    const asignacionLote = allocateCents(aRepartirLote, pesosActivos);
    let excedenteLote = 0;

    for (let i = 0; i < capacidades.length; i += 1) {
      const cap = capRestante[i] ?? 0;
      const lote = asignacionLote[i] ?? 0;
      if (lote <= cap) {
        resultado[i] = (resultado[i] ?? 0) + lote;
      } else {
        resultado[i] = (resultado[i] ?? 0) + cap;
        excedenteLote += lote - cap;
      }
    }
    restante = excedenteLote;
  }

  return resultado;
}

function validarSubcuentasPersonalizadas(
  subcuentas: readonly SubcuentaReservaFiscalInput[],
): void {
  if (subcuentas.length === 0) {
    throw new MoneyError('Se requiere al menos una subcuenta fiscal personalizada');
  }
  const ids = new Set<string>();
  let sumaPesos = 0;

  for (const sub of subcuentas) {
    const idLimpio = sub.id.trim();
    const nombreLimpio = sub.nombre.trim();
    if (idLimpio === '' || nombreLimpio === '') {
      throw new MoneyError(
        'Cada subcuenta fiscal personalizada requiere id y nombre no vacíos',
      );
    }
    if (ids.has(idLimpio)) {
      throw new MoneyError(`Subcuenta fiscal duplicada: "${idLimpio}"`);
    }
    ids.add(idLimpio);
    validarTasaBps(sub.pesoBps, `El peso de la subcuenta "${idLimpio}"`);
    sumaPesos += sub.pesoBps;
    if (sub.saldoPrevioCents !== undefined) {
      validarMontoNoNegativo(
        sub.saldoPrevioCents,
        `El saldo previo de la subcuenta "${idLimpio}"`,
      );
    }
  }

  if (sumaPesos !== 10_000) {
    throw new MoneyError(
      `Los pesos de las subcuentas fiscales deben sumar exactamente 10000 bps (actual: ${sumaPesos})`,
    );
  }
}

/**
 * Distribuye la provisión fiscal consolidada de múltiples depósitos hacia las
 * subcuentas de reserva fiscal (ISR, IVA y contingencia, o subcuentas
 * personalizadas), conservando cada centavo mediante `allocateCents` y
 * respetando la capacidad líquida de cada depósito.
 */
export function asignarReservaFiscalMultiDeposito(
  params: ParametrosAsignacionSubcuentasFiscal,
): ResultadoAsignacionSubcuentasFiscal {
  const {
    saldoPrevioIsrCents,
    saldoPrevioIvaCents,
    saldoPrevioContingenciaCents,
    margenContingenciaBps = 0,
    aplicarSaldoPrevioComoCobertura = true,
    subcuentasPersonalizadas,
  } = params;

  validarTasaBps(margenContingenciaBps, 'El margen de contingencia fiscal');

  if (subcuentasPersonalizadas !== undefined) {
    if (
      saldoPrevioIsrCents !== undefined ||
      saldoPrevioIvaCents !== undefined ||
      saldoPrevioContingenciaCents !== undefined
    ) {
      throw new MoneyError(
        'Especifique saldoPrevioCents dentro de subcuentasPersonalizadas o saldos por defecto, no ambos',
      );
    }
    validarSubcuentasPersonalizadas(subcuentasPersonalizadas);
  } else {
    validarMontoNoNegativo(saldoPrevioIsrCents ?? 0, 'El saldo previo de ISR');
    validarMontoNoNegativo(saldoPrevioIvaCents ?? 0, 'El saldo previo de IVA');
    validarMontoNoNegativo(
      saldoPrevioContingenciaCents ?? 0,
      'El saldo previo de contingencia',
    );
  }

  const provision = estimarProvisionFiscal(params);
  const contingenciaObjetivoCents =
    margenContingenciaBps === 0 || provision.isrCausadoCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(provision.isrCausadoCents) * BigInt(margenContingenciaBps),
          BPS_CIEN_PORCIENTO,
        );

  const reservaObjetivoTotalCents = sumCents([
    provision.isrNetoPorPagarCents,
    provision.ivaNetoPorPagarCents,
    contingenciaObjetivoCents,
  ]);

  interface MetaSubcuentaInterna {
    readonly id: string;
    readonly nombre: string;
    readonly tipo: TipoSubcuentaFiscal;
    readonly objetivo: number;
    readonly saldoPrevio: number;
    readonly requerido: number;
    readonly excedentePrevio: number;
  }

  const metasSubcuentas: MetaSubcuentaInterna[] = [];

  if (subcuentasPersonalizadas !== undefined) {
    const objetivos =
      reservaObjetivoTotalCents === 0
        ? subcuentasPersonalizadas.map(() => 0)
        : allocateCents(
            reservaObjetivoTotalCents,
            subcuentasPersonalizadas.map((s) => s.pesoBps),
          );

    subcuentasPersonalizadas.forEach((sub, idx) => {
      const objetivo = objetivos[idx] ?? 0;
      const saldoPrevio = sub.saldoPrevioCents ?? 0;
      const requerido = aplicarSaldoPrevioComoCobertura
        ? Math.max(0, objetivo - saldoPrevio)
        : objetivo;
      const excedentePrevio = Math.max(0, saldoPrevio - objetivo);
      metasSubcuentas.push({
        id: sub.id.trim(),
        nombre: sub.nombre.trim(),
        tipo: 'personalizada',
        objetivo,
        saldoPrevio,
        requerido,
        excedentePrevio,
      });
    });
  } else {
    const definiciones: readonly {
      readonly id: string;
      readonly nombre: string;
      readonly tipo: TipoSubcuentaFiscal;
      readonly objetivo: number;
      readonly saldoPrevio: number;
    }[] = [
      {
        id: 'subcuenta-isr',
        nombre: 'Reserva ISR',
        tipo: 'isr',
        objetivo: provision.isrNetoPorPagarCents,
        saldoPrevio: saldoPrevioIsrCents ?? 0,
      },
      {
        id: 'subcuenta-iva',
        nombre: 'Reserva IVA',
        tipo: 'iva',
        objetivo: provision.ivaNetoPorPagarCents,
        saldoPrevio: saldoPrevioIvaCents ?? 0,
      },
      {
        id: 'subcuenta-contingencia',
        nombre: 'Contingencia ajuste fiscal',
        tipo: 'contingencia',
        objetivo: contingenciaObjetivoCents,
        saldoPrevio: saldoPrevioContingenciaCents ?? 0,
      },
    ];

    for (const def of definiciones) {
      const requerido = aplicarSaldoPrevioComoCobertura
        ? Math.max(0, def.objetivo - def.saldoPrevio)
        : def.objetivo;
      const excedentePrevio = Math.max(0, def.saldoPrevio - def.objetivo);
      metasSubcuentas.push({
        ...def,
        requerido,
        excedentePrevio,
      });
    }
  }

  const saldoPrevioTotalCents = sumCents(metasSubcuentas.map((m) => m.saldoPrevio));
  const transferenciaRequeridaTotalCents = sumCents(
    metasSubcuentas.map((m) => m.requerido),
  );
  const excedentePrevioSubcuentasCents = sumCents(
    metasSubcuentas.map((m) => m.excedentePrevio),
  );

  const totalDisponibleEnDepositos = provision.flujoEfectivoRecibidoCents;
  const totalApartadoAsignadoCents = Math.min(
    transferenciaRequeridaTotalCents,
    totalDisponibleEnDepositos,
  );
  const deficitLiquidezApartadoCents =
    transferenciaRequeridaTotalCents - totalApartadoAsignadoCents;

  const montosTransferidosSubcuentas =
    totalApartadoAsignadoCents === 0
      ? metasSubcuentas.map(() => 0)
      : totalApartadoAsignadoCents === transferenciaRequeridaTotalCents
        ? metasSubcuentas.map((m) => m.requerido)
        : allocateCents(
            totalApartadoAsignadoCents,
            metasSubcuentas.map((m) => m.requerido),
          );

  const distribucionSubcuentas: DistribucionSubcuentaFiscal[] = metasSubcuentas.map(
    (meta, idx) => {
      const montoTransferidoCents = montosTransferidosSubcuentas[idx] ?? 0;
      const faltantePorLiquidezCents = meta.requerido - montoTransferidoCents;
      const participacionSobreTransferenciaBps =
        totalApartadoAsignadoCents === 0
          ? 0
          : dividirHalfUp(
              BigInt(montoTransferidoCents) * BPS_CIEN_PORCIENTO,
              BigInt(totalApartadoAsignadoCents),
            );
      return {
        id: meta.id,
        nombre: meta.nombre,
        tipo: meta.tipo,
        objetivoRequeridoCents: meta.objetivo,
        saldoPrevioCents: meta.saldoPrevio,
        transferenciaRequeridaCents: meta.requerido,
        montoTransferidoCents,
        faltantePorLiquidezCents,
        saldoFinalCents: meta.saldoPrevio + montoTransferidoCents,
        excedentePrevioCents: meta.excedentePrevio,
        participacionSobreTransferenciaBps,
      };
    },
  );

  const depositos = provision.ingresosEvaluados;
  const capacidadesDepositos = depositos.map(
    (d) => d.desglose.flujoEfectivoRecibidoCents,
  );

  let asignacionPorDeposito: ApartadoDepositoFiscal[] = [];

  if (subcuentasPersonalizadas !== undefined) {
    const pesosDepositos = depositos.map(
      (d) =>
        (d.exentoIsr ? 0 : d.desglose.subtotalCents) +
        Math.max(0, d.desglose.ivaTrasladadoCents - d.desglose.retencionIvaCents),
    );
    const apartadosTotalesPorDep = repartirConTopePorCapacidad(
      totalApartadoAsignadoCents,
      capacidadesDepositos,
      pesosDepositos,
    );

    const mapaRegistros: Record<string, number>[] = depositos.map(() => ({}));
    const capacidadesSub = [...apartadosTotalesPorDep];

    distribucionSubcuentas.forEach((sub) => {
      const loteSub = repartirConTopePorCapacidad(
        sub.montoTransferidoCents,
        capacidadesSub,
        capacidadesSub,
      );
      loteSub.forEach((monto, depIdx) => {
        mapaRegistros[depIdx]![sub.id] = monto;
        capacidadesSub[depIdx] = (capacidadesSub[depIdx] ?? 0) - monto;
      });
    });

    asignacionPorDeposito = depositos.map((dep, idx) => {
      const flujo = dep.desglose.flujoEfectivoRecibidoCents;
      const apartadoTotalCents = apartadosTotalesPorDep[idx] ?? 0;
      const netoLibreDepositoCents = flujo - apartadoTotalCents;
      const tasaApartadoEfectivaBps =
        flujo === 0
          ? 0
          : dividirHalfUp(
              BigInt(apartadoTotalCents) * BPS_CIEN_PORCIENTO,
              BigInt(flujo),
            );
      return {
        depositoIndice: idx,
        id: dep.id,
        fuente: dep.fuente,
        occurredAt: dep.occurredAt,
        flujoEfectivoRecibidoCents: flujo,
        apartadoIsrCents: 0,
        apartadoIvaCents: 0,
        apartadoContingenciaCents: 0,
        apartadoTotalCents,
        netoLibreDepositoCents,
        tasaApartadoEfectivaBps,
        apartadoPorSubcuentaCents: mapaRegistros[idx] ?? {},
      };
    });
  } else {
    const transIsr = montosTransferidosSubcuentas[0] ?? 0;
    const transIva = montosTransferidosSubcuentas[1] ?? 0;
    const transContingencia = montosTransferidosSubcuentas[2] ?? 0;

    // 1. IVA por depósito ponderado por IVA neto no retenido
    const pesosIva = depositos.map((d) =>
      Math.max(0, d.desglose.ivaTrasladadoCents - d.desglose.retencionIvaCents),
    );
    const apartadosIva = repartirConTopePorCapacidad(
      transIva,
      capacidadesDepositos,
      pesosIva,
    );

    // 2. ISR por depósito ponderado por exposición de ISR no cubierta por retenciones
    const capTrasIva = capacidadesDepositos.map(
      (cap, idx) => cap - (apartadosIva[idx] ?? 0),
    );
    const pesosIsr = depositos.map((d) => {
      if (d.exentoIsr || provision.ingresoGravableIsrBrutoCents === 0) return 0;
      const isrProporcional = dividirHalfUp(
        BigInt(provision.isrCausadoCents) * BigInt(d.desglose.subtotalCents),
        BigInt(provision.ingresoGravableIsrBrutoCents),
      );
      return Math.max(0, isrProporcional - d.desglose.retencionIsrCents);
    });
    const apartadosIsr = repartirConTopePorCapacidad(transIsr, capTrasIva, pesosIsr);

    // 3. Contingencia sobre capacidad remanente de cada depósito
    const capTrasIsr = capTrasIva.map(
      (cap, idx) => cap - (apartadosIsr[idx] ?? 0),
    );
    const pesosContingencia = depositos.map((d, idx) =>
      d.exentoIsr ? 0 : Math.min(capTrasIsr[idx] ?? 0, d.desglose.subtotalCents),
    );
    const apartadosContingencia = repartirConTopePorCapacidad(
      transContingencia,
      capTrasIsr,
      pesosContingencia,
    );

    asignacionPorDeposito = depositos.map((dep, idx) => {
      const flujo = dep.desglose.flujoEfectivoRecibidoCents;
      const apartadoIsrCents = apartadosIsr[idx] ?? 0;
      const apartadoIvaCents = apartadosIva[idx] ?? 0;
      const apartadoContingenciaCents = apartadosContingencia[idx] ?? 0;
      const apartadoTotalCents =
        apartadoIsrCents + apartadoIvaCents + apartadoContingenciaCents;
      const netoLibreDepositoCents = flujo - apartadoTotalCents;
      const tasaApartadoEfectivaBps =
        flujo === 0
          ? 0
          : dividirHalfUp(
              BigInt(apartadoTotalCents) * BPS_CIEN_PORCIENTO,
              BigInt(flujo),
            );
      return {
        depositoIndice: idx,
        id: dep.id,
        fuente: dep.fuente,
        occurredAt: dep.occurredAt,
        flujoEfectivoRecibidoCents: flujo,
        apartadoIsrCents,
        apartadoIvaCents,
        apartadoContingenciaCents,
        apartadoTotalCents,
        netoLibreDepositoCents,
        tasaApartadoEfectivaBps,
        apartadoPorSubcuentaCents: {
          'subcuenta-isr': apartadoIsrCents,
          'subcuenta-iva': apartadoIvaCents,
          'subcuenta-contingencia': apartadoContingenciaCents,
        },
      };
    });
  }

  const sumaApartadoDepositos = sumCents(
    asignacionPorDeposito.map((d) => d.apartadoTotalCents),
  );
  const sumaTransferidoSubcuentas = sumCents(
    distribucionSubcuentas.map((s) => s.montoTransferidoCents),
  );
  const totalNetoLibreDepositosCents = sumCents(
    asignacionPorDeposito.map((d) => d.netoLibreDepositoCents),
  );

  const invarianteConservacionCentavosValido =
    sumaApartadoDepositos === totalApartadoAsignadoCents &&
    sumaTransferidoSubcuentas === totalApartadoAsignadoCents &&
    totalNetoLibreDepositosCents + sumaApartadoDepositos ===
      provision.flujoEfectivoRecibidoCents;

  return {
    provision,
    reservaObjetivoTotalCents,
    saldoPrevioTotalCents,
    transferenciaRequeridaTotalCents,
    totalApartadoAsignadoCents,
    deficitLiquidezApartadoCents,
    totalNetoLibreDepositosCents,
    excedentePrevioSubcuentasCents,
    asignacionPorDeposito,
    distribucionSubcuentas,
    invarianteConservacionCentavosValido,
  };
}

function mesesDeTrimestre(trimestre: QuarterKey): readonly MonthKey[] {
  const match = QUARTER_KEY_RE.exec(trimestre);
  if (!match) {
    throw new DateError(
      `Trimestre inválido (se esperaba YYYY-Q1..Q4), se recibió: "${trimestre}"`,
    );
  }
  const anio = match[1]!;
  const q = Number(match[2]!);
  const primerMes = (q - 1) * 3 + 1;
  return [0, 1, 2].map(
    (offset) => `${anio}-${String(primerMes + offset).padStart(2, '0')}`,
  );
}

/**
 * Concilia la obligación fiscal acumulada de un trimestre (o conjunto de meses)
 * frente a los pagos provisionales ya enterados y el saldo reservado en
 * subcuenta, calculando el delta exacto por pagar o saldo a favor.
 */
export function conciliarAjusteTrimestralFiscal(
  params: ParametrosConciliacionTrimestral,
): ResultadoAjusteTrimestralFiscal {
  const {
    ingresos,
    regimen,
    trimestre,
    meses,
    pagosProvisionales,
    isrProvisionalPagadoTotalCents,
    ivaProvisionalPagadoTotalCents,
    deduccionesAutorizadasTrimestreCents,
    ivaAcreditableTrimestreCents,
    deduccionesPorMes,
    ivaAcreditablePorMes,
    reservaActualSubcuentaCents = 0,
    modoMontoDefault = 'bruto_con_iva',
    tasaIvaDefaultBps = 0,
    aplicaRetencionPersonaMoralDefault = false,
    tasaRetencionIsrDefaultBps,
    tasaRetencionIvaSobreIvaDefaultBps,
    tasaIsrFijaBps,
    tablaResico,
    tablaProgresiva,
  } = params;

  validarMontoNoNegativo(
    reservaActualSubcuentaCents,
    'La reserva actual en subcuenta',
  );

  if (trimestre !== undefined && meses !== undefined) {
    throw new DateError('Especifique trimestre o meses, no ambos simultáneamente');
  }

  if (
    pagosProvisionales !== undefined &&
    (isrProvisionalPagadoTotalCents !== undefined ||
      ivaProvisionalPagadoTotalCents !== undefined)
  ) {
    throw new MoneyError(
      'Especifique pagosProvisionales por mes o totales directos, no ambos simultáneamente',
    );
  }
  if (
    deduccionesAutorizadasTrimestreCents !== undefined &&
    deduccionesPorMes !== undefined
  ) {
    throw new MoneyError(
      'Especifique deduccionesAutorizadasTrimestreCents o deduccionesPorMes, no ambos',
    );
  }
  if (
    ivaAcreditableTrimestreCents !== undefined &&
    ivaAcreditablePorMes !== undefined
  ) {
    throw new MoneyError(
      'Especifique ivaAcreditableTrimestreCents o ivaAcreditablePorMes, no ambos',
    );
  }

  let mesesEvaluados: MonthKey[];
  if (trimestre !== undefined) {
    mesesEvaluados = [...mesesDeTrimestre(trimestre)];
  } else if (meses !== undefined) {
    if (meses.length === 0 || meses.length > MAX_MESES_PERIODO) {
      throw new DateError(
        `La lista de meses debe contener entre 1 y ${MAX_MESES_PERIODO} meses`,
      );
    }
    const unicos = new Set<MonthKey>();
    for (const m of meses) {
      validarMonthKey(m);
      if (unicos.has(m)) {
        throw new DateError(`Mes duplicado en conciliación trimestral: "${m}"`);
      }
      unicos.add(m);
    }
    mesesEvaluados = [...unicos].sort((a, b) => a.localeCompare(b));
  } else {
    const unicos = new Set<MonthKey>();
    for (const item of ingresos) {
      if (item.deletedAt) continue;
      if (item.occurredAt === undefined) {
        throw new DateError(
          'Cada ingreso requiere occurredAt con offset explícito al conciliar sin meses explícitos',
        );
      }
      unicos.add(monthKeyOf(item.occurredAt));
    }
    mesesEvaluados = [...unicos].sort((a, b) => a.localeCompare(b));
    if (mesesEvaluados.length > MAX_MESES_PERIODO) {
      throw new DateError(
        `La conciliación soporta hasta ${MAX_MESES_PERIODO} meses por periodo`,
      );
    }
  }

  const mesesPeriodo =
    trimestre !== undefined
      ? 3
      : mesesEvaluados.length > 0
        ? mesesEvaluados.length
        : 3;
  const setMesesEvaluados = new Set(mesesEvaluados);

  const ingresosFiltrados: IngresoFiscalInput[] = [];
  for (const item of ingresos) {
    if (item.deletedAt) continue;
    if (item.occurredAt === undefined) {
      throw new DateError(
        'Cada ingreso activo requiere occurredAt con offset explícito en conciliación trimestral',
      );
    }
    const mesItem = monthKeyOf(item.occurredAt);
    if (setMesesEvaluados.size === 0 || setMesesEvaluados.has(mesItem)) {
      ingresosFiltrados.push(item);
    }
  }

  const deduccionMapa = new Map<MonthKey, number>();
  if (deduccionesPorMes !== undefined) {
    for (const [m, monto] of Object.entries(deduccionesPorMes)) {
      validarMonthKey(m);
      if (setMesesEvaluados.size > 0 && !setMesesEvaluados.has(m)) {
        throw new DateError(
          `El mes "${m}" de deduccionesPorMes no pertenece al periodo conciliado`,
        );
      }
      validarMontoNoNegativo(monto, `Las deducciones de ${m}`);
      deduccionMapa.set(m, monto);
    }
  }

  const ivaAcredMapa = new Map<MonthKey, number>();
  if (ivaAcreditablePorMes !== undefined) {
    for (const [m, monto] of Object.entries(ivaAcreditablePorMes)) {
      validarMonthKey(m);
      if (setMesesEvaluados.size > 0 && !setMesesEvaluados.has(m)) {
        throw new DateError(
          `El mes "${m}" de ivaAcreditablePorMes no pertenece al periodo conciliado`,
        );
      }
      validarMontoNoNegativo(monto, `El IVA acreditable de ${m}`);
      ivaAcredMapa.set(m, monto);
    }
  }

  const deduccionesTotales =
    deduccionesAutorizadasTrimestreCents !== undefined
      ? deduccionesAutorizadasTrimestreCents
      : sumCents([...deduccionMapa.values()]);
  const ivaAcreditableTotal =
    ivaAcreditableTrimestreCents !== undefined
      ? ivaAcreditableTrimestreCents
      : sumCents([...ivaAcredMapa.values()]);

  validarMontoNoNegativo(
    deduccionesTotales,
    'Las deducciones autorizadas del trimestre',
  );
  validarMontoNoNegativo(
    ivaAcreditableTotal,
    'El IVA acreditable del trimestre',
  );

  const pagosPorMes = new Map<MonthKey, { isr: number; iva: number }>();
  if (pagosProvisionales !== undefined) {
    for (const pago of pagosProvisionales) {
      validarMonthKey(pago.mes);
      if (setMesesEvaluados.size > 0 && !setMesesEvaluados.has(pago.mes)) {
        throw new DateError(
          `El pago provisional del mes "${pago.mes}" no pertenece al periodo conciliado`,
        );
      }
      validarMontoNoNegativo(
        pago.isrPagadoCents,
        `El ISR provisional pagado en ${pago.mes}`,
      );
      const ivaPagado = pago.ivaPagadoCents ?? 0;
      validarMontoNoNegativo(
        ivaPagado,
        `El IVA provisional pagado en ${pago.mes}`,
      );
      const previo = pagosPorMes.get(pago.mes) ?? { isr: 0, iva: 0 };
      pagosPorMes.set(pago.mes, {
        isr: sumCents([previo.isr, pago.isrPagadoCents]),
        iva: sumCents([previo.iva, ivaPagado]),
      });
    }
  }

  const isrPagadoDirecto = isrProvisionalPagadoTotalCents ?? 0;
  const ivaPagadoDirecto = ivaProvisionalPagadoTotalCents ?? 0;
  validarMontoNoNegativo(isrPagadoDirecto, 'El ISR provisional pagado total');
  validarMontoNoNegativo(ivaPagadoDirecto, 'El IVA provisional pagado total');

  const isrProvisionalPagadoCents =
    pagosProvisionales !== undefined
      ? sumCents([...pagosPorMes.values()].map((p) => p.isr))
      : isrPagadoDirecto;
  const ivaProvisionalPagadoCents =
    pagosProvisionales !== undefined
      ? sumCents([...pagosPorMes.values()].map((p) => p.iva))
      : ivaPagadoDirecto;
  const totalProvisionalPagadoCents = sumCents([
    isrProvisionalPagadoCents,
    ivaProvisionalPagadoCents,
  ]);

  const provisionConsolidada = estimarProvisionFiscal({
    ingresos: ingresosFiltrados,
    regimen,
    mesesPeriodo,
    modoMontoDefault,
    tasaIvaDefaultBps,
    aplicaRetencionPersonaMoralDefault,
    ...(tasaRetencionIsrDefaultBps !== undefined
      ? { tasaRetencionIsrDefaultBps }
      : {}),
    ...(tasaRetencionIvaSobreIvaDefaultBps !== undefined
      ? { tasaRetencionIvaSobreIvaDefaultBps }
      : {}),
    ...(tasaIsrFijaBps !== undefined ? { tasaIsrFijaBps } : {}),
    deduccionesAutorizadasCents: deduccionesTotales,
    ivaAcreditableCents: ivaAcreditableTotal,
    ...(tablaResico !== undefined ? { tablaResico } : {}),
    ...(tablaProgresiva !== undefined ? { tablaProgresiva } : {}),
  });

  const isrNetoObligacionTrimestralCents =
    provisionConsolidada.isrNetoPorPagarCents;
  const ivaNetoObligacionTrimestralCents =
    provisionConsolidada.ivaNetoPorPagarCents;
  const obligacionNetaTotalTrimestralCents =
    provisionConsolidada.provisionTotalPorPagarCents;

  const deltaIsrTrimestralCents =
    isrNetoObligacionTrimestralCents - isrProvisionalPagadoCents;
  const deltaIvaTrimestralCents =
    ivaNetoObligacionTrimestralCents - ivaProvisionalPagadoCents;
  const deltaTotalTrimestralCents =
    deltaIsrTrimestralCents + deltaIvaTrimestralCents;

  const faltantePorPagarCents = Math.max(0, deltaTotalTrimestralCents);
  const saldoAFavorCents = Math.max(0, -deltaTotalTrimestralCents);

  const estadoAjuste: EstadoAjusteTrimestral =
    deltaTotalTrimestralCents === 0
      ? 'al_corriente'
      : deltaTotalTrimestralCents > 0
        ? 'faltante_por_enterar'
        : 'saldo_a_favor';

  const brechaSubcuentaCents = Math.max(
    0,
    faltantePorPagarCents - reservaActualSubcuentaCents,
  );
  const excedenteLiberableSubcuentaCents = Math.max(
    0,
    reservaActualSubcuentaCents - faltantePorPagarCents,
  );

  const desviacionProvisionalBps =
    obligacionNetaTotalTrimestralCents === 0
      ? 0
      : dividirSignedHalfUp(
          BigInt(deltaTotalTrimestralCents) * BPS_CIEN_PORCIENTO,
          BigInt(obligacionNetaTotalTrimestralCents),
        );

  const detalleMensual: DetalleMesAjusteTrimestral[] = mesesEvaluados.map((m) => {
    const provMes = estimarProvisionFiscal({
      ingresos: ingresosFiltrados,
      regimen,
      mes: m,
      mesesPeriodo: 1,
      modoMontoDefault,
      tasaIvaDefaultBps,
      aplicaRetencionPersonaMoralDefault,
      ...(tasaRetencionIsrDefaultBps !== undefined
        ? { tasaRetencionIsrDefaultBps }
        : {}),
      ...(tasaRetencionIvaSobreIvaDefaultBps !== undefined
        ? { tasaRetencionIvaSobreIvaDefaultBps }
        : {}),
      ...(tasaIsrFijaBps !== undefined ? { tasaIsrFijaBps } : {}),
      deduccionesAutorizadasCents: deduccionMapa.get(m) ?? 0,
      ivaAcreditableCents: ivaAcredMapa.get(m) ?? 0,
      ...(tablaResico !== undefined ? { tablaResico } : {}),
      ...(tablaProgresiva !== undefined ? { tablaProgresiva } : {}),
    });

    const pagado = pagosPorMes.get(m) ?? { isr: 0, iva: 0 };
    return {
      mes: m,
      ingresoSubtotalCents: provMes.ingresoSubtotalTotalCents,
      ivaTrasladadoCents: provMes.ivaTrasladadoTotalCents,
      isrNetoEstimadoMesCents: provMes.isrNetoPorPagarCents,
      ivaNetoEstimadoMesCents: provMes.ivaNetoPorPagarCents,
      isrProvisionalPagadoCents: pagado.isr,
      ivaProvisionalPagadoCents: pagado.iva,
      deltaIsrMesCents: provMes.isrNetoPorPagarCents - pagado.isr,
      deltaIvaMesCents: provMes.ivaNetoPorPagarCents - pagado.iva,
    };
  });

  return {
    trimestre: trimestre ?? null,
    mesesEvaluados,
    mesesPeriodo,
    estadoAjuste,
    provisionConsolidada,
    isrNetoObligacionTrimestralCents,
    ivaNetoObligacionTrimestralCents,
    obligacionNetaTotalTrimestralCents,
    isrProvisionalPagadoCents,
    ivaProvisionalPagadoCents,
    totalProvisionalPagadoCents,
    deltaIsrTrimestralCents,
    deltaIvaTrimestralCents,
    deltaTotalTrimestralCents,
    faltantePorPagarCents,
    saldoAFavorCents,
    reservaActualSubcuentaCents,
    brechaSubcuentaCents,
    excedenteLiberableSubcuentaCents,
    desviacionProvisionalBps,
    detalleMensual,
  };
}

/**
 * Integra la provisión fiscal con las métricas de volatilidad y excedente de
 * `IncomeVolatilityEngine`, recalculando el ingreso neto real (línea base y
 * conservador), el riesgo no lineal de salto de tramo (`+1 sigma`), la
 * capacidad real de aporte al colchón suavizador y el excedente libre hacia
 * metas patrimoniales.
 */
export function integrarProvisionFiscalConVolatilidad(
  params: ParametrosIntegracionFiscalVolatilidad,
): ResultadoIntegracionFiscalVolatilidad {
  const {
    analisisVolatilidad: analisisPrevio,
    parametrosVolatilidad,
    regimen,
    modoMontoDefault = 'bruto_con_iva',
    tasaIvaDefaultBps = 0,
    aplicaRetencionPersonaMoralDefault = false,
    tasaRetencionIsrDefaultBps,
    tasaRetencionIvaSobreIvaDefaultBps,
    tasaIsrFijaBps,
    deduccionesMensualesCents = 0,
    ivaAcreditableMensualCents = 0,
    tablaResico,
    tablaProgresiva,
    gastoEsencialMensualCents = 0,
    reservaFiscalActualCents = 0,
    porcentajeExcedenteLibreAMetasBps = 10_000,
  } = params;

  if (
    (analisisPrevio !== undefined && parametrosVolatilidad !== undefined) ||
    (analisisPrevio === undefined && parametrosVolatilidad === undefined)
  ) {
    throw new MoneyError(
      'Especifique exactamente uno de analisisVolatilidad o parametrosVolatilidad',
    );
  }

  validarMontoNoNegativo(
    deduccionesMensualesCents,
    'Las deducciones mensuales estimadas',
  );
  validarMontoNoNegativo(
    ivaAcreditableMensualCents,
    'El IVA acreditable mensual estimado',
  );
  validarMontoNoNegativo(
    gastoEsencialMensualCents,
    'El gasto esencial mensual',
  );
  validarMontoNoNegativo(reservaFiscalActualCents, 'La reserva fiscal actual');
  validarTasaBps(
    porcentajeExcedenteLibreAMetasBps,
    'El porcentaje de excedente libre a metas',
  );

  const analisisVolatilidad =
    analisisPrevio ?? analizarVolatilidadIngresos(parametrosVolatilidad!);

  const estimarMensual = (montoCents: number): ResultadoProvisionFiscal =>
    estimarProvisionFiscal({
      ingresos: [{ amountCents: montoCents }],
      regimen,
      mesesPeriodo: 1,
      modoMontoDefault,
      tasaIvaDefaultBps,
      aplicaRetencionPersonaMoralDefault,
      ...(tasaRetencionIsrDefaultBps !== undefined
        ? { tasaRetencionIsrDefaultBps }
        : {}),
      ...(tasaRetencionIvaSobreIvaDefaultBps !== undefined
        ? { tasaRetencionIvaSobreIvaDefaultBps }
        : {}),
      ...(tasaIsrFijaBps !== undefined ? { tasaIsrFijaBps } : {}),
      deduccionesAutorizadasCents: deduccionesMensualesCents,
      ivaAcreditableCents: ivaAcreditableMensualCents,
      ...(tablaResico !== undefined ? { tablaResico } : {}),
      ...(tablaProgresiva !== undefined ? { tablaProgresiva } : {}),
    });

  const ingresoBrutoBaselineMensualCents =
    analisisVolatilidad.ingresoBasePonderadoCents;
  const ingresoBrutoConservadorMensualCents =
    analisisVolatilidad.recomendacionColchon.ingresoConservadorMensualCents;
  const ingresoPicoUnaSigmaCents = sumCents([
    ingresoBrutoBaselineMensualCents,
    analisisVolatilidad.desviacionEstandarCents,
  ]);

  const provisionBaselineMensual = estimarMensual(
    ingresoBrutoBaselineMensualCents,
  );
  const provisionConservadoraMensual = estimarMensual(
    ingresoBrutoConservadorMensualCents,
  );
  const provisionPicoUnaSigma = estimarMensual(ingresoPicoUnaSigmaCents);

  const ingresoNetoBaselineMensualCents =
    provisionBaselineMensual.ingresoNetoDisponibleCents;
  const ingresoNetoConservadorMensualCents =
    provisionConservadoraMensual.ingresoNetoDisponibleCents;

  const provisionFiscalBaselineMensualCents =
    provisionBaselineMensual.provisionTotalPorPagarCents;
  const provisionFiscalConservadoraMensualCents =
    provisionConservadoraMensual.provisionTotalPorPagarCents;

  const impactoFiscalPicoUnaSigmaCents = Math.max(
    0,
    provisionPicoUnaSigma.isrCausadoCents -
      provisionBaselineMensual.isrCausadoCents,
  );
  const deltaBaseGravablePico = Math.max(
    0,
    provisionPicoUnaSigma.baseGravableIsrCents -
      provisionBaselineMensual.baseGravableIsrCents,
  );
  const extraIsrLinealBaseline =
    deltaBaseGravablePico === 0 ||
    provisionBaselineMensual.tasaEfectivaIsrBps === 0
      ? 0
      : dividirHalfUp(
          BigInt(deltaBaseGravablePico) *
            BigInt(provisionBaselineMensual.tasaEfectivaIsrBps),
          BPS_CIEN_PORCIENTO,
        );
  const sobrecostoEscalonVolatilidadCents = Math.max(
    0,
    impactoFiscalPicoUnaSigmaCents - extraIsrLinealBaseline,
  );

  const colchonFiscalRecomendadoCents = sumCents([
    provisionFiscalBaselineMensualCents,
    sobrecostoEscalonVolatilidadCents,
  ]);
  const brechaColchonFiscalCents = Math.max(
    0,
    colchonFiscalRecomendadoCents - reservaFiscalActualCents,
  );

  const excedenteBrutoSinImpuestosCents = Math.max(
    0,
    provisionBaselineMensual.flujoEfectivoRecibidoCents -
      gastoEsencialMensualCents,
  );
  const excedenteNetoPostImpuestosCents = Math.max(
    0,
    ingresoNetoBaselineMensualCents - gastoEsencialMensualCents,
  );
  const sobreestimacionExcedenteSinImpuestosCents = Math.max(
    0,
    excedenteBrutoSinImpuestosCents - excedenteNetoPostImpuestosCents,
  );
  const deficitBaselinePostImpuestosCents = Math.max(
    0,
    gastoEsencialMensualCents - ingresoNetoBaselineMensualCents,
  );
  const excedenteConservadorPostImpuestosCents = Math.max(
    0,
    ingresoNetoConservadorMensualCents - gastoEsencialMensualCents,
  );

  const aporteSuavizadorOriginalVolatilidadCents =
    analisisVolatilidad.recomendacionColchon.aporteSuavizadorMensualCents;
  const aporteSuavizadorViablePostImpuestosCents = Math.min(
    excedenteNetoPostImpuestosCents,
    aporteSuavizadorOriginalVolatilidadCents,
  );
  const excedenteLibreFinalCents =
    excedenteNetoPostImpuestosCents - aporteSuavizadorViablePostImpuestosCents;

  const montoSugeridoMetasCents =
    excedenteLibreFinalCents === 0 || porcentajeExcedenteLibreAMetasBps === 0
      ? 0
      : dividirHalfUp(
          BigInt(excedenteLibreFinalCents) *
            BigInt(porcentajeExcedenteLibreAMetasBps),
          BPS_CIEN_PORCIENTO,
        );
  const montoSugeridoLiquidezLibreCents =
    excedenteLibreFinalCents - montoSugeridoMetasCents;

  const presupuestoMensualSeguroPostImpuestosCents = Math.min(
    ingresoNetoConservadorMensualCents,
    Math.max(
      0,
      ingresoNetoBaselineMensualCents - aporteSuavizadorViablePostImpuestosCents,
    ),
  );

  const coberturaEsencialConservadoraPostImpuestosBps =
    gastoEsencialMensualCents === 0
      ? 10_000
      : dividirHalfUp(
          BigInt(ingresoNetoConservadorMensualCents) * BPS_CIEN_PORCIENTO,
          BigInt(gastoEsencialMensualCents),
        );
  const alertaRiesgoSustentoPostImpuestos =
    gastoEsencialMensualCents > 0 &&
    ingresoNetoConservadorMensualCents < gastoEsencialMensualCents;

  return {
    analisisVolatilidad,
    provisionBaselineMensual,
    provisionConservadoraMensual,
    provisionPicoUnaSigma,
    ingresoBrutoBaselineMensualCents,
    ingresoNetoBaselineMensualCents,
    ingresoBrutoConservadorMensualCents,
    ingresoNetoConservadorMensualCents,
    provisionFiscalBaselineMensualCents,
    provisionFiscalConservadoraMensualCents,
    impactoFiscalPicoUnaSigmaCents,
    sobrecostoEscalonVolatilidadCents,
    colchonFiscalRecomendadoCents,
    reservaFiscalActualCents,
    brechaColchonFiscalCents,
    gastoEsencialMensualCents,
    excedenteBrutoSinImpuestosCents,
    excedenteNetoPostImpuestosCents,
    sobreestimacionExcedenteSinImpuestosCents,
    deficitBaselinePostImpuestosCents,
    excedenteConservadorPostImpuestosCents,
    aporteSuavizadorOriginalVolatilidadCents,
    aporteSuavizadorViablePostImpuestosCents,
    excedenteLibreFinalCents,
    montoSugeridoMetasCents,
    montoSugeridoLiquidezLibreCents,
    presupuestoMensualSeguroPostImpuestosCents,
    coberturaEsencialConservadoraPostImpuestosBps,
    alertaRiesgoSustentoPostImpuestos,
  };
}

/**
 * Fachada cohesiva del motor de provisión fiscal y reserva de ingresos.
 */
export const TaxProvisionEngine = {
  desglosarIngreso: desglosarIngresoConIva,
  calcularIsr: calcularIsrPorRegimen,
  estimar: estimarProvisionFiscal,
  asignarSubcuentas: asignarReservaFiscalMultiDeposito,
  conciliarTrimestre: conciliarAjusteTrimestralFiscal,
  integrarConVolatilidad: integrarProvisionFiscalConVolatilidad,
} as const;
