/**
 * Simulador determinista de estrés financiero y brecha de fondo de emergencia
 * (`EmergencyStressEngine`).
 *
 * Modela escenarios de choque patrimonial (despido total, caída parcial de
 * ingresos, choques médicos/imprevistos y eventos combinados), separa gastos
 * esenciales frente a recortables en modo austeridad, calcula el runway exacto
 * en días y meses (`bps`) y determina la brecha al centavo respecto al fondo
 * de contingencia recomendado.
 *
 * Toda la aritmética monetaria opera estrictamente en centavos enteros
 * (`assertCents`, `sumCents`) y puntos básicos (`bps`, `10_000 bps = 100.00%`)
 * mediante `BigInt`, sin punto flotante ni `Math.round` (BUG-001).
 */

import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

const BPS_CIEN_PORCIENTO = 10_000n;
const DIAS_POR_MES = 30n;
const MAX_HORIZONTE_MESES = 120;
const MAX_MESES_OBJETIVO = 24;
const DEFAULT_HORIZONTE_MESES = 24;
const DEFAULT_DURACION_CHOQUE_MESES = 6;
const DEFAULT_MESES_OBJETIVO = 3;

export type ClasificacionGastoEstres = 'esencial' | 'recortable';

export type TipoEscenarioEstres =
  | 'despido_total'
  | 'caida_ingresos'
  | 'choque_imprevisto'
  | 'combinado';

export type PerfilEstabilidadEstres =
  | 'fijo_asalariado'
  | 'variable_comisiones'
  | 'freelance_independiente';

export type NivelResilienciaFinanciera =
  | 'critico'
  | 'vulnerable'
  | 'moderado'
  | 'solido'
  | 'blindado';

export interface PartidaGastoEstres {
  readonly id: string;
  readonly nombre: string;
  readonly montoMensualCents: number;
  readonly clasificacion: ClasificacionGastoEstres;
  /**
   * Porcentaje máximo recortable en modo austeridad (`0..10_000 bps`).
   * Por defecto `0` para `'esencial'` y `10_000` (100%) para `'recortable'`.
   */
  readonly recorteMaxBps?: number | undefined;
  readonly categoryId?: string | undefined;
}

export interface PartidaGastoEstresNormalizada {
  readonly id: string;
  readonly nombre: string;
  readonly montoMensualCents: number;
  readonly clasificacion: ClasificacionGastoEstres;
  readonly recorteMaxBps: number;
  readonly ahorroPosibleCents: number;
  readonly gastoEnAusteridadCents: number;
  readonly categoryId?: string | undefined;
}

export interface DesgloseGastosEstres {
  readonly gastoEsencialMensualCents: number;
  readonly gastoRecortableMensualCents: number;
  readonly servicioDeudaMensualCents: number;
  readonly gastoTotalBaseMensualCents: number;
  readonly ahorroMaximoAusteridadMensualCents: number;
  readonly gastoAusteridadMensualCents: number;
  readonly proporcionEsencialBps: number;
  readonly proporcionRecortableBps: number;
  readonly partidasOrdenadas: readonly PartidaGastoEstresNormalizada[];
}

export interface ResultadoRunwayExacto {
  readonly reservaEvaluadaCents: number;
  readonly burnNetoMensualCents: number;
  /** Días exactos de supervivencia (convención comercial de 30 días/mes), o `null` si `burn === 0`. */
  readonly runwayDias: number | null;
  /** Meses completos cubiertos, o `null` si `burn === 0`. */
  readonly runwayMesesEnteros: number | null;
  /** Meses cubiertos en puntos básicos (`10_000 bps = 1.00 mes`), o `null` si `burn === 0`. */
  readonly runwayMesesBps: number | null;
  readonly esAutosuficiente: boolean;
}

export interface EscenarioEstresInput {
  readonly id: string;
  readonly nombre: string;
  readonly tipo: TipoEscenarioEstres;
  /** Reducción sobre el ingreso base en puntos básicos (`0..10_000`, ej. `10_000` = despido 100%). */
  readonly reduccionIngresoBps: number;
  /** Duración del choque en meses (`1..120`). Por defecto `6`. */
  readonly duracionChoqueMeses?: number | undefined;
  /** Desembolso único inesperado al inicio del choque (ej. deducible médico o reparación). */
  readonly choqueUnicoInicialCents?: number | undefined;
  /** Gasto mensual adicional temporal mientras dura el choque. */
  readonly gastoMensualExtraCents?: number | undefined;
  /** Apoyo mensual por seguro de desempleo o renta temporal en centavos (`>= 0`). */
  readonly seguroDesempleoMensualCents?: number | undefined;
  /** Meses máximos de cobertura del seguro de desempleo (`>= 0`). */
  readonly mesesCoberturaSeguro?: number | undefined;
  /** Fracción aplicada sobre `recorteMaxBps` en modo austeridad (`0..10_000`). Por defecto `10_000`. */
  readonly tasaAusteridadAplicadaBps?: number | undefined;
}

export interface SnapshotMesEstres {
  readonly mes: number;
  readonly enChoque: boolean;
  readonly ingresoMesCents: number;
  readonly gastoMesCents: number;
  readonly flujoNetoMesCents: number;
  readonly saldoCierreMesCents: number;
}

