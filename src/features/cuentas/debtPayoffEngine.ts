/**
 * Motor de amortización y optimización de liquidación de deudas para cuentas de crédito.
 *
 * Proporciona algoritmos financieros deterministas en centavos enteros y puntos básicos
 * (`bps`, donde `10_000 bps = 100.00%`):
 * - Cálculo exacto de cuota fija mensual y tabla de amortización con detección de
 *   amortización negativa.
 * - Simulación multi-deuda con efecto cascada (rollover automático de pagos mínimos
 *   liberados) bajo estrategias Avalancha (mayor tasa primero) y Bola de Nieve
 *   (menor saldo primero).
 * - Comparador cuantitativo entre estrategias (ahorro de intereses, meses ahorrados
 *   y tiempo hasta la primera deuda liquidada).
 * - Diagnóstico de salud crediticia: utilización por línea y global, tasa anual
 *   ponderada por saldo y relación servicio de deuda / ingreso (DTI).
 *
 * Toda la aritmética monetaria opera en centavos enteros y `BigInt` sin usar
 * `Math.round` ni flotantes en saldos (BUG-001).
 */

import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

const BPS_CIEN_PORCIENTO = 10_000n;
const MESES_POR_ANIO = 12n;
const DIVISOR_INTERES_MENSUAL = BPS_CIEN_PORCIENTO * MESES_POR_ANIO;
const MESES_MAXIMO_DEFAULT = 600;
const MAX_MESES_HORIZONTE = 1200;

export type EstrategiaLiquidacion = 'avalancha' | 'bola_de_nieve';

export type MotivoNoAmortizable =
  'pago_insuficiente_para_intereses' | 'excede_horizonte_maximo';

export type NivelUtilizacionCredito = 'saludable' | 'moderado' | 'alto' | 'critico';

export interface CuentaDeuda {
  readonly id: string;
  readonly nombre: string;
  /** Saldo deudor actual en centavos enteros (>= 0). */
  readonly saldoCents: number;
  /**
   * Tasa de interés anual nominal (APR/CAT) en puntos básicos enteros
   * (`100 bps = 1.00%`, ej. `3600` equivale a `36.00%` anual).
   */
  readonly tasaAnualBps: number;
  /** Pago mínimo mensual requerido en centavos enteros (>= 0). */
  readonly pagoMinimoCents: number;
  /** Límite de crédito opcional en centavos enteros (> 0 si se especifica). */
  readonly limiteCreditoCents?: number | undefined;
}

export interface ParametrosAmortizacion {
  readonly principalCents: number;
  readonly tasaAnualBps: number;
  readonly pagoMensualCents: number;
  /** Horizonte máximo de simulación en meses (`1..1200`). Por defecto `600`. */
  readonly mesesMaximo?: number | undefined;
}

export interface CuotaAmortizacion {
  readonly mes: number;
  readonly saldoInicialCents: number;
  readonly interesCents: number;
  readonly capitalCents: number;
  readonly pagoTotalCents: number;
  readonly saldoFinalCents: number;
}

export interface TablaAmortizacion {
  readonly principalCents: number;
  readonly tasaAnualBps: number;
  readonly pagoMensualConfiguradoCents: number;
  readonly amortizable: boolean;
  readonly motivoNoAmortizable: MotivoNoAmortizable | null;
  readonly mesesHastaLiquidar: number | null;
  readonly totalPagadoCents: number;
  readonly totalInteresesCents: number;
  readonly saldoFinalCents: number;
  readonly cuotas: readonly CuotaAmortizacion[];
}

export interface ParametrosPlanLiquidacion {
  readonly deudas: readonly CuentaDeuda[];
  /** Presupuesto mensual adicional por encima de los pagos mínimos (centavos >= 0). */
  readonly presupuestoMensualExtraCents: number;
  readonly estrategia: EstrategiaLiquidacion;
  /** Horizonte máximo de simulación en meses (`1..1200`). Por defecto `600`. */
  readonly mesesMaximo?: number | undefined;
}

