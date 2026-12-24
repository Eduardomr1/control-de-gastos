/**
 * Contratos tipados, códigos de validación y primitivas matemáticas enteras
 * (`centavos` y `bps` sobre `BigInt`) para el motor de decisión de compras en
 * parcialidades (`Contado` vs `MSI` vs `Financiado CAT`).
 *
 * Toda la aritmética financiera opera estrictamente en enteros sin punto
 * flotante ni llamadas a `Math.round` (BUG-001) y manipula meses calendario
 * mediante aritmética entera local sin conversión UTC (BUG-002).
 */

import { DateError, type MonthKey } from '@/shared/lib/date';
import { assertCents, MoneyError } from '@/shared/lib/money';

export const BPS_CIEN_PORCIENTO_PARCIALIDADES = 10_000n;
export const ESCALA_FACTOR_PARCIALIDADES = 1_000_000_000_000n;
export const MAX_MESES_PARCIALIDADES = 120;
export const MAX_TASA_ANUAL_PARCIALIDADES_BPS = 50_000;

const DIVISOR_INTERES_MENSUAL_NOMINAL = BPS_CIEN_PORCIENTO_PARCIALIDADES * 12n;
const MONTH_KEY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export type TipoOpcionCompra = 'contado' | 'msi' | 'financiado';

export type InstallmentValidationErrorCode =
  | 'MONTO_INVALIDO'
  | 'PLAZO_INVALIDO'
  | 'TASA_BPS_INVALIDA'
  | 'ENGANCHE_EXCEDE_PRECIO'
  | 'DESCUENTO_EXCEDE_PRECIO'
  | 'OPCIONES_VACIAS'
  | 'OPCION_DUPLICADA'
  | 'IDENTIFICADOR_VACIO'
  | 'TIPO_OPCION_INVALIDO'
  | 'CONFIGURACION_FINANCIAMIENTO_INVALIDA'
  | 'PRESUPUESTO_INVALIDO'
  | 'FECHA_INVALIDA';

export interface InstallmentValidationIssue {
  readonly code: InstallmentValidationErrorCode;
  readonly field: string;
  readonly message: string;
}

export interface ResultadoValidacionParcialidades {
  readonly valido: boolean;
  readonly errores: readonly InstallmentValidationIssue[];
}

/** Error de dominio con código estructurado para rechazos de entrada del motor. */
export class InstallmentValidationError extends MoneyError {
  readonly code: InstallmentValidationErrorCode;
  readonly field: string;

  constructor(
    code: InstallmentValidationErrorCode,
    field: string,
    message: string,
  ) {
    super(message);
    this.name = 'InstallmentValidationError';
    this.code = code;
    this.field = field;
  }
}

export interface OpcionPagoContado {
  readonly id: string;
  readonly nombre?: string | undefined;
  readonly tipo: 'contado';
  /** Precio base alternativo para esta opción en centavos (si difiere del precio lista). */
  readonly precioOpcionCents?: number | undefined;
  /** Descuento directo en centavos (`>= 0`). */
  readonly descuentoCents?: number | undefined;
  /** Descuento porcentual en puntos básicos (`0..10_000`). */
  readonly descuentoBps?: number | undefined;
  /** Bonificación/cashback porcentual sobre el precio neto en `bps` (`0..10_000`). */
  readonly cashbackBps?: number | undefined;
  /** Bonificación/cashback fijo adicional en centavos (`>= 0`). */
  readonly cashbackFijoCents?: number | undefined;
  /** Comisión adicional por método de pago en centavos (`>= 0`). */
  readonly comisionCents?: number | undefined;
}

