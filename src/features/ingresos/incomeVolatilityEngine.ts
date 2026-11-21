/**
 * Motor determinista de análisis de volatilidad de ingresos, línea base ponderada
 * y recomendación de colchón de seguridad para ingresos irregulares/freelance.
 *
 * Opera estrictamente en centavos enteros y puntos básicos (`bps`, donde
 * `10_000 bps = 100.00%`) mediante aritmética entera `BigInt` — incluyendo raíz
 * cuadrada entera exacta sin punto flotante ni `Math.round` (BUG-001) — y
 * agrupa periodos en hora local con `monthKeyOf` (BUG-002).
 */

import { DateError, monthKeyOf, type MonthKey } from '@/shared/lib/date';
import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

const BPS_CIEN_PORCIENTO = 10_000n;
const BPS_CIEN_PORCIENTO_CUADRADO = BPS_CIEN_PORCIENTO * BPS_CIEN_PORCIENTO;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const FUENTES_RECURRENTES_DEFAULT = new Set<string>([
  'sueldo',
  'salario',
  'nomina',
  'pension',
  'renta',
  'beca',
]);

export type NaturalezaIngreso = 'recurrente' | 'variable';

export type MetodoPonderacionIngreso = 'lineal' | 'exponencial' | 'uniforme';

export type ClasificacionVolatilidad =
  | 'sin_datos'
  | 'estable'
  | 'moderado'
  | 'volatil'
  | 'muy_volatil';

export type ConfianzaMuestraIngresos = 'insuficiente' | 'preliminar' | 'solida';

export interface IngresoVolatilidadInput {
  readonly id?: string | undefined;
  readonly amountCents: number;
  readonly fuente: string;
  /** ISO 8601 con offset explícito (BUG-002). */
  readonly occurredAt: string;
  readonly deletedAt?: string | undefined;
  /** Sobrescribe la clasificación automática recurrente/variable para este registro. */
  readonly naturaleza?: NaturalezaIngreso | undefined;
}

export interface ParametrosVolatilidadIngresos {
  readonly ingresos: readonly IngresoVolatilidadInput[];
  /** Método de ponderación temporal para la media móvil. Por defecto `'lineal'`. */
  readonly metodoPonderacion?: MetodoPonderacionIngreso | undefined;
  /** Número máximo de meses recientes a evaluar hasta `mesReferencia` o último mes activo. */
  readonly ventanaMeses?: number | undefined;
  /** Mes local `YYYY-MM` límite superior opcional de la serie cronológica. */
  readonly mesReferencia?: MonthKey | undefined;
  /** Fuentes adicionales consideradas recurrentes (comparación insensible a acentos/mayúsculas). */
  readonly fuentesRecurrentes?: readonly string[] | undefined;
  /** Fuentes forzadas como variables aun si coinciden con un nombre recurrente por defecto. */
  readonly fuentesVariables?: readonly string[] | undefined;
  /** Gasto esencial mensual en centavos para dimensionar el fondo de reserva. */
  readonly gastoEsencialMensualCents?: number | undefined;
  /** Reserva líquida actual disponible en centavos para medir cobertura y brecha. */
  readonly reservaActualCents?: number | undefined;
  /** Número de dependientes económicos directos (`>= 0`). Por defecto `0`. */
  readonly dependientes?: number | undefined;
}

export interface ResultadoMediaMovilPonderada {
  readonly promedioPonderadoCents: number;
  readonly pesos: readonly number[];
}

export interface ResultadoCoeficienteVariacion {
  readonly promedioCents: number;
  readonly desviacionEstandarCents: number;
  /** Coeficiente de variación en puntos básicos (`10_000 bps = 100.00%`). */
  readonly cvBps: number;
  /** Índice de estabilidad acotado a `0..10_000 bps` (`10_000 = estabilidad perfecta`). */
  readonly coeficienteEstabilidadBps: number;
}

export interface IngresoMensualSerie {
  readonly mes: MonthKey;
  readonly totalCents: number;
  readonly recurrenteCents: number;
  readonly variableCents: number;
  readonly cantidadRegistros: number;
  readonly pesoAplicado: number;
  readonly desviacionRespectoBaselineCents: number;
}

