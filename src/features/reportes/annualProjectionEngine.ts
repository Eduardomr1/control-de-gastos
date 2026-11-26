/**
 * Motor determinista de proyección patrimonial a 12 meses (hasta 60 meses),
 * velocidad de ahorro, razón deuda/ingreso (DTI) y poder adquisitivo real.
 *
 * Opera al 100% en centavos enteros y puntos básicos (`bps`, `10_000 bps = 100%`)
 * mediante aritmética entera `BigInt`, preservando la identidad contable exacta
 * en cada mes (`ΔPatrimonio = Ingresos - Gastos + Rendimientos - Intereses`) sin
 * punto flotante ni `Math.round` (BUG-001).
 */

import { DateError, type MonthKey } from '@/shared/lib/date';
import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

import {
  BPS_CIEN_PORCIENTO,
  ESCALA_FACTOR,
  avanzarIndiceEscala,
  calcularFactorMensualDesdeAnualEscala,
  calcularRatioDtiBps,
  calcularVelocidadAhorro,
  clasificarSaludDti,
  construirCurvaPoderAdquisitivo,
  dividirHalfUpBigInt,
  dividirSignedHalfUpBigInt,
  validarMontoNoNegativo,
  validarTasaBps,
  type CurvaPoderAdquisitivo,
  type NivelSaludDti,
} from './purchasingPowerCurve';

const DIVISOR_INTERES_MENSUAL = BPS_CIEN_PORCIENTO * 12n;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_HORIZONTE_MESES = 60;

export type EstrategiaAmortizacionProyeccion = 'avalancha' | 'bola_de_nieve';

export interface PasivoProyeccionInput {
  readonly id: string;
  readonly nombre: string;
  readonly saldoInicialCents: number;
  /** Tasa anual nominal (APR/CAT) en `bps` (`0..50_000`). */
  readonly tasaAnualBps: number;
  readonly pagoMinimoMensualCents: number;
}

export interface ParametrosProyeccionAnual {
  /** Meses a proyectar (`1..60`). Por defecto `12`. */
  readonly horizonteMeses?: number | undefined;
  /** Mes calendario inicial `YYYY-MM` opcional para etiquetar la serie. */
  readonly mesInicio?: MonthKey | undefined;
  /** Efectivo o cuentas líquidas disponibles al inicio en centavos (`>= 0`). */
  readonly activosLiquidosInicialesCents: number;
  /** Inversiones productivas iniciales en centavos (`>= 0`). Por defecto `0`. */
  readonly activosInvertidosInicialesCents?: number | undefined;
  /** Ingreso neto mensual base en centavos (`>= 0`). */
  readonly ingresoMensualNetoCents: number;
  /** Serie opcional de ingresos por mes que sobrescribe el ingreso base mes a mes. */
  readonly ingresosMensualesPorMesCents?: readonly number[] | undefined;
  /** Gasto mensual base en centavos (`>= 0`). */
  readonly gastoMensualCents: number;
  /** Serie opcional de gastos por mes que sobrescribe el gasto base mes a mes. */
  readonly gastosMensualesPorMesCents?: readonly number[] | undefined;
  /** Beneficio fiscal mensual estimado (ej. IVA acreditable + escudo ISR). Por defecto `0`. */
  readonly beneficioFiscalMensualCents?: number | undefined;
  /** Pasivos activos al inicio del horizonte. Por defecto `[]`. */
  readonly deudas?: readonly PasivoProyeccionInput[] | undefined;
  /** Abono extra mensual destinado a acelerar la liquidación de deudas. Por defecto `0`. */
  readonly abonoExtraMensualDeudaCents?: number | undefined;
  /** Orden de aplicación del presupuesto extra + rollover. Por defecto `'avalancha'`. */
  readonly estrategiaDeuda?: EstrategiaAmortizacionProyeccion | undefined;
  /** Rendimiento anual esperado sobre activos invertidos en `bps`. Por defecto `0`. */
  readonly rendimientoAnualInversionBps?: number | undefined;
  /** Inflación anual esperada en `bps` para la curva de poder adquisitivo. Por defecto `0`. */
  readonly inflacionAnualBps?: number | undefined;
  /** Fracción del excedente operativo positivo enviada a inversión (`0..10_000`). Por defecto `10_000`. */
  readonly porcentajeExcedenteAInversionBps?: number | undefined;
}