export interface OpcionPagoMsi {
  readonly id: string;
  readonly nombre?: string | undefined;
  readonly tipo: 'msi';
  /** Plazo en meses (`1..120`). */
  readonly meses: number;
  /** Precio base alternativo para esta opción en centavos (si difiere del precio lista). */
  readonly precioOpcionCents?: number | undefined;
  /** Enganche inicial pagado en el mes 0 en centavos (`>= 0`). */
  readonly engancheCents?: number | undefined;
  /** Descuento directo en centavos (`>= 0`). */
  readonly descuentoCents?: number | undefined;
  /** Descuento porcentual en puntos básicos (`0..10_000`). */
  readonly descuentoBps?: number | undefined;
  /** Bonificación bancaria o cashback porcentual en `bps` (`0..10_000`). */
  readonly cashbackBps?: number | undefined;
  /** Bonificación fija adicional en centavos (`>= 0`). */
  readonly cashbackFijoCents?: number | undefined;
  /** Comisión fija de apertura o administración pagada al inicio en centavos (`>= 0`). */
  readonly comisionAperturaCents?: number | undefined;
  /** Comisión porcentual sobre el monto financiado pagada al inicio en `bps` (`0..10_000`). */
  readonly comisionAperturaBps?: number | undefined;
  /** Si `true`, la primera cuota ocurre en el mes 0 (por defecto `false`, mes 1..N). */
  readonly primerPagoEnMesCero?: boolean | undefined;
}

export interface OpcionPagoFinanciado {
  readonly id: string;
  readonly nombre?: string | undefined;
  readonly tipo: 'financiado';
  /** Plazo en meses (`1..120`). */
  readonly meses: number;
  /** Tasa ordinaria anual nominal (APR) en `bps` (`0..50_000`). */
  readonly tasaAnualBps?: number | undefined;
  /** CAT efectivo anual en `bps` (`0..50_000`), usado si no se especifica `tasaAnualBps`. */
  readonly catAnualBps?: number | undefined;
  /** Cuota mensual fija cotizada directamente en centavos (mutuamente excluyente con tasas). */
  readonly pagoMensualFijoCents?: number | undefined;
  /** Precio base alternativo para esta opción en centavos (si difiere del precio lista). */
  readonly precioOpcionCents?: number | undefined;
  /** Enganche inicial pagado en el mes 0 en centavos (`>= 0`). */
  readonly engancheCents?: number | undefined;
  /** Descuento directo en centavos (`>= 0`). */
  readonly descuentoCents?: number | undefined;
  /** Descuento porcentual en puntos básicos (`0..10_000`). */
  readonly descuentoBps?: number | undefined;
  /** Bonificación/cashback porcentual en `bps` (`0..10_000`). */
  readonly cashbackBps?: number | undefined;
  /** Bonificación/cashback fijo adicional en centavos (`>= 0`). */
  readonly cashbackFijoCents?: number | undefined;
  /** Comisión fija de apertura pagada en el mes 0 en centavos (`>= 0`). */
  readonly comisionAperturaCents?: number | undefined;
  /** Comisión porcentual de apertura sobre el monto financiado en `bps` (`0..10_000`). */
  readonly comisionAperturaBps?: number | undefined;
  /** Seguro o cargo administrativo mensual adicional en centavos (`>= 0`). */
  readonly seguroMensualCents?: number | undefined;
  /** Si `true`, la primera cuota ocurre en el mes 0 (por defecto `false`, mes 1..N). */
  readonly primerPagoEnMesCero?: boolean | undefined;
}

export type OpcionCompraParcialidades =
  | OpcionPagoContado
  | OpcionPagoMsi
  | OpcionPagoFinanciado;

export interface ParametrosCompraParcialidades {
  /** Precio de lista de referencia de la compra en centavos (`> 0`). */
  readonly precioListaCents: number;
  /**
   * Rendimiento líquido anual alternativo (ej. CETES / cuenta remunerada) en `bps`
   * (`0..50_000`) utilizado para descontar flujos futuros a valor presente (VPN).
   */
  readonly rendimientoLiquidoAnualBps: number;
  /** Inflación anual esperada en `bps` (`0..50_000`). Por defecto `0`. */
  readonly inflacionAnualBps?: number | undefined;
  /** Retención o impuesto sobre rendimientos líquidos en `bps` (`0..10_000`). Por defecto `0`. */
  readonly tasaImpuestoRendimientoBps?: number | undefined;
  /** Opciones candidatas a comparar (`Contado`, `MSI`, `Financiado`). */
  readonly opciones: readonly OpcionCompraParcialidades[];
  /** Tope mensual de presupuesto disponible para parcialidades en centavos (`>= 0`). */
  readonly presupuestoMensualDisponibleCents?: number | undefined;
  /** Mes calendario inicial opcional (`YYYY-MM`) para etiquetar el cronograma. */
  readonly mesInicio?: MonthKey | undefined;
  /** Margen en centavos dentro del cual dos VPN se consideran empate técnico. Por defecto `0`. */
  readonly umbralIndiferenciaNpvCents?: number | undefined;
}