export interface ResumenDeudaLiquidada {
  readonly id: string;
  readonly nombre: string;
  readonly saldoInicialCents: number;
  readonly tasaAnualBps: number;
  readonly interesesPagadosCents: number;
  readonly totalPagadoCents: number;
  readonly saldoPendienteCents: number;
  readonly mesLiquidacion: number | null;
}

export interface PasoPlanMensual {
  readonly mes: number;
  readonly pagoTotalMesCents: number;
  readonly interesMesCents: number;
  readonly capitalMesCents: number;
  readonly saldoTotalRestanteCents: number;
  readonly deudasActivasCount: number;
}

export interface PlanLiquidacionDeudas {
  readonly estrategia: EstrategiaLiquidacion;
  readonly completado: boolean;
  readonly mesesHastaLibertadFinanciera: number | null;
  readonly presupuestoMensualComprometidoCents: number;
  readonly deudaInicialTotalCents: number;
  readonly totalPagadoCents: number;
  readonly totalInteresesCents: number;
  readonly saldoPendienteCents: number;
  readonly ordenLiquidacion: readonly ResumenDeudaLiquidada[];
  readonly cronogramaMensual: readonly PasoPlanMensual[];
}

export interface ComparacionEstrategias {
  readonly avalancha: PlanLiquidacionDeudas;
  readonly bolaDeNieve: PlanLiquidacionDeudas;
  readonly estrategiaRecomendada: EstrategiaLiquidacion | 'empate';
  /** Positivo cuando Avalancha ahorra intereses frente a Bola de Nieve. */
  readonly ahorroInteresesAvalanchaCents: number;
  /** Positivo cuando Avalancha termina antes que Bola de Nieve. */
  readonly diferenciaMeses: number;
  readonly primeraDeudaLiquidadaAvalanchaMes: number | null;
  readonly primeraDeudaLiquidadaBolaDeNieveMes: number | null;
}

export interface UtilizacionCuentaCredito {
  readonly id: string;
  readonly nombre: string;
  readonly saldoCents: number;
  readonly limiteCreditoCents: number;
  /** Negativo si la cuenta excedió su límite de crédito. */
  readonly creditoDisponibleCents: number;
  /** Utilización en puntos básicos enteros (`10000 bps = 100.00%`). */
  readonly utilizacionBps: number;
  readonly nivel: NivelUtilizacionCredito;
  /** Abono en centavos necesario para quedar dentro del umbral saludable (`<= 30%`). */
  readonly montoParaUmbralSaludableCents: number;
}

export interface DiagnosticoSaludCrediticia {
  readonly deudaTotalCents: number;
  readonly limiteTotalCents: number;
  readonly saldoConLimiteCents: number;
  readonly utilizacionGlobalBps: number;
  readonly nivelUtilizacionGlobal: NivelUtilizacionCredito;
  /** Tasa anual ponderada por saldo en puntos básicos enteros (half-up). */
  readonly tasaPonderadaAnualBps: number;
  readonly cargaMinimaMensualCents: number;
  readonly interesMensualEstimadoCents: number;
  /** Relación pago mínimo / ingreso neto mensual en bps, o `null` sin ingreso. */
  readonly ratioServicioDeudaBps: number | null;
  readonly utilizacionPorCuenta: readonly UtilizacionCuentaCredito[];
}

/**
 * División entera con redondeo half-up (`>= 0.5` sube) mediante `BigInt`,
 * evitando punto flotante y `Math.round`.
 */