export interface ResultadoTrayectoriaEstres {
  readonly gastoBaseEfectivoMensualCents: number;
  readonly gastoMensualDuranteChoqueCents: number;
  readonly ingresoOperativoChoqueCents: number;
  readonly ingresoPrimerMesChoqueCents: number;
  readonly burnNetoMensualChoqueCents: number;
  readonly saldoInicialPostChoqueCents: number;
  readonly sobreviveChoqueCompleto: boolean;
  /** `0` si el choque único inicial supera la liquidez; `1..H` si quiebra en ese mes; `null` si sobrevive. */
  readonly mesAgotamiento: number | null;
  readonly runwaySimuladoDias: number | null;
  readonly runwaySimuladoMesesEnteros: number | null;
  readonly runwaySimuladoMesesBps: number | null;
  /**
   * Runway si el choque se prolongara indefinidamente (ingreso operativo reducido,
   * sin apoyo temporal de seguro), medido desde el saldo posterior al choque único.
   */
  readonly runwayBajoChoqueContinuoDias: number | null;
  readonly runwayBajoChoqueContinuoMesesEnteros: number | null;
  readonly runwayBajoChoqueContinuoMesesBps: number | null;
  readonly saldoMinimoCents: number;
  readonly mesSaldoMinimo: number;
  /** Déficit máximo al centavo requerido para no caer bajo cero en toda la trayectoria. */
  readonly deficitMaximoCents: number;
  readonly saldoFinalHorizonteCents: number;
  readonly trayectoriaMensual: readonly SnapshotMesEstres[];
}

export interface ResultadoEscenarioEstres {
  readonly escenario: EscenarioEstresInput;
  readonly sinAusteridad: ResultadoTrayectoriaEstres;
  readonly conAusteridad: ResultadoTrayectoriaEstres;
  readonly ahorroMensualAusteridadCents: number;
  readonly diasGanadosSimulado: number | null;
  readonly diasGanadosContinuo: number | null;
  readonly evitaAgotamientoPorAusteridad: boolean;
}

export interface RecomendacionFondoEstres {
  readonly mesesBaseObjetivo: number;
  readonly ajustePerfilMeses: number;
  readonly ajusteDependientesMeses: number;
  readonly mesesObjetivoTotal: number;
  readonly gastoEsencialMensualCents: number;
  readonly gastoTotalBaseMensualCents: number;
  readonly reservaLiquidaActualCents: number;
  readonly fondoRecomendadoEsencialCents: number;
  readonly fondoRecomendadoTotalCents: number;
  readonly fondoRecomendadoResilienciaChoqueCents: number;
  readonly brechaFondoEsencialCents: number;
  readonly brechaFondoTotalCents: number;
  readonly brechaPeorEscenarioSinAusteridadCents: number;
  readonly brechaPeorEscenarioConAusteridadCents: number;
  readonly coberturaEsencialBps: number;
  readonly coberturaRealEsencialBps: number;
  readonly coberturaTotalBps: number;
  readonly aporteMensualSugerido12MesesCents: number;
  readonly mesesParaCerrarBrechaEsencial: number | null;
}

export interface ParametrosSimulacionEstres {
  readonly reservaLiquidaActualCents: number;
  readonly ingresoMensualBaseCents: number;
  /** Partidas detalladas de gasto mensual (mutuamente excluyente con montos directos). */
  readonly partidasGasto?: readonly PartidaGastoEstres[] | undefined;
  /** Alternativa agregada: gasto esencial mensual en centavos (sin incluir `partidasGasto`). */
  readonly gastoEsencialMensualDirectoCents?: number | undefined;
  /** Alternativa agregada: gasto recortable mensual en centavos (sin incluir `partidasGasto`). */
  readonly gastoRecortableMensualDirectoCents?: number | undefined;
  /** Servicio mínimo mensual obligatorio de deudas en centavos (`>= 0`). */
  readonly pagoMinimoDeudasMensualCents?: number | undefined;
  /** Liquidación o indemnización recibida al iniciar un evento (`>= 0`). */
  readonly liquidacionInicialCents?: number | undefined;
  readonly perfilEstabilidad?: PerfilEstabilidadEstres | undefined;
  readonly tieneDependientes?: boolean | undefined;
  /** Meses base objetivo del fondo de emergencia (`1..24`). Por defecto `3`. */
  readonly mesesBaseObjetivo?: number | undefined;
  /** Horizonte de simulación mensual (`1..120`). Por defecto `24`. */
  readonly horizonteMeses?: number | undefined;
  /** Aporte mensual disponible para calcular el plazo de cierre de brecha (`>= 0`). */
  readonly aporteMensualParaFondoCents?: number | undefined;
  /** Choque imprevisto de referencia usado al generar escenarios estándar (`>= 0`). */
  readonly choqueImprevistoReferenciaCents?: number | undefined;
  /** Escenarios personalizados; si se omite se ejecuta la batería estándar de 4 escenarios. */
  readonly escenarios?: readonly EscenarioEstresInput[] | undefined;
}