export interface FilaCalendarioParcialidad {
  /** `0` para desembolso inicial (contado/enganche/comisión), `1..N` para cuotas. */
  readonly cuotaNumero: number;
  /** Mes de flujo descontado en el VPN (`0` = hoy, `1..N` = meses futuros). */
  readonly mesOffset: number;
  /** Mes calendario `YYYY-MM` si se proporcionó `mesInicio`, o `null`. */
  readonly mes: MonthKey | null;
  readonly saldoInicialCents: number;
  readonly pagoCapitalCents: number;
  readonly interesCents: number;
  readonly cargoAdicionalCents: number;
  /** Parte correspondiente a la cuota del crédito (`pagoCapitalCents + interesCents`). */
  readonly pagoParcialidadCents: number;
  /** Flujo total desembolsado en la fila (`pagoParcialidadCents + cargoAdicionalCents`). */
  readonly cuotaTotalCents: number;
  readonly saldoFinalCents: number;
  /** Valor presente del flujo descontado al rendimiento líquido neto en centavos. */
  readonly valorPresenteCents: number;
  /** Poder adquisitivo real del flujo deflactado por inflación en centavos. */
  readonly valorRealCents: number;
}

export type CodigoRazonRecomendacionParcialidades =
  | 'MENOR_VPN_NETO'
  | 'RENDIMIENTO_SUPERA_DESCUENTO_CONTADO'
  | 'DESCUENTO_CONTADO_SUPERA_OPORTUNIDAD'
  | 'COSTO_FINANCIAMIENTO_EXCEDE_OPORTUNIDAD'
  | 'BENEFICIO_BONIFICACION_CASHBACK'
  | 'EMPATE_TECNICO_DENTRO_DE_UMBRAL'
  | 'EXCEDE_PRESUPUESTO_MENSUAL'
  | 'INFLACION_EROSIONA_CUOTA_FIJA';

export interface OpcionEvaluadaParcialidades {
  readonly id: string;
  readonly nombre: string;
  readonly tipo: TipoOpcionCompra;
  readonly meses: number;
  readonly posicionRanking: number;
  readonly esRecomendada: boolean;
  readonly precioBaseCents: number;
  readonly descuentoAplicadoCents: number;
  readonly precioNetoCents: number;
  readonly engancheCents: number;
  readonly principalFinanciadoCents: number;
  readonly comisionAperturaTotalCents: number;
  readonly cargosAdicionalesTotalesCents: number;
  readonly totalInteresesCents: number;
  /** Suma exacta de las parcialidades periódicas (`principalFinanciado + intereses`). */
  readonly totalFinanciadoConInteresesCents: number;
  readonly bonificacionCashbackCents: number;
  readonly costoBrutoNominalCents: number;
  readonly costoNetoNominalCents: number;
  readonly desembolsoInicialMesCeroCents: number;
  readonly cuotaMensualBaseCents: number;
  readonly cuotaMensualMaximaCents: number;
  readonly pagoMensualTotalMaximoCents: number;
  readonly npvCostoBrutoCents: number;
  readonly npvCashbackCents: number;
  readonly npvCostoNetoCents: number;
  readonly costoRealInflacionCents: number;
  readonly ventajaTiempoValorCents: number;
  /** Diferencia en VPN neto frente a la mejor opción de contado (`> 0` = mejor que contado). */
  readonly ahorroNpvVsContadoCents: number | null;
  /** Rendimiento anual neto mínimo (`bps`) para empatar al mejor contado, o `null`. */
  readonly rendimientoIndiferenciaVsContadoBps: number | null;
  /** Sobrecosto anualizado efectivo aproximado sobre el precio neto en `bps`. */
  readonly tasaCostoNominalSobrePrecioNetoBps: number;
  readonly excedePresupuestoMensual: boolean | null;
  readonly razones: readonly CodigoRazonRecomendacionParcialidades[];
  readonly cronograma: readonly FilaCalendarioParcialidad[];
}