function dividirHalfUp(numerador: bigint, denominador: bigint): number {
  const resultado = Number((numerador * 2n + denominador) / (denominador * 2n));
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

function dividirTecho(numerador: bigint, denominador: bigint): number {
  if (numerador === 0n) return 0;
  const resultado = Number((numerador + denominador - 1n) / denominador);
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

function validarTasaBps(tasaAnualBps: number): void {
  if (!Number.isSafeInteger(tasaAnualBps) || tasaAnualBps < 0) {
    throw new MoneyError(
      'La tasa anual en puntos básicos debe ser un entero mayor o igual a cero',
    );
  }
}

function validarMeses(meses: number, etiqueta: string): void {
  if (!Number.isInteger(meses) || meses < 1 || meses > MAX_MESES_HORIZONTE) {
    throw new MoneyError(
      `${etiqueta} debe ser un entero entre 1 y ${MAX_MESES_HORIZONTE}`,
    );
  }
}

function validarMontoNoNegativo(montoCents: number, etiqueta: string): void {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo`);
  }
}

function validarDeudas(deudas: readonly CuentaDeuda[]): void {
  const idsVistos = new Set<string>();
  for (const deuda of deudas) {
    const idLimpio = deuda.id.trim();
    if (idLimpio === '') {
      throw new Error('Cada cuenta de deuda requiere un id no vacío');
    }
    if (idsVistos.has(idLimpio)) {
      throw new Error(`Cuenta de deuda duplicada: "${idLimpio}"`);
    }
    idsVistos.add(idLimpio);

    if (deuda.nombre.trim() === '') {
      throw new Error('Cada cuenta de deuda requiere un nombre no vacío');
    }

    validarMontoNoNegativo(deuda.saldoCents, 'El saldo de la deuda');
    validarTasaBps(deuda.tasaAnualBps);
    validarMontoNoNegativo(deuda.pagoMinimoCents, 'El pago mínimo mensual');

    if (deuda.limiteCreditoCents !== undefined) {
      assertCents(deuda.limiteCreditoCents);
      if (deuda.limiteCreditoCents <= 0) {
        throw new MoneyError('El límite de crédito debe ser mayor a cero');
      }
    }
  }
}

/**
 * Interés mensual exacto en centavos enteros mediante aritmética `BigInt`:
 * `halfUp(saldoCents * tasaAnualBps / 120_000)`.
 */
function calcularInteresMensualCents(saldoCents: number, tasaAnualBps: number): number {
  if (saldoCents === 0 || tasaAnualBps === 0) return 0;
  return dividirHalfUp(
    BigInt(saldoCents) * BigInt(tasaAnualBps),
    DIVISOR_INTERES_MENSUAL,
  );
}

/**
 * Clasifica la utilización mediante comparación exacta entera para mantener
 * invariancia estricta con el umbral saludable (`<= 30%`).
 */
function clasificarUtilizacion(
  saldoCents: number,
  limiteCreditoCents: number,
): NivelUtilizacionCredito {
  const saldoBig = BigInt(saldoCents);
  const limiteBig = BigInt(limiteCreditoCents);
  if (saldoBig * 10n <= limiteBig * 3n) return 'saludable';
  if (saldoBig * 10n <= limiteBig * 5n) return 'moderado';
  if (saldoBig * 10n <= limiteBig * 8n) return 'alto';
  return 'critico';
}

function liquidaEnPlazo(
  principalCents: number,
  tasaAnualBps: number,
  pagoMensualCents: number,
  mesesPlazo: number,
): boolean {
  let saldo = principalCents;
  for (let mes = 1; mes <= mesesPlazo && saldo > 0; mes += 1) {
    const interes = calcularInteresMensualCents(saldo, tasaAnualBps);
    if (pagoMensualCents <= interes) return false;
    const pago = Math.min(pagoMensualCents, saldo + interes);
    saldo = saldo + interes - pago;
  }
  return saldo === 0;
}

/**
 * Calcula la cuota mensual fija mínima (en centavos enteros) que garantiza
 * liquidar `principalCents` a `tasaAnualBps` dentro de `mesesPlazo` meses bajo
 * contabilidad exacta de centavos.
 */
export function calcularPagoMensualFijo(
  principalCents: number,
  tasaAnualBps: number,
  mesesPlazo: number,
): number {
  validarMontoNoNegativo(principalCents, 'El principal');
  validarTasaBps(tasaAnualBps);
  validarMeses(mesesPlazo, 'El plazo en meses');

  if (principalCents === 0) return 0;
  if (tasaAnualBps === 0) {
    return dividirTecho(BigInt(principalCents), BigInt(mesesPlazo));
  }

  const interesMesUno = calcularInteresMensualCents(principalCents, tasaAnualBps);
  const pagoUnMes = sumCents([principalCents, interesMesUno]);
  if (mesesPlazo === 1) return pagoUnMes;

  // Búsqueda binaria entera sobre el simulador exacto en centavos:
  // `liquidaEnPlazo` es estrictamente monótona en el pago mensual, por lo que
  // converge al menor pago entero en centavos sin usar punto flotante.
  let bajo = interesMesUno + 1;
  let alto = pagoUnMes;
  while (bajo < alto) {
    const medio = bajo + Math.floor((alto - bajo) / 2);
    if (liquidaEnPlazo(principalCents, tasaAnualBps, medio, mesesPlazo)) {
      alto = medio;
    } else {
      bajo = medio + 1;
    }
  }
  return bajo;
}

/**
 * Genera una tabla de amortización mensual exacta en centavos enteros y detecta
 * amortización negativa o excedente del horizonte máximo.
 */
export function generarTablaAmortizacion(
  params: ParametrosAmortizacion,
): TablaAmortizacion {
  const {
    principalCents,
    tasaAnualBps,
    pagoMensualCents,
    mesesMaximo = MESES_MAXIMO_DEFAULT,
  } = params;

  validarMontoNoNegativo(principalCents, 'El principal');
  validarTasaBps(tasaAnualBps);
  validarMontoNoNegativo(pagoMensualCents, 'El pago mensual');
  validarMeses(mesesMaximo, 'El horizonte máximo en meses');

  if (principalCents === 0) {
    return {
      principalCents: 0,
      tasaAnualBps,
      pagoMensualConfiguradoCents: pagoMensualCents,
      amortizable: true,
      motivoNoAmortizable: null,
      mesesHastaLiquidar: 0,
      totalPagadoCents: 0,
      totalInteresesCents: 0,
      saldoFinalCents: 0,
      cuotas: [],
    };
  }

  const interesInicial = calcularInteresMensualCents(principalCents, tasaAnualBps);
  if (pagoMensualCents === 0 || pagoMensualCents <= interesInicial) {
    return {
      principalCents,
      tasaAnualBps,
      pagoMensualConfiguradoCents: pagoMensualCents,
      amortizable: false,
      motivoNoAmortizable: 'pago_insuficiente_para_intereses',
      mesesHastaLiquidar: null,
      totalPagadoCents: 0,
      totalInteresesCents: 0,
      saldoFinalCents: principalCents,
      cuotas: [],
    };
  }

  const cuotas: CuotaAmortizacion[] = [];
  let saldo = principalCents;
  let totalPagadoCents = 0;
  let totalInteresesCents = 0;

  for (let mes = 1; mes <= mesesMaximo && saldo > 0; mes += 1) {
    const saldoInicialCents = saldo;
    const interesCents = calcularInteresMensualCents(saldoInicialCents, tasaAnualBps);
    const totalAdeudado = sumCents([saldoInicialCents, interesCents]);
    const pagoTotalCents = Math.min(pagoMensualCents, totalAdeudado);
    const capitalCents = pagoTotalCents - interesCents;
    const saldoFinalCents = saldoInicialCents - capitalCents;

    cuotas.push({
      mes,
      saldoInicialCents,
      interesCents,
      capitalCents,
      pagoTotalCents,
      saldoFinalCents,
    });

    totalPagadoCents = sumCents([totalPagadoCents, pagoTotalCents]);
    totalInteresesCents = sumCents([totalInteresesCents, interesCents]);
    saldo = saldoFinalCents;
  }

  const completado = saldo === 0;
  return {
    principalCents,
    tasaAnualBps,
    pagoMensualConfiguradoCents: pagoMensualCents,
    amortizable: completado,
    motivoNoAmortizable: completado ? null : 'excede_horizonte_maximo',
    mesesHastaLiquidar: completado ? cuotas.length : null,
    totalPagadoCents,
    totalInteresesCents,
    saldoFinalCents: saldo,
    cuotas,
  };
}

interface EstadoDeudaSimulacion {
  readonly id: string;
  readonly nombre: string;
  readonly saldoInicialCents: number;
  readonly tasaAnualBps: number;
  readonly pagoMinimoCents: number;
  saldoActualCents: number;
  interesesPagadosCents: number;
  totalPagadoCents: number;
  mesLiquidacion: number | null;
}

function compararPrioridad(
  a: EstadoDeudaSimulacion,
  b: EstadoDeudaSimulacion,
  estrategia: EstrategiaLiquidacion,
  saldoInicioMesPorId: ReadonlyMap<string, number>,
): number {
  const saldoA = saldoInicioMesPorId.get(a.id) ?? a.saldoActualCents;
  const saldoB = saldoInicioMesPorId.get(b.id) ?? b.saldoActualCents;

  if (estrategia === 'avalancha') {
    if (b.tasaAnualBps !== a.tasaAnualBps) {
      return b.tasaAnualBps - a.tasaAnualBps;
    }
    if (saldoA !== saldoB) {
      return saldoA - saldoB;
    }
  } else {
    if (saldoA !== saldoB) {
      return saldoA - saldoB;
    }
    if (b.tasaAnualBps !== a.tasaAnualBps) {
      return b.tasaAnualBps - a.tasaAnualBps;
    }
  }
  return a.id.localeCompare(b.id);
}

/**
 * Simula la liquidación de múltiples deudas bajo estrategia Avalancha (mayor tasa)
 * o Bola de Nieve (menor saldo), aplicando efecto cascada (rollover) de los pagos
 * mínimos liberados conforme se salda cada cuenta.
 */
export function simularPlanLiquidacion(
  params: ParametrosPlanLiquidacion,
): PlanLiquidacionDeudas {
  const {
    deudas,
    presupuestoMensualExtraCents,
    estrategia,
    mesesMaximo = MESES_MAXIMO_DEFAULT,
  } = params;

  validarDeudas(deudas);
  validarMontoNoNegativo(presupuestoMensualExtraCents, 'El presupuesto mensual extra');
  validarMeses(mesesMaximo, 'El horizonte máximo en meses');

  const estados: EstadoDeudaSimulacion[] = deudas.map((d) => ({
    id: d.id.trim(),
    nombre: d.nombre.trim(),
    saldoInicialCents: d.saldoCents,
    tasaAnualBps: d.tasaAnualBps,
    pagoMinimoCents: d.pagoMinimoCents,
    saldoActualCents: d.saldoCents,
    interesesPagadosCents: 0,
    totalPagadoCents: 0,
    mesLiquidacion: d.saldoCents === 0 ? 0 : null,
  }));

  const deudaInicialTotalCents = sumCents(estados.map((e) => e.saldoInicialCents));
  const activasIniciales = estados.filter((e) => e.saldoActualCents > 0);

  if (activasIniciales.length === 0) {
    return {
      estrategia,
      completado: true,
      mesesHastaLibertadFinanciera: 0,
      presupuestoMensualComprometidoCents: 0,
      deudaInicialTotalCents: 0,
      totalPagadoCents: 0,
      totalInteresesCents: 0,
      saldoPendienteCents: 0,
      ordenLiquidacion: estados.map((e) => ({
        id: e.id,
        nombre: e.nombre,
        saldoInicialCents: e.saldoInicialCents,
        tasaAnualBps: e.tasaAnualBps,
        interesesPagadosCents: 0,
        totalPagadoCents: 0,
        saldoPendienteCents: 0,
        mesLiquidacion: 0,
      })),
      cronogramaMensual: [],
    };
  }

  const sumaMinimosIniciales = sumCents(activasIniciales.map((e) => e.pagoMinimoCents));
  const presupuestoMensualComprometidoCents = sumCents([
    sumaMinimosIniciales,
    presupuestoMensualExtraCents,
  ]);

  const cronogramaMensual: PasoPlanMensual[] = [];
  let totalPagadoCents = 0;
  let totalInteresesCents = 0;

  for (let mes = 1; mes <= mesesMaximo; mes += 1) {
    const activas = estados.filter((e) => e.saldoActualCents > 0);
    if (activas.length === 0) break;

    const saldoInicioMesPorId = new Map<string, number>();
    const interesesPorId = new Map<string, number>();
    let interesMesCents = 0;
    for (const deuda of activas) {
      saldoInicioMesPorId.set(deuda.id, deuda.saldoActualCents);
      const interes = calcularInteresMensualCents(
        deuda.saldoActualCents,
        deuda.tasaAnualBps,
      );
      interesesPorId.set(deuda.id, interes);
      interesMesCents = sumCents([interesMesCents, interes]);
    }

    // Guarda contra amortización negativa del portafolio completo.
    if (presupuestoMensualComprometidoCents <= interesMesCents) {
      break;
    }

    // Fase 1: devengar intereses y cubrir los pagos mínimos obligatorios.
    let pagoTotalMesCents = 0;
    for (const deuda of activas) {
      const interes = interesesPorId.get(deuda.id) ?? 0;
      deuda.saldoActualCents = sumCents([deuda.saldoActualCents, interes]);
      deuda.interesesPagadosCents = sumCents([deuda.interesesPagadosCents, interes]);

      const pagoMin = Math.min(deuda.pagoMinimoCents, deuda.saldoActualCents);
      deuda.saldoActualCents -= pagoMin;
      deuda.totalPagadoCents = sumCents([deuda.totalPagadoCents, pagoMin]);
      pagoTotalMesCents = sumCents([pagoTotalMesCents, pagoMin]);
    }

    // Fase 2: cascada (rollover) del presupuesto restante hacia la deuda prioritaria.
    let disponibleExtra = presupuestoMensualComprometidoCents - pagoTotalMesCents;
    if (disponibleExtra > 0) {
      const pendientesOrdenadas = activas
        .filter((e) => e.saldoActualCents > 0)
        .sort((a, b) => compararPrioridad(a, b, estrategia, saldoInicioMesPorId));

      for (const deuda of pendientesOrdenadas) {
        if (disponibleExtra <= 0) break;
        const abonoExtra = Math.min(disponibleExtra, deuda.saldoActualCents);
        deuda.saldoActualCents -= abonoExtra;
        deuda.totalPagadoCents = sumCents([deuda.totalPagadoCents, abonoExtra]);
        pagoTotalMesCents = sumCents([pagoTotalMesCents, abonoExtra]);
        disponibleExtra -= abonoExtra;
      }
    }

    for (const deuda of activas) {
      if (deuda.saldoActualCents === 0 && deuda.mesLiquidacion === null) {
        deuda.mesLiquidacion = mes;
      }
    }

    const capitalMesCents = pagoTotalMesCents - interesMesCents;
    const saldoTotalRestanteCents = sumCents(estados.map((e) => e.saldoActualCents));
    const deudasActivasCount = estados.filter((e) => e.saldoActualCents > 0).length;

    totalPagadoCents = sumCents([totalPagadoCents, pagoTotalMesCents]);
    totalInteresesCents = sumCents([totalInteresesCents, interesMesCents]);

    cronogramaMensual.push({
      mes,
      pagoTotalMesCents,
      interesMesCents,
      capitalMesCents,
      saldoTotalRestanteCents,
      deudasActivasCount,
    });

    if (deudasActivasCount === 0) break;
  }

  const saldoPendienteCents = sumCents(estados.map((e) => e.saldoActualCents));
  const completado = saldoPendienteCents === 0;

  const ordenLiquidacion: ResumenDeudaLiquidada[] = estados
    .map((e) => ({
      id: e.id,
      nombre: e.nombre,
      saldoInicialCents: e.saldoInicialCents,
      tasaAnualBps: e.tasaAnualBps,
      interesesPagadosCents: e.interesesPagadosCents,
      totalPagadoCents: e.totalPagadoCents,
      saldoPendienteCents: e.saldoActualCents,
      mesLiquidacion: e.mesLiquidacion,
    }))
    .sort((a, b) => {
      if (a.mesLiquidacion === null && b.mesLiquidacion === null) {
        return a.id.localeCompare(b.id);
      }
      if (a.mesLiquidacion === null) return 1;
      if (b.mesLiquidacion === null) return -1;
      if (a.mesLiquidacion !== b.mesLiquidacion) {
        return a.mesLiquidacion - b.mesLiquidacion;
      }
      return a.id.localeCompare(b.id);
    });

  return {
    estrategia,
    completado,
    mesesHastaLibertadFinanciera: completado ? cronogramaMensual.length : null,
    presupuestoMensualComprometidoCents,
    deudaInicialTotalCents,
    totalPagadoCents,
    totalInteresesCents,
    saldoPendienteCents,
    ordenLiquidacion,
    cronogramaMensual,
  };
}

function primerMesLiquidacionActiva(
  orden: readonly ResumenDeudaLiquidada[],
): number | null {
  for (const item of orden) {
    if (item.saldoInicialCents > 0 && item.mesLiquidacion !== null) {
      return item.mesLiquidacion;
    }
  }
  return null;
}

/**
 * Compara lado a lado Avalancha vs Bola de Nieve sobre el mismo portafolio y
 * presupuesto mensual extra para cuantificar ahorro en intereses y tiempo.
 */
export function compararEstrategiasLiquidacion(
  deudas: readonly CuentaDeuda[],
  presupuestoMensualExtraCents: number,
  mesesMaximo?: number | undefined,
): ComparacionEstrategias {
  const avalancha = simularPlanLiquidacion({
    deudas,
    presupuestoMensualExtraCents,
    estrategia: 'avalancha',
    mesesMaximo,
  });
  const bolaDeNieve = simularPlanLiquidacion({
    deudas,
    presupuestoMensualExtraCents,
    estrategia: 'bola_de_nieve',
    mesesMaximo,
  });

  const ahorroInteresesAvalanchaCents =
    bolaDeNieve.totalInteresesCents - avalancha.totalInteresesCents;

  const diferenciaMeses =
    avalancha.mesesHastaLibertadFinanciera !== null &&
    bolaDeNieve.mesesHastaLibertadFinanciera !== null
      ? bolaDeNieve.mesesHastaLibertadFinanciera -
        avalancha.mesesHastaLibertadFinanciera
      : 0;

  let estrategiaRecomendada: EstrategiaLiquidacion | 'empate' = 'empate';
  if (avalancha.completado && !bolaDeNieve.completado) {
    estrategiaRecomendada = 'avalancha';
  } else if (!avalancha.completado && bolaDeNieve.completado) {
    estrategiaRecomendada = 'bola_de_nieve';
  } else if (ahorroInteresesAvalanchaCents > 0) {
    estrategiaRecomendada = 'avalancha';
  } else if (ahorroInteresesAvalanchaCents < 0) {
    estrategiaRecomendada = 'bola_de_nieve';
  } else if (diferenciaMeses > 0) {
    estrategiaRecomendada = 'avalancha';
  } else if (diferenciaMeses < 0) {
    estrategiaRecomendada = 'bola_de_nieve';
  }

  return {
    avalancha,
    bolaDeNieve,
    estrategiaRecomendada,
    ahorroInteresesAvalanchaCents,
    diferenciaMeses,
    primeraDeudaLiquidadaAvalanchaMes: primerMesLiquidacionActiva(
      avalancha.ordenLiquidacion,
    ),
    primeraDeudaLiquidadaBolaDeNieveMes: primerMesLiquidacionActiva(
      bolaDeNieve.ordenLiquidacion,
    ),
  };
}

/**
 * Evalúa la salud crediticia del portafolio en centavos y puntos básicos:
 * utilización individual y agregada, monto requerido para regresar al umbral
 * saludable (`<= 30%`), tasa anual ponderada por saldo y DTI de servicio mínimo.
 */
export function analizarSaludCrediticia(
  deudas: readonly CuentaDeuda[],
  ingresoMensualNetoCents?: number | undefined,
): DiagnosticoSaludCrediticia {
  validarDeudas(deudas);

  if (ingresoMensualNetoCents !== undefined) {
    assertCents(ingresoMensualNetoCents);
    if (ingresoMensualNetoCents <= 0) {
      throw new MoneyError('El ingreso mensual neto debe ser mayor a cero');
    }
  }

  const deudaTotalCents = sumCents(deudas.map((d) => d.saldoCents));
  const utilizacionPorCuenta: UtilizacionCuentaCredito[] = [];
  const limites: number[] = [];
  const saldosConLimite: number[] = [];
  const cargasMinimas: number[] = [];
  const interesesMensuales: number[] = [];
  let sumaSaldoPorTasa = 0n;

  for (const deuda of deudas) {
    const interesMes = calcularInteresMensualCents(
      deuda.saldoCents,
      deuda.tasaAnualBps,
    );
    interesesMensuales.push(interesMes);

    if (deuda.saldoCents > 0) {
      const adeudoMes = sumCents([deuda.saldoCents, interesMes]);
      cargasMinimas.push(Math.min(deuda.pagoMinimoCents, adeudoMes));
      sumaSaldoPorTasa += BigInt(deuda.saldoCents) * BigInt(deuda.tasaAnualBps);
    }

    if (deuda.limiteCreditoCents !== undefined) {
      limites.push(deuda.limiteCreditoCents);
      saldosConLimite.push(deuda.saldoCents);

      const utilizacionBps = dividirHalfUp(
        BigInt(deuda.saldoCents) * BPS_CIEN_PORCIENTO,
        BigInt(deuda.limiteCreditoCents),
      );
      const nivel = clasificarUtilizacion(deuda.saldoCents, deuda.limiteCreditoCents);
      const saldoObjetivoSaludableCents = Number(
        (BigInt(deuda.limiteCreditoCents) * 3n) / 10n,
      );
      const montoParaUmbralSaludableCents = Math.max(
        0,
        deuda.saldoCents - saldoObjetivoSaludableCents,
      );

      utilizacionPorCuenta.push({
        id: deuda.id.trim(),
        nombre: deuda.nombre.trim(),
        saldoCents: deuda.saldoCents,
        limiteCreditoCents: deuda.limiteCreditoCents,
        creditoDisponibleCents: deuda.limiteCreditoCents - deuda.saldoCents,
        utilizacionBps,
        nivel,
        montoParaUmbralSaludableCents,
      });
    }
  }

  utilizacionPorCuenta.sort((a, b) => {
    if (b.utilizacionBps !== a.utilizacionBps) {
      return b.utilizacionBps - a.utilizacionBps;
    }
    if (b.saldoCents !== a.saldoCents) {
      return b.saldoCents - a.saldoCents;
    }
    return a.id.localeCompare(b.id);
  });

  const limiteTotalCents = sumCents(limites);
  const saldoConLimiteCents = sumCents(saldosConLimite);
  const utilizacionGlobalBps =
    limiteTotalCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(saldoConLimiteCents) * BPS_CIEN_PORCIENTO,
          BigInt(limiteTotalCents),
        );
  const nivelUtilizacionGlobal: NivelUtilizacionCredito =
    limiteTotalCents === 0
      ? 'saludable'
      : clasificarUtilizacion(saldoConLimiteCents, limiteTotalCents);

  const tasaPonderadaAnualBps =
    deudaTotalCents === 0
      ? 0
      : dividirHalfUp(sumaSaldoPorTasa, BigInt(deudaTotalCents));

  const cargaMinimaMensualCents = sumCents(cargasMinimas);
  const interesMensualEstimadoCents = sumCents(interesesMensuales);
  const ratioServicioDeudaBps =
    ingresoMensualNetoCents === undefined
      ? null
      : dividirHalfUp(
          BigInt(cargaMinimaMensualCents) * BPS_CIEN_PORCIENTO,
          BigInt(ingresoMensualNetoCents),
        );

  return {
    deudaTotalCents,
    limiteTotalCents,
    saldoConLimiteCents,
    utilizacionGlobalBps,
    nivelUtilizacionGlobal,
    tasaPonderadaAnualBps,
    cargaMinimaMensualCents,
    interesMensualEstimadoCents,
    ratioServicioDeudaBps,
    utilizacionPorCuenta,
  };
}