export interface SimulacionEstresCompleto {
  readonly horizonteMeses: number;
  readonly desgloseGastos: DesgloseGastosEstres;
  readonly recomendacionFondo: RecomendacionFondoEstres;
  readonly resultadosPorEscenario: readonly ResultadoEscenarioEstres[];
  readonly peorEscenarioId: string | null;
  readonly indiceResilienciaBps: number;
  readonly nivelResiliencia: NivelResilienciaFinanciera;
  readonly recortesPrioritarios: readonly PartidaGastoEstresNormalizada[];
}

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

function dividirPiso(numerador: bigint, denominador: bigint): number {
  if (denominador <= 0n) {
    throw new MoneyError('El divisor debe ser mayor a cero');
  }
  if (numerador < 0n) {
    throw new MoneyError('El numerador debe ser no negativo');
  }
  const resultado = Number(numerador / denominador);
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('El resultado excede el máximo seguro de centavos');
  }
  return resultado;
}

function dividirTecho(numerador: bigint, denominador: bigint): number {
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

function validarMontoNoNegativo(montoCents: number, etiqueta: string): void {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo`);
  }
}

function validarBps(bps: number, etiqueta: string): void {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    throw new MoneyError(`${etiqueta} en puntos básicos debe ser un entero entre 0 y 10,000`);
  }
}

function validarEnteroEnRango(
  valor: number,
  min: number,
  max: number,
  etiqueta: string,
): void {
  if (!Number.isInteger(valor) || valor < min || valor > max) {
    throw new MoneyError(`${etiqueta} debe ser un entero entre ${min} y ${max}`);
  }
}

/**
 * Calcula el runway exacto en días (convención comercial de 30 días/mes),
 * meses completos y meses en `bps` mediante aritmética entera `BigInt`.
 */
export function calcularRunwayExacto(
  reservaCents: number,
  burnNetoMensualCents: number,
): ResultadoRunwayExacto {
  validarMontoNoNegativo(reservaCents, 'La reserva líquida');
  validarMontoNoNegativo(burnNetoMensualCents, 'El déficit mensual');

  if (burnNetoMensualCents === 0) {
    return {
      reservaEvaluadaCents: reservaCents,
      burnNetoMensualCents,
      runwayDias: null,
      runwayMesesEnteros: null,
      runwayMesesBps: null,
      esAutosuficiente: true,
    };
  }

  if (reservaCents === 0) {
    return {
      reservaEvaluadaCents: 0,
      burnNetoMensualCents,
      runwayDias: 0,
      runwayMesesEnteros: 0,
      runwayMesesBps: 0,
      esAutosuficiente: false,
    };
  }

  const resBig = BigInt(reservaCents);
  const burnBig = BigInt(burnNetoMensualCents);
  const runwayDias = dividirPiso(resBig * DIAS_POR_MES, burnBig);
  const runwayMesesEnteros = dividirPiso(resBig, burnBig);
  const runwayMesesBps = dividirHalfUp(resBig * BPS_CIEN_PORCIENTO, burnBig);

  return {
    reservaEvaluadaCents: reservaCents,
    burnNetoMensualCents,
    runwayDias,
    runwayMesesEnteros,
    runwayMesesBps,
    esAutosuficiente: false,
  };
}

/**
 * Clasifica y desglosa el presupuesto mensual en gastos esenciales vs recortables,
 * incorporando el servicio mínimo obligatorio de deuda dentro del piso esencial.
 */
export function clasificarGastosEstres(
  partidasGasto: readonly PartidaGastoEstres[],
  pagoMinimoDeudasMensualCents = 0,
): DesgloseGastosEstres {
  validarMontoNoNegativo(pagoMinimoDeudasMensualCents, 'El pago mínimo de deudas');

  const idsVistos = new Set<string>();
  const normalizadas: PartidaGastoEstresNormalizada[] = [];
  const montosEsenciales: number[] = [];
  const montosRecortables: number[] = [];
  const ahorrosMaximos: number[] = [];

  for (const partida of partidasGasto) {
    const idLimpio = partida.id.trim();
    if (idLimpio === '') {
      throw new Error('Cada partida de gasto requiere un id no vacío');
    }
    if (idsVistos.has(idLimpio)) {
      throw new MoneyError(`Partida de gasto duplicada: "${idLimpio}"`);
    }
    idsVistos.add(idLimpio);

    if (partida.nombre.trim() === '') {
      throw new Error('Cada partida de gasto requiere un nombre no vacío');
    }
    validarMontoNoNegativo(
      partida.montoMensualCents,
      `El monto de la partida "${partida.nombre}"`,
    );

    const recorteDefault = partida.clasificacion === 'recortable' ? 10_000 : 0;
    const recorteMaxBps = partida.recorteMaxBps ?? recorteDefault;
    validarBps(recorteMaxBps, `El recorte máximo de "${partida.nombre}"`);

    const ahorroPosibleCents =
      recorteMaxBps === 0 || partida.montoMensualCents === 0
        ? 0
        : dividirHalfUp(
            BigInt(partida.montoMensualCents) * BigInt(recorteMaxBps),
            BPS_CIEN_PORCIENTO,
          );
    const gastoEnAusteridadCents = partida.montoMensualCents - ahorroPosibleCents;

    if (partida.clasificacion === 'esencial') {
      montosEsenciales.push(partida.montoMensualCents);
    } else {
      montosRecortables.push(partida.montoMensualCents);
    }
    ahorrosMaximos.push(ahorroPosibleCents);

    normalizadas.push({
      id: idLimpio,
      nombre: partida.nombre.trim(),
      montoMensualCents: partida.montoMensualCents,
      clasificacion: partida.clasificacion,
      recorteMaxBps,
      ahorroPosibleCents,
      gastoEnAusteridadCents,
      ...(partida.categoryId !== undefined ? { categoryId: partida.categoryId } : {}),
    });
  }

  const gastoEsencialPartidasCents = sumCents(montosEsenciales);
  const gastoEsencialMensualCents = sumCents([
    gastoEsencialPartidasCents,
    pagoMinimoDeudasMensualCents,
  ]);
  const gastoRecortableMensualCents = sumCents(montosRecortables);
  const gastoTotalBaseMensualCents = sumCents([
    gastoEsencialMensualCents,
    gastoRecortableMensualCents,
  ]);
  const ahorroMaximoAusteridadMensualCents = sumCents(ahorrosMaximos);
  const gastoAusteridadMensualCents =
    gastoTotalBaseMensualCents - ahorroMaximoAusteridadMensualCents;

  const proporcionEsencialBps =
    gastoTotalBaseMensualCents === 0
      ? 0
      : dividirHalfUp(
          BigInt(gastoEsencialMensualCents) * BPS_CIEN_PORCIENTO,
          BigInt(gastoTotalBaseMensualCents),
        );
  const proporcionRecortableBps =
    gastoTotalBaseMensualCents === 0 ? 0 : 10_000 - proporcionEsencialBps;

  const partidasOrdenadas = [...normalizadas].sort((a, b) => {
    if (b.ahorroPosibleCents !== a.ahorroPosibleCents) {
      return b.ahorroPosibleCents - a.ahorroPosibleCents;
    }
    if (b.montoMensualCents !== a.montoMensualCents) {
      return b.montoMensualCents - a.montoMensualCents;
    }
    return a.id.localeCompare(b.id);
  });

  return {
    gastoEsencialMensualCents,
    gastoRecortableMensualCents,
    servicioDeudaMensualCents: pagoMinimoDeudasMensualCents,
    gastoTotalBaseMensualCents,
    ahorroMaximoAusteridadMensualCents,
    gastoAusteridadMensualCents,
    proporcionEsencialBps,
    proporcionRecortableBps,
    partidasOrdenadas,
  };
}

/**
 * Genera la batería estándar de 4 escenarios de estrés financiero calibrados
 * al gasto mensual del hogar.
 */
export function generarEscenariosEstresEstandar(
  choqueImprevistoReferenciaCents?: number | undefined,
): readonly EscenarioEstresInput[] {
  if (choqueImprevistoReferenciaCents !== undefined) {
    validarMontoNoNegativo(
      choqueImprevistoReferenciaCents,
      'El choque imprevisto de referencia',
    );
  }
  const choqueUnico = choqueImprevistoReferenciaCents ?? 150_000;

  return [
    {
      id: 'despido_total_3m',
      nombre: 'Despido total (3 meses)',
      tipo: 'despido_total',
      reduccionIngresoBps: 10_000,
      duracionChoqueMeses: 3,
    },
    {
      id: 'despido_prolongado_6m',
      nombre: 'Despido prolongado (6 meses)',
      tipo: 'despido_total',
      reduccionIngresoBps: 10_000,
      duracionChoqueMeses: 6,
    },
    {
      id: 'caida_ingresos_40',
      nombre: 'Caída de ingresos del 40% (6 meses)',
      tipo: 'caida_ingresos',
      reduccionIngresoBps: 4_000,
      duracionChoqueMeses: 6,
    },
    {
      id: 'choque_imprevisto_combinado',
      nombre: 'Emergencia médica/imprevisto + caída del 30%',
      tipo: 'combinado',
      reduccionIngresoBps: 3_000,
      duracionChoqueMeses: 4,
      choqueUnicoInicialCents: choqueUnico,
    },
  ];
}

function validarEscenario(escenario: EscenarioEstresInput): void {
  if (escenario.id.trim() === '') {
    throw new Error('Cada escenario de estrés requiere un id no vacío');
  }
  if (escenario.nombre.trim() === '') {
    throw new Error('Cada escenario de estrés requiere un nombre no vacío');
  }
  validarBps(escenario.reduccionIngresoBps, 'La reducción de ingreso');

  if (escenario.duracionChoqueMeses !== undefined) {
    validarEnteroEnRango(
      escenario.duracionChoqueMeses,
      1,
      MAX_HORIZONTE_MESES,
      'La duración del choque en meses',
    );
  }
  if (escenario.choqueUnicoInicialCents !== undefined) {
    validarMontoNoNegativo(
      escenario.choqueUnicoInicialCents,
      'El choque único inicial',
    );
  }
  if (escenario.gastoMensualExtraCents !== undefined) {
    validarMontoNoNegativo(
      escenario.gastoMensualExtraCents,
      'El gasto mensual adicional',
    );
  }
  if (escenario.seguroDesempleoMensualCents !== undefined) {
    validarMontoNoNegativo(
      escenario.seguroDesempleoMensualCents,
      'El apoyo mensual de seguro de desempleo',
    );
  }
  if (escenario.mesesCoberturaSeguro !== undefined) {
    validarEnteroEnRango(
      escenario.mesesCoberturaSeguro,
      0,
      MAX_HORIZONTE_MESES,
      'Los meses de cobertura del seguro',
    );
  }
  if (escenario.tasaAusteridadAplicadaBps !== undefined) {
    validarBps(
      escenario.tasaAusteridadAplicadaBps,
      'La tasa de austeridad aplicada',
    );
  }
}

function simularTrayectoria(params: {
  readonly reservaLiquidaActualCents: number;
  readonly liquidacionInicialCents: number;
  readonly ingresoMensualBaseCents: number;
  readonly gastoBaseEfectivoMensualCents: number;
  readonly horizonteMeses: number;
  readonly escenario: EscenarioEstresInput;
}): ResultadoTrayectoriaEstres {
  const {
    reservaLiquidaActualCents,
    liquidacionInicialCents,
    ingresoMensualBaseCents,
    gastoBaseEfectivoMensualCents,
    horizonteMeses,
    escenario,
  } = params;

  const duracionChoque =
    escenario.duracionChoqueMeses ?? DEFAULT_DURACION_CHOQUE_MESES;
  const choqueUnico = escenario.choqueUnicoInicialCents ?? 0;
  const gastoExtra = escenario.gastoMensualExtraCents ?? 0;
  const seguroMensual = escenario.seguroDesempleoMensualCents ?? 0;
  const mesesSeguro = escenario.mesesCoberturaSeguro ?? 0;

  const ingresoOperativoChoqueCents = dividirHalfUp(
    BigInt(ingresoMensualBaseCents) *
      (BPS_CIEN_PORCIENTO - BigInt(escenario.reduccionIngresoBps)),
    BPS_CIEN_PORCIENTO,
  );
  const gastoMensualDuranteChoqueCents = sumCents([
    gastoBaseEfectivoMensualCents,
    gastoExtra,
  ]);

  const liquidezInicialBruta = sumCents([
    reservaLiquidaActualCents,
    liquidacionInicialCents,
  ]);
  const saldoInicialPostChoqueCents = liquidezInicialBruta - choqueUnico;

  let saldo = saldoInicialPostChoqueCents;
  let saldoMinimoCents = saldo;
  let mesSaldoMinimo = 0;

  let mesAgotamiento: number | null = saldo < 0 ? 0 : null;
  let runwaySimuladoDias: number | null = saldo < 0 ? 0 : null;
  let runwaySimuladoMesesEnteros: number | null = saldo < 0 ? 0 : null;
  let runwaySimuladoMesesBps: number | null = saldo < 0 ? 0 : null;

  const trayectoriaMensual: SnapshotMesEstres[] = [];

  for (let mes = 1; mes <= horizonteMeses; mes += 1) {
    const enChoque = mes <= duracionChoque;
    const ingresoOperativo = enChoque
      ? ingresoOperativoChoqueCents
      : ingresoMensualBaseCents;
    const apoyoSeguro = enChoque && mes <= mesesSeguro ? seguroMensual : 0;
    const ingresoMesCents = sumCents([ingresoOperativo, apoyoSeguro]);
    const gastoMesCents = enChoque
      ? gastoMensualDuranteChoqueCents
      : gastoBaseEfectivoMensualCents;

    const flujoNetoMesCents = ingresoMesCents - gastoMesCents;
    const saldoPrevio = saldo;
    saldo += flujoNetoMesCents;

    if (saldo < saldoMinimoCents) {
      saldoMinimoCents = saldo;
      mesSaldoMinimo = mes;
    }

    if (mesAgotamiento === null && saldo < 0) {
      mesAgotamiento = mes;
      const burnMes = BigInt(-flujoNetoMesCents);
      const saldoPrevioBig = BigInt(saldoPrevio);
      const diasEnMesParcial = dividirPiso(saldoPrevioBig * DIAS_POR_MES, burnMes);
      const fracMesBps = dividirHalfUp(
        saldoPrevioBig * BPS_CIEN_PORCIENTO,
        burnMes,
      );
      runwaySimuladoDias = (mes - 1) * 30 + diasEnMesParcial;
      runwaySimuladoMesesEnteros =
        mes - 1 + Number(BigInt(diasEnMesParcial) / DIAS_POR_MES);
      runwaySimuladoMesesBps = (mes - 1) * 10_000 + fracMesBps;
    }

    trayectoriaMensual.push({
      mes,
      enChoque,
      ingresoMesCents,
      gastoMesCents,
      flujoNetoMesCents,
      saldoCierreMesCents: saldo,
    });
  }

  const apoyoPrimerMes = mesesSeguro >= 1 ? seguroMensual : 0;
  const ingresoPrimerMesChoqueCents = sumCents([
    ingresoOperativoChoqueCents,
    apoyoPrimerMes,
  ]);
  const burnNetoMensualChoqueCents = Math.max(
    0,
    gastoMensualDuranteChoqueCents - ingresoPrimerMesChoqueCents,
  );

  // Runway continuo bajo la presión del primer mes de choque (después del desembolso inicial)
  const runwayContinuo =
    saldoInicialPostChoqueCents < 0
      ? {
          runwayDias: 0,
          runwayMesesEnteros: 0,
          runwayMesesBps: 0,
        }
      : calcularRunwayExacto(
          saldoInicialPostChoqueCents,
          Math.max(0, gastoMensualDuranteChoqueCents - ingresoOperativoChoqueCents),
        );

  const deficitMaximoCents = Math.max(0, -saldoMinimoCents);

  return {
    gastoBaseEfectivoMensualCents,
    gastoMensualDuranteChoqueCents,
    ingresoOperativoChoqueCents,
    ingresoPrimerMesChoqueCents,
    burnNetoMensualChoqueCents,
    saldoInicialPostChoqueCents,
    sobreviveChoqueCompleto: saldoMinimoCents >= 0,
    mesAgotamiento,
    runwaySimuladoDias,
    runwaySimuladoMesesEnteros,
    runwaySimuladoMesesBps,
    runwayBajoChoqueContinuoDias: runwayContinuo.runwayDias,
    runwayBajoChoqueContinuoMesesEnteros: runwayContinuo.runwayMesesEnteros,
    runwayBajoChoqueContinuoMesesBps: runwayContinuo.runwayMesesBps,
    saldoMinimoCents,
    mesSaldoMinimo,
    deficitMaximoCents,
    saldoFinalHorizonteCents: saldo,
    trayectoriaMensual,
  };
}

/**
 * Simula un escenario de estrés individual comparando la trayectoria sin recortes
 * frente a la trayectoria en modo austeridad.
 */
export function simularEscenarioEstres(params: {
  readonly reservaLiquidaActualCents: number;
  readonly ingresoMensualBaseCents: number;
  readonly desgloseGastos: DesgloseGastosEstres;
  readonly escenario: EscenarioEstresInput;
  readonly liquidacionInicialCents?: number | undefined;
  readonly horizonteMeses?: number | undefined;
}): ResultadoEscenarioEstres {
  const {
    reservaLiquidaActualCents,
    ingresoMensualBaseCents,
    desgloseGastos,
    escenario,
    liquidacionInicialCents = 0,
    horizonteMeses = DEFAULT_HORIZONTE_MESES,
  } = params;

  validarMontoNoNegativo(reservaLiquidaActualCents, 'La reserva líquida actual');
  validarMontoNoNegativo(ingresoMensualBaseCents, 'El ingreso mensual base');
  validarMontoNoNegativo(liquidacionInicialCents, 'La liquidación inicial');
  validarEnteroEnRango(
    horizonteMeses,
    1,
    MAX_HORIZONTE_MESES,
    'El horizonte de simulación',
  );
  validarEscenario(escenario);

  const tasaAusteridad = escenario.tasaAusteridadAplicadaBps ?? 10_000;
  const ahorroMensualAusteridadCents =
    tasaAusteridad === 10_000
      ? desgloseGastos.ahorroMaximoAusteridadMensualCents
      : dividirHalfUp(
          BigInt(desgloseGastos.ahorroMaximoAusteridadMensualCents) *
            BigInt(tasaAusteridad),
          BPS_CIEN_PORCIENTO,
        );
  const gastoConAusteridad =
    desgloseGastos.gastoTotalBaseMensualCents - ahorroMensualAusteridadCents;

  const sinAusteridad = simularTrayectoria({
    reservaLiquidaActualCents,
    liquidacionInicialCents,
    ingresoMensualBaseCents,
    gastoBaseEfectivoMensualCents: desgloseGastos.gastoTotalBaseMensualCents,
    horizonteMeses,
    escenario,
  });

  const conAusteridad = simularTrayectoria({
    reservaLiquidaActualCents,
    liquidacionInicialCents,
    ingresoMensualBaseCents,
    gastoBaseEfectivoMensualCents: gastoConAusteridad,
    horizonteMeses,
    escenario,
  });

  const diasGanadosSimulado =
    sinAusteridad.runwaySimuladoDias !== null &&
    conAusteridad.runwaySimuladoDias !== null
      ? Math.max(0, conAusteridad.runwaySimuladoDias - sinAusteridad.runwaySimuladoDias)
      : null;

  const diasGanadosContinuo =
    sinAusteridad.runwayBajoChoqueContinuoDias !== null &&
    conAusteridad.runwayBajoChoqueContinuoDias !== null
      ? Math.max(
          0,
          conAusteridad.runwayBajoChoqueContinuoDias -
            sinAusteridad.runwayBajoChoqueContinuoDias,
        )
      : null;

  const evitaAgotamientoPorAusteridad =
    !sinAusteridad.sobreviveChoqueCompleto && conAusteridad.sobreviveChoqueCompleto;

  return {
    escenario,
    sinAusteridad,
    conAusteridad,
    ahorroMensualAusteridadCents,
    diasGanadosSimulado,
    diasGanadosContinuo,
    evitaAgotamientoPorAusteridad,
  };
}

function resolverDesgloseDesdeParametros(
  params: ParametrosSimulacionEstres,
): DesgloseGastosEstres {
  const tienePartidas = params.partidasGasto !== undefined;
  const tieneDirectos =
    params.gastoEsencialMensualDirectoCents !== undefined ||
    params.gastoRecortableMensualDirectoCents !== undefined;

  if (tienePartidas && tieneDirectos) {
    throw new MoneyError(
      'Especifique partidasGasto o montos directos, no ambos simultáneamente',
    );
  }

  const deudaMinima = params.pagoMinimoDeudasMensualCents ?? 0;

  if (params.partidasGasto !== undefined) {
    return clasificarGastosEstres(params.partidasGasto, deudaMinima);
  }

  const esencialDirecto = params.gastoEsencialMensualDirectoCents ?? 0;
  const recortableDirecto = params.gastoRecortableMensualDirectoCents ?? 0;
  validarMontoNoNegativo(esencialDirecto, 'El gasto esencial mensual directo');
  validarMontoNoNegativo(recortableDirecto, 'El gasto recortable mensual directo');

  const sinteticas: PartidaGastoEstres[] = [];
  if (esencialDirecto > 0) {
    sinteticas.push({
      id: 'gasto-esencial-base',
      nombre: 'Gastos esenciales base',
      montoMensualCents: esencialDirecto,
      clasificacion: 'esencial',
    });
  }
  if (recortableDirecto > 0) {
    sinteticas.push({
      id: 'gasto-recortable-base',
      nombre: 'Gastos recortables base',
      montoMensualCents: recortableDirecto,
      clasificacion: 'recortable',
    });
  }

  return clasificarGastosEstres(sinteticas, deudaMinima);
}

function clasificarNivelResiliencia(indiceBps: number): NivelResilienciaFinanciera {
  if (indiceBps < 2_500) return 'critico';
  if (indiceBps < 5_000) return 'vulnerable';
  if (indiceBps < 7_500) return 'moderado';
  if (indiceBps < 9_500) return 'solido';
  return 'blindado';
}

/**
 * Ejecuta la simulación integral de estrés financiero: clasifica gastos,
 * evalúa la batería de escenarios con y sin austeridad, dimensiona el fondo
 * de emergencia recomendado con su brecha en centavos y calcula el índice
 * de resiliencia patrimonial.
 */
export function simularEstresFinanciero(
  params: ParametrosSimulacionEstres,
): SimulacionEstresCompleto {
  const {
    reservaLiquidaActualCents,
    ingresoMensualBaseCents,
    liquidacionInicialCents = 0,
    perfilEstabilidad = 'fijo_asalariado',
    tieneDependientes = false,
    mesesBaseObjetivo = DEFAULT_MESES_OBJETIVO,
    horizonteMeses = DEFAULT_HORIZONTE_MESES,
    aporteMensualParaFondoCents,
    choqueImprevistoReferenciaCents,
    escenarios,
  } = params;

  validarMontoNoNegativo(reservaLiquidaActualCents, 'La reserva líquida actual');
  validarMontoNoNegativo(ingresoMensualBaseCents, 'El ingreso mensual base');
  validarMontoNoNegativo(liquidacionInicialCents, 'La liquidación inicial');
  validarEnteroEnRango(
    mesesBaseObjetivo,
    1,
    MAX_MESES_OBJETIVO,
    'Los meses base objetivo',
  );
  validarEnteroEnRango(
    horizonteMeses,
    1,
    MAX_HORIZONTE_MESES,
    'El horizonte de simulación',
  );

  if (aporteMensualParaFondoCents !== undefined) {
    validarMontoNoNegativo(
      aporteMensualParaFondoCents,
      'El aporte mensual para el fondo',
    );
  }

  const desgloseGastos = resolverDesgloseDesdeParametros(params);
  const listaEscenarios =
    escenarios ?? generarEscenariosEstresEstandar(choqueImprevistoReferenciaCents);

  const idsEscenarios = new Set<string>();
  for (const esc of listaEscenarios) {
    validarEscenario(esc);
    if (idsEscenarios.has(esc.id)) {
      throw new MoneyError(`Escenario de estrés duplicado: "${esc.id}"`);
    }
    idsEscenarios.add(esc.id);
  }

  const resultadosPorEscenario = listaEscenarios.map((escenario) =>
    simularEscenarioEstres({
      reservaLiquidaActualCents,
      ingresoMensualBaseCents,
      desgloseGastos,
      escenario,
      liquidacionInicialCents,
      horizonteMeses,
    }),
  );

  let peorEscenarioId: string | null = null;
  let maxDeficitSinAusteridad = 0;
  let maxDeficitConAusteridad = 0;
  let peorSaldoMinimo = Number.MAX_SAFE_INTEGER;

  for (const res of resultadosPorEscenario) {
    if (res.sinAusteridad.deficitMaximoCents > maxDeficitSinAusteridad) {
      maxDeficitSinAusteridad = res.sinAusteridad.deficitMaximoCents;
    }
    if (res.conAusteridad.deficitMaximoCents > maxDeficitConAusteridad) {
      maxDeficitConAusteridad = res.conAusteridad.deficitMaximoCents;
    }
    if (
      peorEscenarioId === null ||
      res.sinAusteridad.saldoMinimoCents < peorSaldoMinimo
    ) {
      peorSaldoMinimo = res.sinAusteridad.saldoMinimoCents;
      peorEscenarioId = res.escenario.id;
    }
  }

  let ajustePerfilMeses = 0;
  if (perfilEstabilidad === 'variable_comisiones') ajustePerfilMeses = 2;
  else if (perfilEstabilidad === 'freelance_independiente') ajustePerfilMeses = 3;

  const ajusteDependientesMeses = tieneDependientes ? 2 : 0;
  const mesesObjetivoTotal =
    mesesBaseObjetivo + ajustePerfilMeses + ajusteDependientesMeses;

  const fondoRecomendadoEsencialCents =
    desgloseGastos.gastoEsencialMensualCents * mesesObjetivoTotal;
  const fondoRecomendadoTotalCents =
    desgloseGastos.gastoTotalBaseMensualCents * mesesObjetivoTotal;
  const fondoPorPeorChoque = sumCents([
    reservaLiquidaActualCents,
    maxDeficitConAusteridad,
  ]);
  const fondoRecomendadoResilienciaChoqueCents = Math.max(
    fondoRecomendadoEsencialCents,
    fondoPorPeorChoque,
  );

  const brechaFondoEsencialCents = Math.max(
    0,
    fondoRecomendadoEsencialCents - reservaLiquidaActualCents,
  );
  const brechaFondoTotalCents = Math.max(
    0,
    fondoRecomendadoTotalCents - reservaLiquidaActualCents,
  );

  const coberturaRealEsencialBps =
    fondoRecomendadoEsencialCents === 0
      ? 10_000
      : dividirHalfUp(
          BigInt(reservaLiquidaActualCents) * BPS_CIEN_PORCIENTO,
          BigInt(fondoRecomendadoEsencialCents),
        );
  const coberturaEsencialBps = Math.min(10_000, coberturaRealEsencialBps);
  const coberturaTotalBps =
    fondoRecomendadoTotalCents === 0
      ? 10_000
      : Math.min(
          10_000,
          dividirHalfUp(
            BigInt(reservaLiquidaActualCents) * BPS_CIEN_PORCIENTO,
            BigInt(fondoRecomendadoTotalCents),
          ),
        );

  const aporteMensualSugerido12MesesCents =
    brechaFondoEsencialCents === 0
      ? 0
      : dividirTecho(BigInt(brechaFondoEsencialCents), 12n);

  const mesesParaCerrarBrechaEsencial =
    brechaFondoEsencialCents === 0
      ? 0
      : aporteMensualParaFondoCents !== undefined && aporteMensualParaFondoCents > 0
        ? dividirTecho(
            BigInt(brechaFondoEsencialCents),
            BigInt(aporteMensualParaFondoCents),
          )
        : null;

  // Índice compuesto de resiliencia (0..10_000 bps):
  // 50% cobertura del fondo esencial + 50% tasa de supervivencia de escenarios en austeridad
  const escenariosCount = resultadosPorEscenario.length;
  const escenariosSobrevividosAusteridad = resultadosPorEscenario.filter(
    (r) => r.conAusteridad.sobreviveChoqueCompleto,
  ).length;
  const tasaSupervivenciaBps =
    escenariosCount === 0
      ? coberturaEsencialBps
      : dividirHalfUp(
          BigInt(escenariosSobrevividosAusteridad) * BPS_CIEN_PORCIENTO,
          BigInt(escenariosCount),
        );

  const indiceResilienciaBps = dividirHalfUp(
    BigInt(coberturaEsencialBps) * 5_000n + BigInt(tasaSupervivenciaBps) * 5_000n,
    BPS_CIEN_PORCIENTO,
  );
  const nivelResiliencia = clasificarNivelResiliencia(indiceResilienciaBps);

  const recortesPrioritarios = desgloseGastos.partidasOrdenadas.filter(
    (p) => p.ahorroPosibleCents > 0,
  );

  return {
    horizonteMeses,
    desgloseGastos,
    recomendacionFondo: {
      mesesBaseObjetivo,
      ajustePerfilMeses,
      ajusteDependientesMeses,
      mesesObjetivoTotal,
      gastoEsencialMensualCents: desgloseGastos.gastoEsencialMensualCents,
      gastoTotalBaseMensualCents: desgloseGastos.gastoTotalBaseMensualCents,
      reservaLiquidaActualCents,
      fondoRecomendadoEsencialCents,
      fondoRecomendadoTotalCents,
      fondoRecomendadoResilienciaChoqueCents,
      brechaFondoEsencialCents,
      brechaFondoTotalCents,
      brechaPeorEscenarioSinAusteridadCents: maxDeficitSinAusteridad,
      brechaPeorEscenarioConAusteridadCents: maxDeficitConAusteridad,
      coberturaEsencialBps,
      coberturaRealEsencialBps,
      coberturaTotalBps,
      aporteMensualSugerido12MesesCents,
      mesesParaCerrarBrechaEsencial,
    },
    resultadosPorEscenario,
    peorEscenarioId,
    indiceResilienciaBps,
    nivelResiliencia,
    recortesPrioritarios,
  };
}

/**
 * Fachada cohesiva del motor de estrés financiero y brecha de emergencia.
 */
export const EmergencyStressEngine = {
  clasificarGastos: clasificarGastosEstres,
  calcularRunway: calcularRunwayExacto,
  generarEscenariosEstandar: generarEscenariosEstresEstandar,
  simularEscenario: simularEscenarioEstres,
  simular: simularEstresFinanciero,
} as const;