export interface ResultadoEvaluacionParcialidades {
  readonly precioListaCents: number;
  readonly rendimientoLiquidoBrutoBps: number;
  readonly rendimientoLiquidoNetoBps: number;
  readonly inflacionAnualBps: number;
  readonly tasaImpuestoRendimientoBps: number;
  readonly presupuestoMensualDisponibleCents: number | null;
  readonly opcionRecomendada: OpcionEvaluadaParcialidades;
  readonly mejorContadoId: string | null;
  readonly mejorMsiId: string | null;
  readonly mejorFinanciadoId: string | null;
  readonly diferenciaNpvContraSegundoCents: number;
  readonly ahorroNpvVsPeorCents: number;
  readonly esEmpatePractico: boolean;
  readonly razonesPrincipales: readonly CodigoRazonRecomendacionParcialidades[];
  readonly resumenRecomendacion: string;
  readonly opcionesOrdenadas: readonly OpcionEvaluadaParcialidades[];
}

/**
 * División entera no negativa con redondeo *half-up* (`>= 0.5` sube) mediante `BigInt`.
 */
export function dividirHalfUpBigInt(
  numerador: bigint,
  denominador: bigint,
): number {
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

/**
 * División entera con signo y redondeo *half-up* simétrico (`0` sin signo negativo).
 */
export function dividirSignedHalfUpBigInt(
  numerador: bigint,
  denominador: bigint,
): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  const absNum = numerador < 0n ? -numerador : numerador;
  const absRes = dividirHalfUpBigInt(absNum, denominador);
  if (absRes === 0) return 0;
  return numerador < 0n ? -absRes : absRes;
}

/**
 * División entera no negativa redondeada hacia arriba (techo) mediante `BigInt`.
 */
export function dividirTechoBigInt(
  numerador: bigint,
  denominador: bigint,
): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  if (numerador < 0n) {
    throw new MoneyError('El numerador debe ser no negativo');
  }
  if (numerador === 0n) return 0;
  const resultado = Number((numerador + denominador - 1n) / denominador);
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

/**
 * Aplica una tasa en puntos básicos (`bps`) a un monto en centavos enteros
 * utilizando redondeo *half-up* en `BigInt`.
 */
export function aplicarBpsHalfUpCents(
  montoCents: number,
  tasaBps: number,
): number {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError('El monto base no puede ser negativo');
  }
  if (!Number.isSafeInteger(tasaBps) || tasaBps < 0) {
    throw new MoneyError('La tasa en puntos básicos debe ser un entero no negativo');
  }
  if (montoCents === 0 || tasaBps === 0) return 0;
  return dividirHalfUpBigInt(
    BigInt(montoCents) * BigInt(tasaBps),
    BPS_CIEN_PORCIENTO_PARCIALIDADES,
  );
}

/**
 * Calcula la raíz 12-ésima entera escalada a `ESCALA_FACTOR_PARCIALIDADES` (`10^12`)
 * mediante búsqueda binaria en `BigInt`, obteniendo el factor mensual compuesto exacto.
 */
export function calcularFactorMensualDesdeAnualEscala(
  tasaAnualBps: number,
): bigint {
  if (
    !Number.isSafeInteger(tasaAnualBps) ||
    tasaAnualBps < 0 ||
    tasaAnualBps > MAX_TASA_ANUAL_PARCIALIDADES_BPS
  ) {
    throw new MoneyError(
      `La tasa anual en bps debe ser un entero entre 0 y ${MAX_TASA_ANUAL_PARCIALIDADES_BPS}`,
    );
  }
  if (tasaAnualBps === 0) return ESCALA_FACTOR_PARCIALIDADES;

  const escala12 = ESCALA_FACTOR_PARCIALIDADES ** 12n;
  const objetivo =
    escala12 * (BPS_CIEN_PORCIENTO_PARCIALIDADES + BigInt(tasaAnualBps));

  let lo = ESCALA_FACTOR_PARCIALIDADES;
  let hi = ESCALA_FACTOR_PARCIALIDADES * 2n;

  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n;
    if (mid ** 12n * BPS_CIEN_PORCIENTO_PARCIALIDADES <= objetivo) {
      lo = mid;
    } else {
      hi = mid - 1n;
    }
  }

  const diffLo = objetivo - lo ** 12n * BPS_CIEN_PORCIENTO_PARCIALIDADES;
  const diffHi = (lo + 1n) ** 12n * BPS_CIEN_PORCIENTO_PARCIALIDADES - objetivo;
  return diffHi < diffLo ? lo + 1n : lo;
}

