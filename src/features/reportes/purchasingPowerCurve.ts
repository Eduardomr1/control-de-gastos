/**
 * Primitivas enteras `BigInt` para deflación inflacionaria, curva de poder
 * adquisitivo real, razón deuda/ingreso (DTI) y velocidad de ahorro.
 *
 * Opera estrictamente con centavos enteros y puntos básicos (`bps`, donde
 * `10_000 bps = 100.00%`) sin punto flotante, `Math.pow` ni `Math.round`
 * (BUG-001).
 */

import { assertCents, MoneyError } from '@/shared/lib/money';

export const BPS_CIEN_PORCIENTO = 10_000n;
export const ESCALA_FACTOR = 1_000_000_000_000n;
const MAX_TASA_ANUAL_BPS = 50_000;
const MAX_PUNTOS_CURVA = 120;

export type NivelSaludDti =
  | 'sin_ingresos'
  | 'saludable'
  | 'manejable'
  | 'elevado'
  | 'critico';

export interface ParametrosCurvaPoderAdquisitivo {
  /** Serie nominal en centavos enteros (admite valores negativos para patrimonio neto). */
  readonly valoresNominalesCents: readonly number[];
  /** Inflación anual esperada en puntos básicos (`0..50_000`, ej. `450` = 4.50%). */
  readonly inflacionAnualBps: number;
  /** Mes inicial del primer punto (`0` = sin deflación inicial, `1` = mes 1). Por defecto `1`. */
  readonly mesesOffset?: number | undefined;
}

export interface PuntoCurvaPoderAdquisitivo {
  readonly mesNumero: number;
  readonly nominalCents: number;
  readonly realCents: number;
  /** `nominalCents - realCents`: erosión inflacionaria acumulada sobre saldos positivos. */
  readonly diferenciaNominalRealCents: number;
  /** Índice acumulado de precios en `bps` (`10_000` = base 100.00%). */
  readonly indiceInflacionBps: number;
  /** Poder adquisitivo de cada peso nominal respecto al mes base en `bps`. */
  readonly factorPoderAdquisitivoBps: number;
}

export interface CurvaPoderAdquisitivo {
  readonly inflacionAnualBps: number;
  readonly tasaMensualEquivalenteBps: number;
  readonly inflacionAcumuladaFinBps: number;
  readonly poderAdquisitivoFinalBps: number;
  readonly puntos: readonly PuntoCurvaPoderAdquisitivo[];
}

export interface ResultadoVelocidadAhorro {
  readonly ingresoMensualCents: number;
  readonly ahorroNominalMesCents: number;
  readonly ahorroRealMesCents: number;
  /** Tasa de ahorro respecto al ingreso en `bps`, o `null` si ingreso <= 0. */
  readonly tasaAhorroBps: number | null;
  readonly velocidadAnualizadaNominalCents: number;
  readonly velocidadAnualizadaRealCents: number;
}