export interface PuntoProyeccionMensual {
  readonly mesNumero: number;
  readonly mes: MonthKey | null;
  readonly ingresoTotalCents: number;
  readonly gastoTotalCents: number;
  readonly pagoDeudaCents: number;
  readonly interesesDeudaCents: number;
  readonly capitalAmortizadoCents: number;
  readonly rendimientoInversionCents: number;
  readonly flujoAhorroOperativoCents: number;
  readonly cambioPatrimonioNominalCents: number;
  readonly activosLiquidosCents: number;
  readonly activosInvertidosCents: number;
  readonly activosTotalesCents: number;
  readonly deudaRestanteCents: number;
  readonly patrimonioNetoNominalCents: number;
  readonly patrimonioNetoRealCents: number;
  readonly erosionInflacionariaCents: number;
  readonly indiceInflacionBps: number;
  readonly factorPoderAdquisitivoBps: number;
  readonly dtiBps: number | null;
  readonly nivelDti: NivelSaludDti;
  readonly tasaAhorroBps: number | null;
  readonly velocidadAhorroRealMesCents: number;
}

export interface EstadoFinalDeudaProyeccion {
  readonly id: string;
  readonly nombre: string;
  readonly saldoInicialCents: number;
  readonly saldoFinalCents: number;
  readonly interesesPagadosCents: number;
  readonly totalPagadoCents: number;
  readonly liquidadaEnMes: number | null;
}

export interface ProyeccionPatrimonioAnual {
  readonly horizonteMeses: number;
  readonly estrategiaDeuda: EstrategiaAmortizacionProyeccion;
  readonly activosInicialesCents: number;
  readonly deudaInicialTotalCents: number;
  readonly patrimonioNetoInicialCents: number;
  readonly activosFinalesCents: number;
  readonly deudaFinalTotalCents: number;
  readonly patrimonioNetoFinalNominalCents: number;
  readonly patrimonioNetoFinalRealCents: number;
  readonly crecimientoPatrimonialNominalCents: number;
  readonly crecimientoPatrimonialRealCents: number;
  readonly velocidadAhorroMensualPromedioNominalCents: number;
  readonly velocidadAhorroMensualPromedioRealCents: number;
  readonly tasaAhorroPromedioBps: number | null;
  readonly dtiInicialBps: number | null;
  readonly dtiFinalBps: number | null;
  readonly dtiPromedioBps: number | null;
  readonly nivelDtiInicial: NivelSaludDti;
  readonly nivelDtiFinal: NivelSaludDti;
  readonly totalIngresosProyectadosCents: number;
  readonly totalGastosProyectadosCents: number;
  readonly totalPagosDeudaCents: number;
  readonly totalInteresesDeudaCents: number;
  readonly totalRendimientosInversionCents: number;
  readonly deudasLiquidadasCount: number;
  /** `0` si inició sin deuda, `1..H` si liquidó dentro del horizonte, `null` si aún debe. */
  readonly mesLibertadDeudas: number | null;
  /** `0` si inició >= 0, `1..H` si cruzó a positivo, `null` si cerró negativo. */
  readonly mesesHastaPatrimonioPositivo: number | null;
  readonly curvaPoderAdquisitivo: CurvaPoderAdquisitivo;
  readonly estadoFinalDeudas: readonly EstadoFinalDeudaProyeccion[];
  readonly curvaMensual: readonly PuntoProyeccionMensual[];
}

function monthKeyToIndex(mes: MonthKey): number {
  if (!MONTH_KEY_RE.test(mes)) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }
  const [anioStr, mesStr] = mes.split('-');
  return Number(anioStr) * 12 + (Number(mesStr) - 1);
}