/**
 * Avanza un índice acumulado multiplicándolo por un factor mensual escalado a `10^12`.
 */
export function avanzarIndiceEscala(
  indiceActual: bigint,
  factorMensualEscala: bigint,
): bigint {
  return (
    (indiceActual * factorMensualEscala + ESCALA_FACTOR_PARCIALIDADES / 2n) /
    ESCALA_FACTOR_PARCIALIDADES
  );
}

/**
 * Deriva la tasa de rendimiento líquido anual neta después de retención fiscal en `bps`.
 */
export function calcularTasaNetaRendimientoBps(
  rendimientoBrutoBps: number,
  impuestoRendimientoBps: number = 0,
): number {
  if (
    !Number.isSafeInteger(rendimientoBrutoBps) ||
    rendimientoBrutoBps < 0 ||
    rendimientoBrutoBps > MAX_TASA_ANUAL_PARCIALIDADES_BPS
  ) {
    throw new MoneyError(
      `El rendimiento bruto en bps debe estar entre 0 y ${MAX_TASA_ANUAL_PARCIALIDADES_BPS}`,
    );
  }
  if (
    !Number.isSafeInteger(impuestoRendimientoBps) ||
    impuestoRendimientoBps < 0 ||
    impuestoRendimientoBps > 10_000
  ) {
    throw new MoneyError('El impuesto sobre rendimiento en bps debe estar entre 0 y 10000');
  }
  return dividirHalfUpBigInt(
    BigInt(rendimientoBrutoBps) *
      (BPS_CIEN_PORCIENTO_PARCIALIDADES - BigInt(impuestoRendimientoBps)),
    BPS_CIEN_PORCIENTO_PARCIALIDADES,
  );
}

/**
 * Calcula el interés mensual sobre `saldoCents` bajo tasa nominal anual (`APR / 12`)
 * o efectiva anual (`CAT` convertida vía raíz 12-ésima exacta en `BigInt`).
 */
export function calcularInteresMensualParcialidadCents(
  saldoCents: number,
  tasaAnualBps: number,
  modoTasa: 'nominal' | 'efectiva_cat' = 'nominal',
): number {
  assertCents(saldoCents);
  if (saldoCents < 0) {
    throw new MoneyError('El saldo no puede ser negativo');
  }
  if (
    !Number.isSafeInteger(tasaAnualBps) ||
    tasaAnualBps < 0 ||
    tasaAnualBps > MAX_TASA_ANUAL_PARCIALIDADES_BPS
  ) {
    throw new MoneyError(
      `La tasa anual en bps debe estar entre 0 y ${MAX_TASA_ANUAL_PARCIALIDADES_BPS}`,
    );
  }
  if (saldoCents === 0 || tasaAnualBps === 0) return 0;

  if (modoTasa === 'nominal') {
    return dividirHalfUpBigInt(
      BigInt(saldoCents) * BigInt(tasaAnualBps),
      DIVISOR_INTERES_MENSUAL_NOMINAL,
    );
  }

  const factorMensual = calcularFactorMensualDesdeAnualEscala(tasaAnualBps);
  return dividirHalfUpBigInt(
    BigInt(saldoCents) * (factorMensual - ESCALA_FACTOR_PARCIALIDADES),
    ESCALA_FACTOR_PARCIALIDADES,
  );
}

/** Valida un `MonthKey` (`YYYY-MM`) sin construir un `Date` UTC (BUG-002). */
export function validarMonthKeyParcialidades(mes: MonthKey): {
  readonly anio: number;
  readonly mes: number;
} {
  const match = MONTH_KEY_RE.exec(mes);
  if (!match) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }
  return { anio: Number(match[1]), mes: Number(match[2]) };
}