/**
 * División entera no negativa con redondeo half-up (`>= 0.5` sube) mediante `BigInt`.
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
 * División entera con signo y redondeo half-up simétrico (`0` sin signo negativo).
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

/** Valida que un monto esté en centavos enteros no negativos. */
export function validarMontoNoNegativo(
  montoCents: number,
  etiqueta: string,
): void {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo`);
  }
}

/** Valida una tasa anual en puntos básicos enteros dentro de `[0..maxBps]`. */
export function validarTasaBps(
  tasaBps: number,
  etiqueta: string,
  maxBps: number = MAX_TASA_ANUAL_BPS,
): void {
  if (!Number.isSafeInteger(tasaBps) || tasaBps < 0 || tasaBps > maxBps) {
    throw new MoneyError(
      `${etiqueta} en puntos básicos debe ser un entero entre 0 y ${maxBps}`,
    );
  }
}

/**
 * Calcula la raíz 12-ésima entera escalada a `ESCALA_FACTOR` (`10^12`) mediante
 * búsqueda binaria en `BigInt`, obteniendo el factor de capitalización mensual
 * compuesto exacto equivalente a una tasa anual en `bps`.
 */
export function calcularFactorMensualDesdeAnualEscala(
  tasaAnualBps: number,
): bigint {
  validarTasaBps(tasaAnualBps, 'La tasa anual');
  if (tasaAnualBps === 0) return ESCALA_FACTOR;

  const escala12 = ESCALA_FACTOR ** 12n;
  const objetivo = escala12 * (BPS_CIEN_PORCIENTO + BigInt(tasaAnualBps));

  let lo = ESCALA_FACTOR;
  let hi = ESCALA_FACTOR * 2n;

  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n;
    if (mid ** 12n * BPS_CIEN_PORCIENTO <= objetivo) {
      lo = mid;
    } else {
      hi = mid - 1n;
    }
  }

  const diffLo = objetivo - lo ** 12n * BPS_CIEN_PORCIENTO;
  const diffHi = (lo + 1n) ** 12n * BPS_CIEN_PORCIENTO - objetivo;
  return diffHi < diffLo ? lo + 1n : lo;
}

/** Avanza un índice acumulado multiplicándolo por un factor escalado a `ESCALA_FACTOR`. */
export function avanzarIndiceEscala(
  indiceActual: bigint,
  factorMensualEscala: bigint,
): bigint {
  return (indiceActual * factorMensualEscala + ESCALA_FACTOR / 2n) / ESCALA_FACTOR;
}

/**
 * Construye una curva de poder adquisitivo real deflactando una serie nominal
 * en centavos enteros mediante aritmética `BigInt` pura.
 */
export function construirCurvaPoderAdquisitivo(
  params: ParametrosCurvaPoderAdquisitivo,
): CurvaPoderAdquisitivo {
  const { valoresNominalesCents, inflacionAnualBps, mesesOffset = 1 } = params;

  validarTasaBps(inflacionAnualBps, 'La inflación anual');
  if (
    !Number.isInteger(mesesOffset) ||
    mesesOffset < 0 ||
    mesesOffset > MAX_PUNTOS_CURVA
  ) {
    throw new MoneyError(
      `El desplazamiento inicial de meses debe ser un entero entre 0 y ${MAX_PUNTOS_CURVA}`,
    );
  }
  if (
    valoresNominalesCents.length === 0 ||
    valoresNominalesCents.length > MAX_PUNTOS_CURVA
  ) {
    throw new MoneyError(
      `La serie debe contener entre 1 y ${MAX_PUNTOS_CURVA} periodos`,
    );
  }

  const factorMensual = calcularFactorMensualDesdeAnualEscala(inflacionAnualBps);
  const tasaMensualEquivalenteBps = dividirHalfUpBigInt(
    (factorMensual - ESCALA_FACTOR) * BPS_CIEN_PORCIENTO,
    ESCALA_FACTOR,
  );

  let indice = ESCALA_FACTOR;
  for (let p = 0; p < mesesOffset; p += 1) {
    indice = avanzarIndiceEscala(indice, factorMensual);
  }

  const puntos: PuntoCurvaPoderAdquisitivo[] = [];

  for (let i = 0; i < valoresNominalesCents.length; i += 1) {
    const nominalCents = valoresNominalesCents[i]!;
    assertCents(nominalCents);

    if (i > 0) {
      indice = avanzarIndiceEscala(indice, factorMensual);
    }

    const realCents = dividirSignedHalfUpBigInt(
      BigInt(nominalCents) * ESCALA_FACTOR,
      indice,
    );
    const indiceInflacionBps = dividirHalfUpBigInt(
      indice * BPS_CIEN_PORCIENTO,
      ESCALA_FACTOR,
    );
    const factorPoderAdquisitivoBps = dividirHalfUpBigInt(
      ESCALA_FACTOR * BPS_CIEN_PORCIENTO,
      indice,
    );

    puntos.push({
      mesNumero: mesesOffset + i,
      nominalCents,
      realCents,
      diferenciaNominalRealCents: nominalCents - realCents,
      indiceInflacionBps,
      factorPoderAdquisitivoBps,
    });
  }

  const ultimo = puntos[puntos.length - 1]!;
  return {
    inflacionAnualBps,
    tasaMensualEquivalenteBps,
    inflacionAcumuladaFinBps: ultimo.indiceInflacionBps - 10_000,
    poderAdquisitivoFinalBps: ultimo.factorPoderAdquisitivoBps,
    puntos,
  };
}

/**
 * Calcula la razón servicio de deuda / ingreso (DTI) en puntos básicos enteros.
 * Devuelve `null` si `ingresoMensualCents === 0`.
 */
export function calcularRatioDtiBps(
  servicioDeudaMensualCents: number,
  ingresoMensualCents: number,
): number | null {
  validarMontoNoNegativo(servicioDeudaMensualCents, 'El servicio mensual de deuda');
  validarMontoNoNegativo(ingresoMensualCents, 'El ingreso mensual');

  if (ingresoMensualCents === 0) return null;
  return dividirHalfUpBigInt(
    BigInt(servicioDeudaMensualCents) * BPS_CIEN_PORCIENTO,
    BigInt(ingresoMensualCents),
  );
}

/** Clasifica un DTI en `bps` en niveles operativos de riesgo crediticio. */
export function clasificarSaludDti(dtiBps: number | null): NivelSaludDti {
  if (dtiBps === null) return 'sin_ingresos';
  if (!Number.isSafeInteger(dtiBps) || dtiBps < 0) {
    throw new MoneyError('El DTI en puntos básicos debe ser un entero no negativo');
  }
  if (dtiBps <= 1_500) return 'saludable';
  if (dtiBps <= 3_000) return 'manejable';
  if (dtiBps <= 4_300) return 'elevado';
  return 'critico';
}

/**
 * Calcula la velocidad de ahorro mensual (nominal y deflactada) y su
 * proyección anualizada en centavos enteros.
 */
export function calcularVelocidadAhorro(params: {
  readonly ingresoMensualCents: number;
  readonly ahorroNominalMesCents: number;
  readonly indiceInflacionEscala?: bigint | undefined;
}): ResultadoVelocidadAhorro {
  const {
    ingresoMensualCents,
    ahorroNominalMesCents,
    indiceInflacionEscala = ESCALA_FACTOR,
  } = params;

  validarMontoNoNegativo(ingresoMensualCents, 'El ingreso mensual');
  assertCents(ahorroNominalMesCents);
  if (indiceInflacionEscala <= 0n) {
    throw new MoneyError('El índice de inflación debe ser mayor a cero');
  }

  const ahorroRealMesCents = dividirSignedHalfUpBigInt(
    BigInt(ahorroNominalMesCents) * ESCALA_FACTOR,
    indiceInflacionEscala,
  );
  const tasaAhorroBps =
    ingresoMensualCents === 0
      ? null
      : dividirSignedHalfUpBigInt(
          BigInt(ahorroNominalMesCents) * BPS_CIEN_PORCIENTO,
          BigInt(ingresoMensualCents),
        );

  return {
    ingresoMensualCents,
    ahorroNominalMesCents,
    ahorroRealMesCents,
    tasaAhorroBps,
    velocidadAnualizadaNominalCents: ahorroNominalMesCents * 12,
    velocidadAnualizadaRealCents: ahorroRealMesCents * 12,
  };
}