function indexToMonthKey(index: number): MonthKey {
  const anio = Math.floor(index / 12);
  const mes = (index % 12) + 1;
  return `${String(anio).padStart(4, '0')}-${String(mes).padStart(2, '0')}`;
}

interface DeudaMutable {
  readonly id: string;
  readonly nombre: string;
  readonly saldoInicialCents: number;
  readonly tasaAnualBps: number;
  readonly pagoMinimoMensualCents: number;
  saldoRestanteCents: number;
  interesesPagadosCents: number;
  totalPagadoCents: number;
  liquidadaEnMes: number | null;
}

function ordenarPorPrioridadDeuda(
  deudas: readonly DeudaMutable[],
  estrategia: EstrategiaAmortizacionProyeccion,
): DeudaMutable[] {
  return [...deudas].sort((a, b) => {
    if (estrategia === 'avalancha') {
      if (b.tasaAnualBps !== a.tasaAnualBps) {
        return b.tasaAnualBps - a.tasaAnualBps;
      }
      if (a.saldoRestanteCents !== b.saldoRestanteCents) {
        return a.saldoRestanteCents - b.saldoRestanteCents;
      }
      return a.id.localeCompare(b.id);
    }

    if (a.saldoRestanteCents !== b.saldoRestanteCents) {
      return a.saldoRestanteCents - b.saldoRestanteCents;
    }
    if (b.tasaAnualBps !== a.tasaAnualBps) {
      return b.tasaAnualBps - a.tasaAnualBps;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Proyecta el patrimonio neto nominal y real, el flujo mensual de ahorro, la
 * amortización multi-deuda con rollover y la evolución del DTI en centavos enteros.
 */
export function proyectarPatrimonioAnual(
  params: ParametrosProyeccionAnual,
): ProyeccionPatrimonioAnual {
  const {
    horizonteMeses = 12,
    mesInicio,
    activosLiquidosInicialesCents,
    activosInvertidosInicialesCents = 0,
    ingresoMensualNetoCents,
    ingresosMensualesPorMesCents,
    gastoMensualCents,
    gastosMensualesPorMesCents,
    beneficioFiscalMensualCents = 0,
    deudas = [],
    abonoExtraMensualDeudaCents = 0,
    estrategiaDeuda = 'avalancha',
    rendimientoAnualInversionBps = 0,
    inflacionAnualBps = 0,
    porcentajeExcedenteAInversionBps = 10_000,
  } = params;

  if (
    !Number.isInteger(horizonteMeses) ||
    horizonteMeses < 1 ||
    horizonteMeses > MAX_HORIZONTE_MESES
  ) {
    throw new MoneyError(
      `El horizonte en meses debe ser un entero entre 1 y ${MAX_HORIZONTE_MESES}`,
    );
  }

  const mesInicioIdx = mesInicio !== undefined ? monthKeyToIndex(mesInicio) : null;

  validarMontoNoNegativo(
    activosLiquidosInicialesCents,
    'Los activos líquidos iniciales',
  );
  validarMontoNoNegativo(
    activosInvertidosInicialesCents,
    'Los activos invertidos iniciales',
  );
  validarMontoNoNegativo(ingresoMensualNetoCents, 'El ingreso mensual neto');
  validarMontoNoNegativo(gastoMensualCents, 'El gasto mensual');
  validarMontoNoNegativo(
    beneficioFiscalMensualCents,
    'El beneficio fiscal mensual',
  );
  validarMontoNoNegativo(
    abonoExtraMensualDeudaCents,
    'El abono extra mensual a deuda',
  );
  validarTasaBps(rendimientoAnualInversionBps, 'El rendimiento anual');
  validarTasaBps(inflacionAnualBps, 'La inflación anual');
  validarTasaBps(
    porcentajeExcedenteAInversionBps,
    'El porcentaje de excedente a inversión',
    10_000,
  );

  if (ingresosMensualesPorMesCents !== undefined) {
    for (const monto of ingresosMensualesPorMesCents) {
      validarMontoNoNegativo(monto, 'Cada ingreso mensual programado');
    }
  }
  if (gastosMensualesPorMesCents !== undefined) {
    for (const monto of gastosMensualesPorMesCents) {
      validarMontoNoNegativo(monto, 'Cada gasto mensual programado');
    }
  }

  const idsVistos = new Set<string>();
  const deudasEstado: DeudaMutable[] = deudas.map((d) => {
    const id = d.id.trim();
    if (id === '') {
      throw new Error('Cada pasivo requiere un id no vacío');
    }
    if (idsVistos.has(id)) {
      throw new Error(`Pasivo duplicado con id "${id}"`);
    }
    idsVistos.add(id);

    validarMontoNoNegativo(d.saldoInicialCents, `El saldo inicial de ${d.nombre}`);
    validarTasaBps(d.tasaAnualBps, `La tasa anual de ${d.nombre}`);
    validarMontoNoNegativo(
      d.pagoMinimoMensualCents,
      `El pago mínimo de ${d.nombre}`,
    );

    return {
      id,
      nombre: d.nombre.trim() || id,
      saldoInicialCents: d.saldoInicialCents,
      tasaAnualBps: d.tasaAnualBps,
      pagoMinimoMensualCents: d.pagoMinimoMensualCents,
      saldoRestanteCents: d.saldoInicialCents,
      interesesPagadosCents: 0,
      totalPagadoCents: 0,
      liquidadaEnMes: d.saldoInicialCents === 0 ? 0 : null,
    };
  });

  const activosInicialesCents = sumCents([
    activosLiquidosInicialesCents,
    activosInvertidosInicialesCents,
  ]);
  const deudaInicialTotalCents = sumCents(
    deudasEstado.map((d) => d.saldoInicialCents),
  );
  const patrimonioNetoInicialCents = activosInicialesCents - deudaInicialTotalCents;

  const presupuestoBaseMinimosCents = sumCents(
    deudasEstado
      .filter((d) => d.saldoInicialCents > 0)
      .map((d) => d.pagoMinimoMensualCents),
  );
  const compromisoMensualDeudaCents =
    deudaInicialTotalCents > 0
      ? sumCents([presupuestoBaseMinimosCents, abonoExtraMensualDeudaCents])
      : 0;

  const factorRendimientoMensual = calcularFactorMensualDesdeAnualEscala(
    rendimientoAnualInversionBps,
  );
  const factorInflacionMensual =
    calcularFactorMensualDesdeAnualEscala(inflacionAnualBps);

  let activosLiquidos = activosLiquidosInicialesCents;
  let activosInvertidos = activosInvertidosInicialesCents;
  let patrimonioPrevio = patrimonioNetoInicialCents;
  let indiceInflacion = ESCALA_FACTOR;

  let mesLibertadDeudas: number | null = deudaInicialTotalCents === 0 ? 0 : null;
  let mesesHastaPatrimonioPositivo: number | null =
    patrimonioNetoInicialCents >= 0 ? 0 : null;

  interface PasoSinCurva {
    readonly mesNumero: number;
    readonly mes: MonthKey | null;
    readonly ingresoTotalCents: number;
    readonly gastoTotalCents: number;
    readonly pagoDeudaCents: number;
    readonly interesesDeudaCents: number;
    readonly capitalAmortizadoCents: number;
    readonly rendimientoInversionCents: number;
    readonly flujoAhorroOperativoCents: number;
    readonly cambioPatrimonioNominalCents: number;
    readonly activosLiquidosCents: number;
    readonly activosInvertidosCents: number;
    readonly activosTotalesCents: number;
    readonly deudaRestanteCents: number;
    readonly patrimonioNetoNominalCents: number;
    readonly dtiBps: number | null;
    readonly nivelDti: NivelSaludDti;
    readonly tasaAhorroBps: number | null;
    readonly velocidadAhorroRealMesCents: number;
  }

  const pasos: PasoSinCurva[] = [];
  const patrimoniosNominales: number[] = [];

  for (let m = 1; m <= horizonteMeses; m += 1) {
    indiceInflacion = avanzarIndiceEscala(indiceInflacion, factorInflacionMensual);

    const ingresoBaseMes =
      ingresosMensualesPorMesCents?.[m - 1] ?? ingresoMensualNetoCents;
    const ingresoTotalCents = sumCents([
      ingresoBaseMes,
      beneficioFiscalMensualCents,
    ]);
    const gastoTotalCents =
      gastosMensualesPorMesCents?.[m - 1] ?? gastoMensualCents;

    // 1. Rendimiento compuesto mensual sobre activos invertidos
    let rendimientoInversionCents = 0;
    if (activosInvertidos > 0 && rendimientoAnualInversionBps > 0) {
      rendimientoInversionCents = dividirHalfUpBigInt(
        BigInt(activosInvertidos) * (factorRendimientoMensual - ESCALA_FACTOR),
        ESCALA_FACTOR,
      );
      activosInvertidos = sumCents([activosInvertidos, rendimientoInversionCents]);
    }

    // 2. Interés mensual exacto en deudas activas y asignación de pagos con rollover
    const activas = deudasEstado.filter((d) => d.saldoRestanteCents > 0);
    let interesesDeudaCents = 0;
    let pagoDeudaCents = 0;

    if (activas.length > 0) {
      for (const d of activas) {
        const interes =
          d.tasaAnualBps === 0
            ? 0
            : dividirHalfUpBigInt(
                BigInt(d.saldoRestanteCents) * BigInt(d.tasaAnualBps),
                DIVISOR_INTERES_MENSUAL,
              );
        d.saldoRestanteCents = sumCents([d.saldoRestanteCents, interes]);
        d.interesesPagadosCents = sumCents([d.interesesPagadosCents, interes]);
        interesesDeudaCents = sumCents([interesesDeudaCents, interes]);
      }

      const adeudadoTotal = sumCents(activas.map((d) => d.saldoRestanteCents));
      const presupuestoDisponible = Math.min(
        compromisoMensualDeudaCents,
        adeudadoTotal,
      );
      let presupuestoRestante = presupuestoDisponible;

      // Primero cubrir pagos mínimos de todas las deudas activas
      for (const d of activas) {
        if (presupuestoRestante === 0) break;
        const pagoMin = Math.min(
          d.saldoRestanteCents,
          d.pagoMinimoMensualCents,
          presupuestoRestante,
        );
        if (pagoMin > 0) {
          d.saldoRestanteCents -= pagoMin;
          d.totalPagadoCents = sumCents([d.totalPagadoCents, pagoMin]);
          presupuestoRestante -= pagoMin;
          pagoDeudaCents = sumCents([pagoDeudaCents, pagoMin]);
        }
      }

      // Asignar rollover + abono extra según estrategia (avalancha o bola de nieve)
      if (presupuestoRestante > 0) {
        const priorizadas = ordenarPorPrioridadDeuda(
          activas.filter((d) => d.saldoRestanteCents > 0),
          estrategiaDeuda,
        );
        for (const d of priorizadas) {
          if (presupuestoRestante === 0) break;
          const abonoExtra = Math.min(d.saldoRestanteCents, presupuestoRestante);
          if (abonoExtra > 0) {
            d.saldoRestanteCents -= abonoExtra;
            d.totalPagadoCents = sumCents([d.totalPagadoCents, abonoExtra]);
            presupuestoRestante -= abonoExtra;
            pagoDeudaCents = sumCents([pagoDeudaCents, abonoExtra]);
          }
        }
      }

      for (const d of activas) {
        if (d.saldoRestanteCents === 0 && d.liquidadaEnMes === null) {
          d.liquidadaEnMes = m;
        }
      }
    }

    const capitalAmortizadoCents = pagoDeudaCents - interesesDeudaCents;

    // 3. Flujo operativo neto y asignación líquido vs inversión
    const flujoAhorroOperativoCents =
      ingresoTotalCents - gastoTotalCents - pagoDeudaCents;

    if (flujoAhorroOperativoCents >= 0) {
      const haciaInversion =
        porcentajeExcedenteAInversionBps === 0
          ? 0
          : porcentajeExcedenteAInversionBps === 10_000
            ? flujoAhorroOperativoCents
            : dividirHalfUpBigInt(
                BigInt(flujoAhorroOperativoCents) *
                  BigInt(porcentajeExcedenteAInversionBps),
                BPS_CIEN_PORCIENTO,
              );
      const haciaLiquido = flujoAhorroOperativoCents - haciaInversion;
      activosInvertidos = sumCents([activosInvertidos, haciaInversion]);
      activosLiquidos += haciaLiquido;
      assertCents(activosLiquidos);
    } else {
      let faltante = -flujoAhorroOperativoCents;
      if (activosLiquidos > 0) {
        const retiroLiquido = Math.min(activosLiquidos, faltante);
        activosLiquidos -= retiroLiquido;
        faltante -= retiroLiquido;
      }
      if (faltante > 0 && activosInvertidos > 0) {
        const retiroInversion = Math.min(activosInvertidos, faltante);
        activosInvertidos -= retiroInversion;
        faltante -= retiroInversion;
      }
      if (faltante > 0) {
        activosLiquidos -= faltante;
        assertCents(activosLiquidos);
      }
    }

    const activosTotalesCents = activosLiquidos + activosInvertidos;
    assertCents(activosTotalesCents);
    const deudaRestanteCents = sumCents(
      deudasEstado.map((d) => d.saldoRestanteCents),
    );
    const patrimonioNetoNominalCents = activosTotalesCents - deudaRestanteCents;
    assertCents(patrimonioNetoNominalCents);

    const cambioPatrimonioNominalCents =
      patrimonioNetoNominalCents - patrimonioPrevio;
    patrimonioPrevio = patrimonioNetoNominalCents;

    if (mesLibertadDeudas === null && deudaRestanteCents === 0) {
      mesLibertadDeudas = m;
    }
    if (
      mesesHastaPatrimonioPositivo === null &&
      patrimonioNetoNominalCents >= 0
    ) {
      mesesHastaPatrimonioPositivo = m;
    }

    const dtiBps = calcularRatioDtiBps(pagoDeudaCents, ingresoTotalCents);
    const nivelDti = clasificarSaludDti(dtiBps);
    const velocidad = calcularVelocidadAhorro({
      ingresoMensualCents: ingresoTotalCents,
      ahorroNominalMesCents: cambioPatrimonioNominalCents,
      indiceInflacionEscala: indiceInflacion,
    });

    patrimoniosNominales.push(patrimonioNetoNominalCents);
    pasos.push({
      mesNumero: m,
      mes: mesInicioIdx !== null ? indexToMonthKey(mesInicioIdx + m - 1) : null,
      ingresoTotalCents,
      gastoTotalCents,
      pagoDeudaCents,
      interesesDeudaCents,
      capitalAmortizadoCents,
      rendimientoInversionCents,
      flujoAhorroOperativoCents,
      cambioPatrimonioNominalCents,
      activosLiquidosCents: activosLiquidos,
      activosInvertidosCents: activosInvertidos,
      activosTotalesCents,
      deudaRestanteCents,
      patrimonioNetoNominalCents,
      dtiBps,
      nivelDti,
      tasaAhorroBps: velocidad.tasaAhorroBps,
      velocidadAhorroRealMesCents: velocidad.ahorroRealMesCents,
    });
  }

  const curvaPoderAdquisitivo = construirCurvaPoderAdquisitivo({
    valoresNominalesCents: patrimoniosNominales,
    inflacionAnualBps,
    mesesOffset: 1,
  });

  const curvaMensual: PuntoProyeccionMensual[] = pasos.map((paso, idx) => {
    const puntoReal = curvaPoderAdquisitivo.puntos[idx]!;
    return {
      ...paso,
      patrimonioNetoRealCents: puntoReal.realCents,
      erosionInflacionariaCents: puntoReal.diferenciaNominalRealCents,
      indiceInflacionBps: puntoReal.indiceInflacionBps,
      factorPoderAdquisitivoBps: puntoReal.factorPoderAdquisitivoBps,
    };
  });

  const ultimo = curvaMensual[curvaMensual.length - 1]!;
  const primero = curvaMensual[0]!;

  const totalIngresosProyectadosCents = sumCents(
    curvaMensual.map((p) => p.ingresoTotalCents),
  );
  const totalGastosProyectadosCents = sumCents(
    curvaMensual.map((p) => p.gastoTotalCents),
  );
  const totalPagosDeudaCents = sumCents(curvaMensual.map((p) => p.pagoDeudaCents));
  const totalInteresesDeudaCents = sumCents(
    curvaMensual.map((p) => p.interesesDeudaCents),
  );
  const totalRendimientosInversionCents = sumCents(
    curvaMensual.map((p) => p.rendimientoInversionCents),
  );

  const crecimientoPatrimonialNominalCents =
    ultimo.patrimonioNetoNominalCents - patrimonioNetoInicialCents;
  const crecimientoPatrimonialRealCents =
    ultimo.patrimonioNetoRealCents - patrimonioNetoInicialCents;

  const velocidadAhorroMensualPromedioNominalCents = dividirSignedHalfUpBigInt(
    BigInt(crecimientoPatrimonialNominalCents),
    BigInt(horizonteMeses),
  );
  const velocidadAhorroMensualPromedioRealCents = dividirSignedHalfUpBigInt(
    BigInt(crecimientoPatrimonialRealCents),
    BigInt(horizonteMeses),
  );

  const tasaAhorroPromedioBps =
    totalIngresosProyectadosCents === 0
      ? null
      : dividirSignedHalfUpBigInt(
          BigInt(crecimientoPatrimonialNominalCents) * BPS_CIEN_PORCIENTO,
          BigInt(totalIngresosProyectadosCents),
        );

  const dtiPromedioBps = calcularRatioDtiBps(
    totalPagosDeudaCents,
    totalIngresosProyectadosCents,
  );

  const estadoFinalDeudas: EstadoFinalDeudaProyeccion[] = deudasEstado.map(
    (d) => ({
      id: d.id,
      nombre: d.nombre,
      saldoInicialCents: d.saldoInicialCents,
      saldoFinalCents: d.saldoRestanteCents,
      interesesPagadosCents: d.interesesPagadosCents,
      totalPagadoCents: d.totalPagadoCents,
      liquidadaEnMes: d.liquidadaEnMes,
    }),
  );

  const deudasLiquidadasCount = estadoFinalDeudas.filter(
    (d) => d.saldoInicialCents > 0 && d.saldoFinalCents === 0,
  ).length;

  return {
    horizonteMeses,
    estrategiaDeuda,
    activosInicialesCents,
    deudaInicialTotalCents,
    patrimonioNetoInicialCents,
    activosFinalesCents: ultimo.activosTotalesCents,
    deudaFinalTotalCents: ultimo.deudaRestanteCents,
    patrimonioNetoFinalNominalCents: ultimo.patrimonioNetoNominalCents,
    patrimonioNetoFinalRealCents: ultimo.patrimonioNetoRealCents,
    crecimientoPatrimonialNominalCents,
    crecimientoPatrimonialRealCents,
    velocidadAhorroMensualPromedioNominalCents,
    velocidadAhorroMensualPromedioRealCents,
    tasaAhorroPromedioBps,
    dtiInicialBps: primero.dtiBps,
    dtiFinalBps: ultimo.dtiBps,
    dtiPromedioBps,
    nivelDtiInicial: primero.nivelDti,
    nivelDtiFinal: ultimo.nivelDti,
    totalIngresosProyectadosCents,
    totalGastosProyectadosCents,
    totalPagosDeudaCents,
    totalInteresesDeudaCents,
    totalRendimientosInversionCents,
    deudasLiquidadasCount,
    mesLibertadDeudas,
    mesesHastaPatrimonioPositivo,
    curvaPoderAdquisitivo,
    estadoFinalDeudas,
    curvaMensual,
  };
}