/** Suma `offsetMeses` (`>= 0`) a un `MonthKey` usando aritmética entera local. */
export function sumarMesesMonthKey(
  mesInicio: MonthKey,
  offsetMeses: number,
): MonthKey {
  if (!Number.isInteger(offsetMeses) || offsetMeses < 0) {
    throw new DateError('El desplazamiento de meses debe ser un entero no negativo');
  }
  const { anio, mes } = validarMonthKeyParcialidades(mesInicio);
  const totalMeses = anio * 12 + (mes - 1) + offsetMeses;
  const nuevoAnio = Math.floor(totalMeses / 12);
  const nuevoMes = (totalMeses % 12) + 1;
  return `${String(nuevoAnio).padStart(4, '0')}-${String(nuevoMes).padStart(2, '0')}`;
}

function esEnteroSeguro(valor: number): boolean {
  return Number.isSafeInteger(valor);
}

function validarMontoOpcional(
  valor: number | undefined,
  field: string,
  minimo: number,
  errores: InstallmentValidationIssue[],
): boolean {
  if (valor === undefined) return true;
  if (!esEnteroSeguro(valor) || valor < minimo) {
    errores.push({
      code: 'MONTO_INVALIDO',
      field,
      message: `${field} debe ser un entero en centavos >= ${minimo}`,
    });
    return false;
  }
  return true;
}

function validarTasaOpcional(
  valor: number | undefined,
  field: string,
  maxBps: number,
  errores: InstallmentValidationIssue[],
): boolean {
  if (valor === undefined) return true;
  if (!esEnteroSeguro(valor) || valor < 0 || valor > maxBps) {
    errores.push({
      code: 'TASA_BPS_INVALIDA',
      field,
      message: `${field} debe ser un entero en bps entre 0 y ${maxBps}`,
    });
    return false;
  }
  return true;
}

/**
 * Valida una opción individual (`contado`, `msi` o `financiado`) contra el
 * `precioListaCents` de referencia sin lanzar excepciones.
 */