export interface DesgloseFuenteIngreso {
  readonly fuente: string;
  readonly naturaleza: NaturalezaIngreso;
  readonly cantidadRegistros: number;
  readonly mesesActivos: number;
  readonly totalCents: number;
  readonly promedioPorRegistroCents: number;
  /** Participación sobre el total histórico evaluado en `bps`. */
  readonly participacionBps: number;
}

export interface RecomendacionColchonIngresos {
  readonly mesesReservaRecomendados: number;
  readonly baseMensualCalculoCents: number;
  readonly colchonSeguridadRecomendadoCents: number;
  readonly reservaActualCents: number;
  readonly brechaColchonCents: number;
  /** Porcentaje de cobertura actual en `bps` (`10_000 bps = 100%`). */
  readonly coberturaColchonBps: number;
  /** Presupuesto mensual conservador (`max(0, baseline - 1 sigma)`). */
  readonly ingresoConservadorMensualCents: number;
  /** Monto sugerido a apartar en meses normales para suavizar baches y cerrar brecha. */
  readonly aporteSuavizadorMensualCents: number;
}

export interface AnalisisVolatilidadIngresos {
  readonly metodoPonderacion: MetodoPonderacionIngreso;
  readonly mesesAnalizados: number;
  readonly mesesConIngreso: number;
  readonly cantidadRegistrosEvaluados: number;
  readonly primerMes: MonthKey | null;
  readonly ultimoMes: MonthKey | null;
  readonly totalIngresosCents: number;
  readonly ingresoRecurrenteCents: number;
  readonly ingresoVariableCents: number;
  readonly proporcionRecurrenteBps: number;
  readonly proporcionVariableBps: number;
  readonly promedioMensualCents: number;
  readonly medianaMensualCents: number;
  readonly minimoMensualCents: number;
  readonly maximoMensualCents: number;
  readonly ingresoBasePonderadoCents: number;
  readonly desviacionEstandarCents: number;
  readonly cvBps: number;
  readonly coeficienteEstabilidadBps: number;
  /** Variación relativa entre la segunda mitad y la primera mitad de la serie en `bps`. */
  readonly tendenciaMensualBps: number | null;
  readonly clasificacionVolatilidad: ClasificacionVolatilidad;
  readonly confianzaMuestra: ConfianzaMuestraIngresos;
  readonly recomendacionColchon: RecomendacionColchonIngresos;
  readonly historialMensual: readonly IngresoMensualSerie[];
  readonly desglosePorFuente: readonly DesgloseFuenteIngreso[];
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

function dividirTecho(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  if (numerador === 0n) return 0;
  const resultado = Number((numerador + denominador - 1n) / denominador);
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

/** Raíz cuadrada entera piso mediante método de Newton sobre `BigInt`. */
function raizEnteraPiso(n: bigint): bigint {
  if (n < 0n) {
    throw new MoneyError('No se puede calcular raíz cuadrada de un radicando negativo');
  }
  if (n < 2n) return n;

  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  while (true) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/**
 * Calcula `roundHalfUp(sqrt(numerador / denominador))` en aritmética entera
 * pura sin punto flotante.
 */
function raizCocienteHalfUp(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  if (numerador === 0n) return 0;

  const piso = raizEnteraPiso(numerador / denominador);
  const dosRmasUno = piso * 2n + 1n;
  const sube = numerador * 4n >= denominador * dosRmasUno * dosRmasUno;
  const resultado = Number(sube ? piso + 1n : piso);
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

function validarMonthKey(mes: MonthKey): void {
  if (!MONTH_KEY_RE.test(mes)) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }
}

function monthKeyToIndex(mes: MonthKey): number {
  validarMonthKey(mes);
  const [anioStr, mesStr] = mes.split('-');
  return Number(anioStr) * 12 + (Number(mesStr) - 1);
}

function indexToMonthKey(index: number): MonthKey {
  const anio = Math.floor(index / 12);
  const mes = (index % 12) + 1;
  return `${String(anio).padStart(4, '0')}-${String(mes).padStart(2, '0')}`;
}

function normalizarClaveFuente(fuente: string): string {
  return fuente
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function generarPesos(
  longitud: number,
  metodo: MetodoPonderacionIngreso,
): number[] {
  if (longitud <= 0) return [];
  if (metodo === 'uniforme') {
    return Array.from({ length: longitud }, () => 1);
  }
  if (metodo === 'lineal') {
    return Array.from({ length: longitud }, (_, i) => i + 1);
  }
  // Exponencial entera 2^i acotada para evitar pesos desproporcionados en series largas
  return Array.from({ length: longitud }, (_, i) => {
    const exp = Math.min(i, 20);
    return 2 ** exp;
  });
}

/**
 * Calcula la media móvil ponderada (WMA) de una serie cronológica en centavos
 * enteros (del mes más antiguo al más reciente).
 */
export function calcularMediaMovilPonderadaCents(
  valoresCents: readonly number[],
  metodo: MetodoPonderacionIngreso = 'lineal',
): ResultadoMediaMovilPonderada {
  for (const valor of valoresCents) {
    validarMontoNoNegativo(valor, 'Cada monto mensual');
  }
  if (valoresCents.length === 0) {
    return { promedioPonderadoCents: 0, pesos: [] };
  }

  const pesos = generarPesos(valoresCents.length, metodo);
  let sumaPonderada = 0n;
  let sumaPesos = 0n;

  for (let i = 0; i < valoresCents.length; i += 1) {
    const valor = valoresCents[i] ?? 0;
    const peso = pesos[i] ?? 1;
    sumaPonderada += BigInt(valor) * BigInt(peso);
    sumaPesos += BigInt(peso);
  }

  return {
    promedioPonderadoCents: dividirHalfUp(sumaPonderada, sumaPesos),
    pesos,
  };
}

/**
 * Calcula promedio simple, desviación estándar poblacional, coeficiente de
 * variación (`cvBps`) e índice de estabilidad (`0..10_000 bps`) usando aritmética
 * entera exacta `BigInt` sin punto flotante.
 */
export function calcularCoeficienteVariacionBps(
  valoresCents: readonly number[],
): ResultadoCoeficienteVariacion {
  for (const valor of valoresCents) {
    validarMontoNoNegativo(valor, 'Cada monto mensual');
  }
  const n = valoresCents.length;
  if (n === 0) {
    return {
      promedioCents: 0,
      desviacionEstandarCents: 0,
      cvBps: 0,
      coeficienteEstabilidadBps: 0,
    };
  }

  let suma = 0n;
  let sumaCuadrados = 0n;
  for (const valor of valoresCents) {
    const v = BigInt(valor);
    suma += v;
    sumaCuadrados += v * v;
  }

  const nBig = BigInt(n);
  const promedioCents = dividirHalfUp(suma, nBig);

  if (suma === 0n) {
    return {
      promedioCents: 0,
      desviacionEstandarCents: 0,
      cvBps: 0,
      coeficienteEstabilidadBps: 0,
    };
  }

  // Var(X) = (n * sum(x^2) - (sum x)^2) / n^2
  const varianzaNum = nBig * sumaCuadrados - suma * suma;
  const varianzaDen = nBig * nBig;
  const desviacionEstandarCents = raizCocienteHalfUp(varianzaNum, varianzaDen);

  // CV_bps = 10_000 * sigma / mu = sqrt(10_000^2 * (n * sum(x^2) - S^2) / S^2)
  const cvNum = BPS_CIEN_PORCIENTO_CUADRADO * varianzaNum;
  const cvDen = suma * suma;
  const cvBps = raizCocienteHalfUp(cvNum, cvDen);

  const coeficienteEstabilidadBps = Math.max(0, 10_000 - cvBps);

  return {
    promedioCents,
    desviacionEstandarCents,
    cvBps,
    coeficienteEstabilidadBps,
  };
}

function clasificarVolatilidad(
  cvBps: number,
  totalIngresosCents: number,
): ClasificacionVolatilidad {
  if (totalIngresosCents === 0) return 'sin_datos';
  if (cvBps <= 1_500) return 'estable';
  if (cvBps <= 3_500) return 'moderado';
  if (cvBps <= 6_000) return 'volatil';
  return 'muy_volatil';
}

function calcularMedianaEntera(valoresCents: readonly number[]): number {
  if (valoresCents.length === 0) return 0;
  const ordenados = [...valoresCents].sort((a, b) => a - b);
  const mid = Math.floor(ordenados.length / 2);
  if (ordenados.length % 2 === 1) {
    return ordenados[mid] ?? 0;
  }
  const izq = ordenados[mid - 1] ?? 0;
  const der = ordenados[mid] ?? 0;
  return dividirHalfUp(BigInt(izq) + BigInt(der), 2n);
}

function calcularMesesReservaRecomendados(
  clasificacion: ClasificacionVolatilidad,
  proporcionVariableBps: number,
  dependientes: number,
): number {
  let base: number;
  switch (clasificacion) {
    case 'estable':
      base = 3;
      break;
    case 'moderado':
      base = 4;
      break;
    case 'volatil':
      base = 6;
      break;
    case 'muy_volatil':
      base = 8;
      break;
    case 'sin_datos':
      base = 6;
      break;
  }

  let extraVariable = 0;
  if (clasificacion !== 'sin_datos') {
    if (proporcionVariableBps >= 8_000) {
      extraVariable = 2;
    } else if (proporcionVariableBps >= 5_000) {
      extraVariable = 1;
    }
  }

  const extraDependientes = Math.min(dependientes, 3);
  return base + extraVariable + extraDependientes;
}

interface AcumuladoMes {
  readonly mes: MonthKey;
  readonly montosRecurrentes: number[];
  readonly montosVariables: number[];
  cantidadRegistros: number;
}

interface AcumuladoFuente {
  readonly clave: string;
  readonly etiquetaDisplay: string;
  readonly naturaleza: NaturalezaIngreso;
  readonly montos: number[];
  readonly mesesActivos: Set<MonthKey>;
}

/**
 * Analiza el historial de ingresos para cuantificar estabilidad, línea base
 * ponderada, desglose recurrente vs variable y colchón recomendado.
 */
export function analizarVolatilidadIngresos(
  params: ParametrosVolatilidadIngresos,
): AnalisisVolatilidadIngresos {
  const {
    ingresos,
    metodoPonderacion = 'lineal',
    ventanaMeses,
    mesReferencia,
    fuentesRecurrentes = [],
    fuentesVariables = [],
    gastoEsencialMensualCents,
    reservaActualCents = 0,
    dependientes = 0,
  } = params;

  if (ventanaMeses !== undefined && (!Number.isInteger(ventanaMeses) || ventanaMeses < 1)) {
    throw new MoneyError('La ventana de meses debe ser un entero mayor o igual a 1');
  }
  if (mesReferencia !== undefined) {
    validarMonthKey(mesReferencia);
  }
  if (gastoEsencialMensualCents !== undefined) {
    validarMontoNoNegativo(gastoEsencialMensualCents, 'El gasto esencial mensual');
  }
  validarMontoNoNegativo(reservaActualCents, 'La reserva actual');
  if (!Number.isInteger(dependientes) || dependientes < 0) {
    throw new MoneyError('Los dependientes deben ser un entero mayor o igual a 0');
  }

  const conjuntoRecurrentes = new Set<string>(FUENTES_RECURRENTES_DEFAULT);
  for (const f of fuentesRecurrentes) {
    const clave = normalizarClaveFuente(f);
    if (clave !== '') conjuntoRecurrentes.add(clave);
  }
  for (const f of fuentesVariables) {
    const clave = normalizarClaveFuente(f);
    if (clave !== '') conjuntoRecurrentes.delete(clave);
  }

  const porMes = new Map<MonthKey, AcumuladoMes>();
  const porFuente = new Map<string, AcumuladoFuente>();
  let minIdx: number | null = null;
  let maxIdx: number | null = null;

  interface RegistroNormalizado {
    readonly mes: MonthKey;
    readonly mesIdx: number;
    readonly amountCents: number;
    readonly fuenteDisplay: string;
    readonly claveFuente: string;
    readonly naturaleza: NaturalezaIngreso;
  }

  const registros: RegistroNormalizado[] = [];
  const refIdx = mesReferencia !== undefined ? monthKeyToIndex(mesReferencia) : null;

  for (const item of ingresos) {
    if (item.deletedAt) continue;

    validarMontoNoNegativo(item.amountCents, 'El monto del ingreso');
    const mes = monthKeyOf(item.occurredAt);
    const mesIdx = monthKeyToIndex(mes);

    const fuenteDisplay = item.fuente.trim() || 'Otro';
    const claveFuente = normalizarClaveFuente(fuenteDisplay) || 'otro';
    const naturaleza: NaturalezaIngreso =
      item.naturaleza ??
      (conjuntoRecurrentes.has(claveFuente) ? 'recurrente' : 'variable');

    if (refIdx !== null && mesIdx > refIdx) {
      continue;
    }

    registros.push({
      mes,
      mesIdx,
      amountCents: item.amountCents,
      fuenteDisplay,
      claveFuente,
      naturaleza,
    });

    if (minIdx === null || mesIdx < minIdx) minIdx = mesIdx;
    if (maxIdx === null || mesIdx > maxIdx) maxIdx = mesIdx;
  }

  if (registros.length === 0) {
    const mesesReserva = calcularMesesReservaRecomendados('sin_datos', 0, dependientes);
    const baseMensual = gastoEsencialMensualCents ?? 0;
    const colchonCents = baseMensual * mesesReserva;
    assertCents(colchonCents);
    const brechaCents = Math.max(0, colchonCents - reservaActualCents);
    const coberturaBps =
      colchonCents === 0
        ? 10_000
        : dividirHalfUp(
            BigInt(reservaActualCents) * BPS_CIEN_PORCIENTO,
            BigInt(colchonCents),
          );

    return {
      metodoPonderacion,
      mesesAnalizados: 0,
      mesesConIngreso: 0,
      cantidadRegistrosEvaluados: 0,
      primerMes: null,
      ultimoMes: null,
      totalIngresosCents: 0,
      ingresoRecurrenteCents: 0,
      ingresoVariableCents: 0,
      proporcionRecurrenteBps: 0,
      proporcionVariableBps: 0,
      promedioMensualCents: 0,
      medianaMensualCents: 0,
      minimoMensualCents: 0,
      maximoMensualCents: 0,
      ingresoBasePonderadoCents: 0,
      desviacionEstandarCents: 0,
      cvBps: 0,
      coeficienteEstabilidadBps: 0,
      tendenciaMensualBps: null,
      clasificacionVolatilidad: 'sin_datos',
      confianzaMuestra: 'insuficiente',
      recomendacionColchon: {
        mesesReservaRecomendados: mesesReserva,
        baseMensualCalculoCents: baseMensual,
        colchonSeguridadRecomendadoCents: colchonCents,
        reservaActualCents,
        brechaColchonCents: brechaCents,
        coberturaColchonBps: coberturaBps,
        ingresoConservadorMensualCents: 0,
        aporteSuavizadorMensualCents:
          brechaCents === 0 ? 0 : dividirTecho(BigInt(brechaCents), 12n),
      },
      historialMensual: [],
      desglosePorFuente: [],
    };
  }

  const finIdx = refIdx ?? maxIdx!;
  const inicioIdx =
    ventanaMeses !== undefined
      ? Math.max(minIdx!, finIdx - ventanaMeses + 1)
      : minIdx!;

  let cantidadRegistrosEvaluados = 0;

  for (const reg of registros) {
    if (reg.mesIdx < inicioIdx || reg.mesIdx > finIdx) continue;
    cantidadRegistrosEvaluados += 1;

    let bucketMes = porMes.get(reg.mes);
    if (!bucketMes) {
      bucketMes = {
        mes: reg.mes,
        montosRecurrentes: [],
        montosVariables: [],
        cantidadRegistros: 0,
      };
      porMes.set(reg.mes, bucketMes);
    }
    if (reg.naturaleza === 'recurrente') {
      bucketMes.montosRecurrentes.push(reg.amountCents);
    } else {
      bucketMes.montosVariables.push(reg.amountCents);
    }
    bucketMes.cantidadRegistros += 1;

    const claveAgrupada = `${reg.claveFuente}:${reg.naturaleza}`;
    let bucketFuente = porFuente.get(claveAgrupada);
    if (!bucketFuente) {
      bucketFuente = {
        clave: reg.claveFuente,
        etiquetaDisplay: reg.fuenteDisplay,
        naturaleza: reg.naturaleza,
        montos: [],
        mesesActivos: new Set<MonthKey>(),
      };
      porFuente.set(claveAgrupada, bucketFuente);
    }
    bucketFuente.montos.push(reg.amountCents);
    bucketFuente.mesesActivos.add(reg.mes);
  }

  const mesesSerie: MonthKey[] = [];
  for (let idx = inicioIdx; idx <= finIdx; idx += 1) {
    mesesSerie.push(indexToMonthKey(idx));
  }

  const totalesMensuales: number[] = [];
  const recurrentesMensuales: number[] = [];
  const variablesMensuales: number[] = [];
  const conteosMensuales: number[] = [];

  for (const mes of mesesSerie) {
    const bucket = porMes.get(mes);
    const rec = bucket ? sumCents(bucket.montosRecurrentes) : 0;
    const variable = bucket ? sumCents(bucket.montosVariables) : 0;
    const tot = sumCents([rec, variable]);
    recurrentesMensuales.push(rec);
    variablesMensuales.push(variable);
    totalesMensuales.push(tot);
    conteosMensuales.push(bucket?.cantidadRegistros ?? 0);
  }

  const totalIngresosCents = sumCents(totalesMensuales);
  const ingresoRecurrenteCents = sumCents(recurrentesMensuales);
  const ingresoVariableCents = sumCents(variablesMensuales);

  const proporcionRecurrenteBps =
    totalIngresosCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(ingresoRecurrenteCents) * BPS_CIEN_PORCIENTO,
          BigInt(totalIngresosCents),
        );
  const proporcionVariableBps =
    totalIngresosCents === 0 ? 0 : 10_000 - proporcionRecurrenteBps;

  const wma = calcularMediaMovilPonderadaCents(totalesMensuales, metodoPonderacion);
  const dispersion = calcularCoeficienteVariacionBps(totalesMensuales);
  const medianaMensualCents = calcularMedianaEntera(totalesMensuales);
  const minimoMensualCents = Math.min(...totalesMensuales);
  const maximoMensualCents = Math.max(...totalesMensuales);
  const mesesConIngreso = totalesMensuales.filter((v) => v > 0).length;

  let tendenciaMensualBps: number | null = null;
  if (totalesMensuales.length >= 2) {
    const mitad = Math.floor(totalesMensuales.length / 2);
    const primera = totalesMensuales.slice(0, mitad);
    const segunda = totalesMensuales.slice(mitad);
    const sumPrimera = BigInt(sumCents(primera));
    const sumSegunda = BigInt(sumCents(segunda));
    if (sumPrimera > 0n) {
      // (avgSegunda - avgPrimera) / avgPrimera = (sumSegunda*len1 - sumPrimera*len2) / (sumPrimera*len2)
      const len1 = BigInt(primera.length);
      const len2 = BigInt(segunda.length);
      const num = (sumSegunda * len1 - sumPrimera * len2) * BPS_CIEN_PORCIENTO;
      const den = sumPrimera * len2;
      tendenciaMensualBps = dividirSignedHalfUp(num, den);
    }
  }

  const clasificacion = clasificarVolatilidad(dispersion.cvBps, totalIngresosCents);
  const confianzaMuestra: ConfianzaMuestraIngresos =
    mesesSerie.length >= 6
      ? 'solida'
      : mesesSerie.length >= 3
        ? 'preliminar'
        : 'insuficiente';

  const mesesReservaRecomendados = calcularMesesReservaRecomendados(
    clasificacion,
    proporcionVariableBps,
    dependientes,
  );
  const baseMensualCalculoCents =
    gastoEsencialMensualCents !== undefined && gastoEsencialMensualCents > 0
      ? gastoEsencialMensualCents
      : wma.promedioPonderadoCents;
  const colchonSeguridadRecomendadoCents =
    baseMensualCalculoCents * mesesReservaRecomendados;
  assertCents(colchonSeguridadRecomendadoCents);

  const brechaColchonCents = Math.max(
    0,
    colchonSeguridadRecomendadoCents - reservaActualCents,
  );
  const coberturaColchonBps =
    colchonSeguridadRecomendadoCents === 0
      ? 10_000
      : dividirHalfUp(
          BigInt(reservaActualCents) * BPS_CIEN_PORCIENTO,
          BigInt(colchonSeguridadRecomendadoCents),
        );

  const ingresoConservadorMensualCents = Math.max(
    0,
    wma.promedioPonderadoCents - dispersion.desviacionEstandarCents,
  );
  const margenVolatilidadCents =
    wma.promedioPonderadoCents - ingresoConservadorMensualCents;
  const aporteSuavizadorMensualCents =
    brechaColchonCents === 0
      ? 0
      : Math.min(
          brechaColchonCents,
          Math.max(
            dividirTecho(BigInt(brechaColchonCents), 12n),
            margenVolatilidadCents,
          ),
        );

  const historialMensual: IngresoMensualSerie[] = mesesSerie.map((mes, i) => {
    const totalCents = totalesMensuales[i] ?? 0;
    return {
      mes,
      totalCents,
      recurrenteCents: recurrentesMensuales[i] ?? 0,
      variableCents: variablesMensuales[i] ?? 0,
      cantidadRegistros: conteosMensuales[i] ?? 0,
      pesoAplicado: wma.pesos[i] ?? 1,
      desviacionRespectoBaselineCents: totalCents - wma.promedioPonderadoCents,
    };
  });

  const desglosePorFuente: DesgloseFuenteIngreso[] = [...porFuente.values()]
    .map((bucket) => {
      const totalCents = sumCents(bucket.montos);
      const cantidadRegistros = bucket.montos.length;
      return {
        fuente: bucket.etiquetaDisplay,
        naturaleza: bucket.naturaleza,
        cantidadRegistros,
        mesesActivos: bucket.mesesActivos.size,
        totalCents,
        promedioPorRegistroCents: dividirHalfUp(
          BigInt(totalCents),
          BigInt(cantidadRegistros),
        ),
        participacionBps:
          totalIngresosCents === 0
            ? 0
            : dividirHalfUp(
                BigInt(totalCents) * BPS_CIEN_PORCIENTO,
                BigInt(totalIngresosCents),
              ),
      };
    })
    .sort((a, b) => {
      if (b.totalCents !== a.totalCents) {
        return b.totalCents - a.totalCents;
      }
      return a.fuente.localeCompare(b.fuente);
    });

  return {
    metodoPonderacion,
    mesesAnalizados: mesesSerie.length,
    mesesConIngreso,
    cantidadRegistrosEvaluados,
    primerMes: mesesSerie[0] ?? null,
    ultimoMes: mesesSerie[mesesSerie.length - 1] ?? null,
    totalIngresosCents,
    ingresoRecurrenteCents,
    ingresoVariableCents,
    proporcionRecurrenteBps,
    proporcionVariableBps,
    promedioMensualCents: dispersion.promedioCents,
    medianaMensualCents,
    minimoMensualCents,
    maximoMensualCents,
    ingresoBasePonderadoCents: wma.promedioPonderadoCents,
    desviacionEstandarCents: dispersion.desviacionEstandarCents,
    cvBps: dispersion.cvBps,
    coeficienteEstabilidadBps: dispersion.coeficienteEstabilidadBps,
    tendenciaMensualBps,
    clasificacionVolatilidad: clasificacion,
    confianzaMuestra,
    recomendacionColchon: {
      mesesReservaRecomendados,
      baseMensualCalculoCents,
      colchonSeguridadRecomendadoCents,
      reservaActualCents,
      brechaColchonCents,
      coberturaColchonBps,
      ingresoConservadorMensualCents,
      aporteSuavizadorMensualCents,
    },
    historialMensual,
    desglosePorFuente,
  };
}