export function validarOpcionCompraParcialidades(
  opcion: OpcionCompraParcialidades,
  precioListaCents: number,
): readonly InstallmentValidationIssue[] {
  const errores: InstallmentValidationIssue[] = [];
  const prefijo = opcion.id.trim() !== '' ? `opciones[${opcion.id.trim()}]` : 'opciones[?]';

  if (opcion.id.trim() === '') {
    errores.push({
      code: 'IDENTIFICADOR_VACIO',
      field: `${prefijo}.id`,
      message: 'Cada opción requiere un identificador no vacío',
    });
  }

  const precioListaValido = esEnteroSeguro(precioListaCents) && precioListaCents > 0;
  const precioOpcionValido = validarMontoOpcional(
    opcion.precioOpcionCents,
    `${prefijo}.precioOpcionCents`,
    1,
    errores,
  );
  const descCentsValido = validarMontoOpcional(
    opcion.descuentoCents,
    `${prefijo}.descuentoCents`,
    0,
    errores,
  );
  const descBpsValido = validarTasaOpcional(
    opcion.descuentoBps,
    `${prefijo}.descuentoBps`,
    10_000,
    errores,
  );
  validarTasaOpcional(opcion.cashbackBps, `${prefijo}.cashbackBps`, 10_000, errores);
  validarMontoOpcional(
    opcion.cashbackFijoCents,
    `${prefijo}.cashbackFijoCents`,
    0,
    errores,
  );

  let precioBaseCents = precioListaValido ? precioListaCents : 0;
  if (opcion.precioOpcionCents !== undefined && precioOpcionValido) {
    precioBaseCents = opcion.precioOpcionCents;
  }

  let precioNetoCents = precioBaseCents;
  const tienePrecioBase =
    (opcion.precioOpcionCents !== undefined && precioOpcionValido) ||
    (opcion.precioOpcionCents === undefined && precioListaValido);

  if (tienePrecioBase && descCentsValido && descBpsValido) {
    const descFijo = opcion.descuentoCents ?? 0;
    const descPct = aplicarBpsHalfUpCents(precioBaseCents, opcion.descuentoBps ?? 0);
    const descTotal = descFijo + descPct;
    if (descTotal > precioBaseCents) {
      errores.push({
        code: 'DESCUENTO_EXCEDE_PRECIO',
        field: `${prefijo}.descuentoCents`,
        message: 'El descuento total no puede exceder el precio base de la opción',
      });
    } else {
      precioNetoCents = precioBaseCents - descTotal;
    }
  }

  if (opcion.tipo === 'contado') {
    validarMontoOpcional(opcion.comisionCents, `${prefijo}.comisionCents`, 0, errores);
    return errores;
  }

  if (opcion.tipo !== 'msi' && opcion.tipo !== 'financiado') {
    errores.push({
      code: 'TIPO_OPCION_INVALIDO',
      field: `${prefijo}.tipo`,
      message: `Tipo de opción no soportado: "${String((opcion as { tipo?: unknown }).tipo)}"`,
    });
    return errores;
  }

  const mesesValidos =
    Number.isInteger(opcion.meses) &&
    opcion.meses >= 1 &&
    opcion.meses <= MAX_MESES_PARCIALIDADES;
  if (!mesesValidos) {
    errores.push({
      code: 'PLAZO_INVALIDO',
      field: `${prefijo}.meses`,
      message: `El plazo en meses debe ser un entero entre 1 y ${MAX_MESES_PARCIALIDADES}`,
    });
  }

  const engancheValido = validarMontoOpcional(
    opcion.engancheCents,
    `${prefijo}.engancheCents`,
    0,
    errores,
  );
  if (
    tienePrecioBase &&
    engancheValido &&
    opcion.engancheCents !== undefined &&
    opcion.engancheCents > precioNetoCents
  ) {
    errores.push({
      code: 'ENGANCHE_EXCEDE_PRECIO',
      field: `${prefijo}.engancheCents`,
      message: 'El enganche no puede exceder el precio neto descontado',
    });
  }

  validarMontoOpcional(
    opcion.comisionAperturaCents,
    `${prefijo}.comisionAperturaCents`,
    0,
    errores,
  );
  validarTasaOpcional(
    opcion.comisionAperturaBps,
    `${prefijo}.comisionAperturaBps`,
    10_000,
    errores,
  );

  if (opcion.tipo === 'financiado') {
    const tasaValida = validarTasaOpcional(
      opcion.tasaAnualBps,
      `${prefijo}.tasaAnualBps`,
      MAX_TASA_ANUAL_PARCIALIDADES_BPS,
      errores,
    );
    const catValida = validarTasaOpcional(
      opcion.catAnualBps,
      `${prefijo}.catAnualBps`,
      MAX_TASA_ANUAL_PARCIALIDADES_BPS,
      errores,
    );
    validarMontoOpcional(
      opcion.seguroMensualCents,
      `${prefijo}.seguroMensualCents`,
      0,
      errores,
    );
    const pagoFijoValido = validarMontoOpcional(
      opcion.pagoMensualFijoCents,
      `${prefijo}.pagoMensualFijoCents`,
      1,
      errores,
    );

    const tieneTasa = opcion.tasaAnualBps !== undefined;
    const tieneCat = opcion.catAnualBps !== undefined;
    const tienePagoFijo = opcion.pagoMensualFijoCents !== undefined;

    if (!tieneTasa && !tieneCat && !tienePagoFijo) {
      errores.push({
        code: 'CONFIGURACION_FINANCIAMIENTO_INVALIDA',
        field: `${prefijo}`,
        message:
          'La opción financiada requiere tasaAnualBps, catAnualBps o pagoMensualFijoCents',
      });
    } else if (tienePagoFijo && (tieneTasa || tieneCat)) {
      errores.push({
        code: 'CONFIGURACION_FINANCIAMIENTO_INVALIDA',
        field: `${prefijo}.pagoMensualFijoCents`,
        message:
          'pagoMensualFijoCents es mutuamente excluyente con tasaAnualBps y catAnualBps',
      });
    } else if (
      tienePagoFijo &&
      pagoFijoValido &&
      mesesValidos &&
      tienePrecioBase &&
      engancheValido
    ) {
      const principal = Math.max(0, precioNetoCents - (opcion.engancheCents ?? 0));
      const totalCotizado = BigInt(opcion.pagoMensualFijoCents!) * BigInt(opcion.meses);
      if (totalCotizado < BigInt(principal)) {
        errores.push({
          code: 'CONFIGURACION_FINANCIAMIENTO_INVALIDA',
          field: `${prefijo}.pagoMensualFijoCents`,
          message:
            'El total de pagos fijos cotizados es menor al principal a financiar',
        });
      }
    } else if ((tieneTasa && !tasaValida) || (tieneCat && !catValida)) {
      // Ya registrado en errores de tasa.
    }
  }

  return errores;
}

/**
 * Valida integralmente los parámetros de entrada para `evaluarCompraEnParcialidades`,
 * devolviendo todos los hallazgos tipados sin lanzar excepciones.
 */
export function validarParametrosCompraParcialidades(
  params: ParametrosCompraParcialidades,
): ResultadoValidacionParcialidades {
  const errores: InstallmentValidationIssue[] = [];

  if (!esEnteroSeguro(params.precioListaCents) || params.precioListaCents <= 0) {
    errores.push({
      code: 'MONTO_INVALIDO',
      field: 'precioListaCents',
      message: 'precioListaCents debe ser un entero en centavos mayor a cero',
    });
  }

  if (
    !esEnteroSeguro(params.rendimientoLiquidoAnualBps) ||
    params.rendimientoLiquidoAnualBps < 0 ||
    params.rendimientoLiquidoAnualBps > MAX_TASA_ANUAL_PARCIALIDADES_BPS
  ) {
    errores.push({
      code: 'TASA_BPS_INVALIDA',
      field: 'rendimientoLiquidoAnualBps',
      message: `rendimientoLiquidoAnualBps debe estar entre 0 y ${MAX_TASA_ANUAL_PARCIALIDADES_BPS}`,
    });
  }

  validarTasaOpcional(
    params.inflacionAnualBps,
    'inflacionAnualBps',
    MAX_TASA_ANUAL_PARCIALIDADES_BPS,
    errores,
  );
  validarTasaOpcional(
    params.tasaImpuestoRendimientoBps,
    'tasaImpuestoRendimientoBps',
    10_000,
    errores,
  );
  validarMontoOpcional(
    params.umbralIndiferenciaNpvCents,
    'umbralIndiferenciaNpvCents',
    0,
    errores,
  );

  if (
    params.presupuestoMensualDisponibleCents !== undefined &&
    (!esEnteroSeguro(params.presupuestoMensualDisponibleCents) ||
      params.presupuestoMensualDisponibleCents < 0)
  ) {
    errores.push({
      code: 'PRESUPUESTO_INVALIDO',
      field: 'presupuestoMensualDisponibleCents',
      message:
        'presupuestoMensualDisponibleCents debe ser un entero en centavos >= 0',
    });
  }

  if (params.mesInicio !== undefined && !MONTH_KEY_RE.test(params.mesInicio)) {
    errores.push({
      code: 'FECHA_INVALIDA',
      field: 'mesInicio',
      message: `mesInicio inválido (esperado YYYY-MM): "${params.mesInicio}"`,
    });
  }

  if (params.opciones.length === 0) {
    errores.push({
      code: 'OPCIONES_VACIAS',
      field: 'opciones',
      message: 'Debe proporcionar al menos una opción de compra a evaluar',
    });
  } else {
    const idsVistos = new Set<string>();
    for (const opcion of params.opciones) {
      const idLimpio = opcion.id.trim();
      if (idLimpio !== '') {
        if (idsVistos.has(idLimpio)) {
          errores.push({
            code: 'OPCION_DUPLICADA',
            field: `opciones[${idLimpio}].id`,
            message: `Identificador de opción duplicado: "${idLimpio}"`,
          });
        }
        idsVistos.add(idLimpio);
      }
      errores.push(
        ...validarOpcionCompraParcialidades(opcion, params.precioListaCents),
      );
    }
  }

  return {
    valido: errores.length === 0,
    errores,
  };
}

/**
 * Valida estrictamente los parámetros de compra y lanza `InstallmentValidationError`
 * con código estructurado ante el primer error detectado.
 */
export function assertParametrosCompraParcialidadesValidos(
  params: ParametrosCompraParcialidades,
): void {
  const resultado = validarParametrosCompraParcialidades(params);
  if (!resultado.valido) {
    const primero = resultado.errores[0]!;
    throw new InstallmentValidationError(
      primero.code,
      primero.field,
      primero.message,
    );
  }
}
