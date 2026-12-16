/**
 * Sincronizador determinista de facturas con el calendario de nómina
 * (`PaycheckAlignerEngine`).
 *
 * Un presupuesto mensual puede cuadrar a fin de mes y aun así quedar en rojo a
 * mitad de mes: la renta vence el día 1 y la quincena llega el 15. Este motor
 * construye el libro diario de liquidez del mes local (pagos semanales,
 * catorcenales, quincenales o mensuales), mide el valle negativo intra-mes
 * (`deficitIntraMesCents`), reprograma cada factura dentro de su ventana de
 * flexibilidad para alinearla con los días de pago, fracciona en parcialidades
 * las facturas que lo permiten cuando el valle persiste y califica la holgura
 * del excedente en puntos básicos.
 *
 * Toda la aritmética monetaria opera en centavos enteros (`assertCents`,
 * `sumCents`, `splitCents`) y `bps` (`10_000 bps = 100.00%`) mediante `BigInt`,
 * sin punto flotante ni `Math.round` (BUG-001). El calendario usa los días
 * reales del mes local con `diasDelMes` (incluye bisiestos), sin pasar por UTC.
 */

import { DateError, diasDelMes, type MonthKey } from '@/shared/lib/date';
import {
  allocateCents,
  assertCents,
  MoneyError,
  splitCents,
  sumCents,
} from '@/shared/lib/money';

const BPS_CIEN_PORCIENTO = 10_000n;
const MONTH_KEY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MAX_DIAS_FLEXIBILIDAD = 30;
const MAX_PARCIALIDADES = 6;

export type FrecuenciaPagoNomina = 'semanal' | 'catorcenal' | 'quincenal' | 'mensual';

export type PrioridadFacturaNomina = 'critica' | 'normal' | 'flexible';

export type NivelLiquidezExcedente = 'critica' | 'ajustada' | 'estable' | 'holgada';

export interface IngresoPeriodicoInput {
  readonly id: string;
  readonly nombre: string;
  /** Monto neto recibido en cada pago en centavos (`>= 0`). */
  readonly montoPorPagoCents: number;
  readonly frecuencia: FrecuenciaPagoNomina;
  /**
   * Día ancla del primer pago del mes:
   * - `'semanal'`: `1..7`, se repite cada 7 días.
   * - `'catorcenal'`: `1..14`, se repite cada 14 días.
   * - `'quincenal'`: `1..15`; el segundo pago cae 15 días después
   *   (si el ancla es `15`, el segundo pago es el último día del mes).
   * - `'mensual'`: `1..31`, recortado al último día del mes.
   */
  readonly diaPago: number;
}

export interface OcurrenciaPagoNomina {
  readonly id: string;
  readonly ingresoId: string;
  readonly nombre: string;
  readonly dia: number;
  readonly montoCents: number;
}

export interface FacturaNominaInput {
  readonly id: string;
  readonly nombre: string;
  readonly montoCents: number;
  /** Día de vencimiento `1..31` (recortado al último día del mes). */
  readonly diaVencimiento: number;
  /** Días que se permite adelantar el pago (`0..30`). Por defecto `0`. */
  readonly diasFlexAntes?: number | undefined;
  /** Días de prórroga o cambio de fecha de corte negociable (`0..30`). Por defecto `0`. */
  readonly diasFlexDespues?: number | undefined;
  /** Por defecto `'normal'`. */
  readonly prioridad?: PrioridadFacturaNomina | undefined;
  /** Parcialidades máximas permitidas (`1..6`). `1` = no fraccionable. Por defecto `1`. */
  readonly maxParcialidades?: number | undefined;
}

export interface ParcialidadFacturaNomina {
  readonly numero: number;
  readonly dia: number;
  readonly montoCents: number;
}

export interface AsignacionFacturaNomina {
  readonly facturaId: string;
  readonly nombre: string;
  readonly prioridad: PrioridadFacturaNomina;
  readonly montoCents: number;
  readonly diaVencimientoOriginal: number;
  /** Día del primer (o único) pago programado. */
  readonly diaPagoAsignado: number;
  /** Positivo = se pospone; negativo = se adelanta. */
  readonly desplazamientoDias: number;
  readonly alineadaANomina: boolean;
  /** Último pago de nómina recibido en o antes de `diaPagoAsignado`, o `null`. */
  readonly pagoAsociadoId: string | null;
  readonly fraccionada: boolean;
  readonly parcialidades: readonly ParcialidadFacturaNomina[];
}

export interface MovimientoDiarioInput {
  readonly dia: number;
  readonly montoCents: number;
}

export interface SaldoDiarioLiquidez {
  readonly dia: number;
  readonly ingresosCents: number;
  readonly egresosCents: number;
  readonly saldoCierreCents: number;
}

export interface LineaTiempoLiquidez {
  readonly diasMes: number;
  readonly saldoInicialCents: number;
  readonly ingresosTotalesCents: number;
  readonly egresosTotalesCents: number;
  readonly saldoFinalCents: number;
  readonly saldoMinimoCents: number;
  /** Primer día en que se registra el saldo mínimo (`0` = el saldo inicial es el mínimo). */
  readonly diaSaldoMinimo: number;
  /** Profundidad del valle negativo intra-mes (`max(0, -saldoMinimo)`). */
  readonly deficitIntraMesCents: number;
  readonly diasEnNegativo: number;
  readonly saldosDiarios: readonly SaldoDiarioLiquidez[];
}

export interface PuntajeLiquidezExcedente {
  readonly colchonObjetivoCents: number;
  readonly componenteValleBps: number;
  readonly componenteExcedenteBps: number;
  readonly componenteDiasHolgadosBps: number;
  readonly diasHolgados: number;
  /** `50%` valle mínimo vs colchón + `30%` tasa de excedente + `20%` días holgados. */
  readonly puntajeBps: number;
  readonly nivel: NivelLiquidezExcedente;
}

export interface ParametrosAlineacionNomina {
  readonly mes: MonthKey;
  readonly saldoInicialCents: number;
  readonly ingresos: readonly IngresoPeriodicoInput[];
  readonly facturas: readonly FacturaNominaInput[];
  /** Si `false`, nunca fracciona facturas. Por defecto `true`. */
  readonly permitirFraccionamiento?: boolean | undefined;
  /** Colchón mínimo deseado. Por defecto `halfUp(egresos / 4)` (una semana de egresos). */
  readonly colchonObjetivoCents?: number | undefined;
}

export interface ResultadoAlineacionNomina {
  readonly mes: MonthKey;
  readonly diasMes: number;
  readonly calendarioPagos: readonly OcurrenciaPagoNomina[];
  readonly lineaTiempoOriginal: LineaTiempoLiquidez;
  readonly lineaTiempoOptimizada: LineaTiempoLiquidez;
  readonly asignaciones: readonly AsignacionFacturaNomina[];
  readonly deficitIntraMesOriginalCents: number;
  readonly deficitIntraMesOptimizadoCents: number;
  readonly reduccionDeficitCents: number;
  readonly valleEliminado: boolean;
  readonly facturasMovidasCount: number;
  readonly facturasFraccionadasCount: number;
  readonly ingresoTotalMesCents: number;
  readonly egresoTotalMesCents: number;
  readonly excedenteMesCents: number;
  readonly puntajeLiquidez: PuntajeLiquidezExcedente;
}

interface FacturaNormalizada {
  readonly id: string;
  readonly nombre: string;
  readonly montoCents: number;
  readonly vencimiento: number;
  readonly diaMinimo: number;
  readonly diaMaximo: number;
  readonly prioridad: PrioridadFacturaNomina;
  readonly maxParcialidades: number;
  readonly indiceEntrada: number;
}

const ORDEN_PRIORIDAD: Readonly<Record<PrioridadFacturaNomina, number>> = {
  critica: 0,
  normal: 1,
  flexible: 2,
};

const RANGO_DIA_PAGO: Readonly<Record<FrecuenciaPagoNomina, number>> = {
  semanal: 7,
  catorcenal: 14,
  quincenal: 15,
  mensual: 31,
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

function resolverDiasDelMes(mes: MonthKey): number {
  const match = MONTH_KEY_RE.exec(mes);
  if (!match) {
    throw new DateError(`MonthKey inválido: "${mes}"`);
  }
  return diasDelMes(Number(match[1]), Number(match[2]));
}

function diasDePagoDeIngreso(
  ingreso: IngresoPeriodicoInput,
  diasMes: number,
): number[] {
  const { frecuencia, diaPago } = ingreso;
  if (frecuencia === 'mensual') {
    return [Math.min(diaPago, diasMes)];
  }
  if (frecuencia === 'quincenal') {
    const segundo = diaPago === 15 ? diasMes : Math.min(diaPago + 15, diasMes);
    return [diaPago, segundo];
  }
  const paso = frecuencia === 'semanal' ? 7 : 14;
  const dias: number[] = [];
  for (let d = diaPago; d <= diasMes; d += paso) {
    dias.push(d);
  }
  return dias;
}

/**
 * Genera las ocurrencias de pago de nómina del mes local indicado, ordenadas
 * por día y luego por id de ingreso.
 */
export function generarCalendarioPagos(
  mes: MonthKey,
  ingresos: readonly IngresoPeriodicoInput[],
): OcurrenciaPagoNomina[] {
  const diasMes = resolverDiasDelMes(mes);
  const idsVistos = new Set<string>();
  const ocurrencias: OcurrenciaPagoNomina[] = [];

  for (const ingreso of ingresos) {
    const idLimpio = ingreso.id.trim();
    if (idLimpio === '') {
      throw new Error('Cada ingreso periódico requiere un id no vacío');
    }
    if (idsVistos.has(idLimpio)) {
      throw new MoneyError(`Ingreso periódico duplicado: "${idLimpio}"`);
    }
    idsVistos.add(idLimpio);

    assertCents(ingreso.montoPorPagoCents);
    if (ingreso.montoPorPagoCents < 0) {
      throw new MoneyError(`El monto por pago de "${ingreso.nombre}" no puede ser negativo`);
    }
    const rango = RANGO_DIA_PAGO[ingreso.frecuencia];
    if (rango === undefined) {
      throw new MoneyError(`Frecuencia de pago no soportada: "${String(ingreso.frecuencia)}"`);
    }
    validarEnteroEnRango(
      ingreso.diaPago,
      1,
      rango,
      `El día de pago ${ingreso.frecuencia} de "${ingreso.nombre}"`,
    );

    diasDePagoDeIngreso(ingreso, diasMes).forEach((dia, idx) => {
      ocurrencias.push({
        id: `${idLimpio}#${idx + 1}`,
        ingresoId: idLimpio,
        nombre: ingreso.nombre,
        dia,
        montoCents: ingreso.montoPorPagoCents,
      });
    });
  }

  return ocurrencias.sort((a, b) => {
    if (a.dia !== b.dia) return a.dia - b.dia;
    return a.ingresoId.localeCompare(b.ingresoId);
  });
}

/**
 * Construye el libro diario de liquidez del mes. En un mismo día los ingresos
 * se acreditan antes de cargar los egresos, por lo que el saldo de cierre
 * diario captura exactamente el valle intra-mes.
 */
export function construirLineaTiempoLiquidez(params: {
  readonly diasMes: number;
  readonly saldoInicialCents: number;
  readonly ingresos: readonly MovimientoDiarioInput[];
  readonly egresos: readonly MovimientoDiarioInput[];
}): LineaTiempoLiquidez {
  const { diasMes, saldoInicialCents, ingresos, egresos } = params;
  validarEnteroEnRango(diasMes, 28, 31, 'Los días del mes');
  assertCents(saldoInicialCents);

  const ingresosPorDia = new Array<number>(diasMes + 1).fill(0);
  const egresosPorDia = new Array<number>(diasMes + 1).fill(0);

  const acumular = (
    destino: number[],
    movimientos: readonly MovimientoDiarioInput[],
    etiqueta: string,
  ): void => {
    for (const mov of movimientos) {
      validarEnteroEnRango(mov.dia, 1, diasMes, `El día del ${etiqueta}`);
      assertCents(mov.montoCents);
      if (mov.montoCents < 0) {
        throw new MoneyError(`El monto del ${etiqueta} no puede ser negativo`);
      }
      destino[mov.dia] = sumCents([destino[mov.dia] ?? 0, mov.montoCents]);
    }
  };
  acumular(ingresosPorDia, ingresos, 'ingreso');
  acumular(egresosPorDia, egresos, 'egreso');

  let saldo = saldoInicialCents;
  let saldoMinimoCents = saldoInicialCents;
  let diaSaldoMinimo = 0;
  let diasEnNegativo = 0;
  const saldosDiarios: SaldoDiarioLiquidez[] = [];

  for (let dia = 1; dia <= diasMes; dia += 1) {
    const ingresosCents = ingresosPorDia[dia] ?? 0;
    const egresosCents = egresosPorDia[dia] ?? 0;
    saldo = sumCents([saldo, ingresosCents, -egresosCents]);
    if (saldo < saldoMinimoCents) {
      saldoMinimoCents = saldo;
      diaSaldoMinimo = dia;
    }
    if (saldo < 0) diasEnNegativo += 1;
    saldosDiarios.push({ dia, ingresosCents, egresosCents, saldoCierreCents: saldo });
  }

  return {
    diasMes,
    saldoInicialCents,
    ingresosTotalesCents: sumCents(ingresosPorDia),
    egresosTotalesCents: sumCents(egresosPorDia),
    saldoFinalCents: saldo,
    saldoMinimoCents,
    diaSaldoMinimo,
    deficitIntraMesCents: Math.max(0, -saldoMinimoCents),
    diasEnNegativo,
    saldosDiarios,
  };
}

/**
 * Planificador de parcialidades: reparte `montoCents` entre los días indicados
 * (estrictamente crecientes) sin perder ni inventar centavos. Si se omiten
 * `pesos`, reparte equitativamente con `splitCents`; con `pesos`, usa Hamilton
 * vía `allocateCents`.
 */
export function planificarParcialidades(
  montoCents: number,
  dias: readonly number[],
  pesos?: readonly number[] | undefined,
): ParcialidadFacturaNomina[] {
  assertCents(montoCents);
  if (montoCents <= 0) {
    throw new MoneyError('El monto a fraccionar debe ser mayor a cero');
  }
  if (dias.length < 1 || dias.length > MAX_PARCIALIDADES) {
    throw new MoneyError(
      `El número de parcialidades debe estar entre 1 y ${MAX_PARCIALIDADES}`,
    );
  }
  if (montoCents < dias.length) {
    throw new MoneyError('Cada parcialidad debe ser de al menos un centavo');
  }
  for (let i = 0; i < dias.length; i += 1) {
    const dia = dias[i]!;
    validarEnteroEnRango(dia, 1, 31, 'El día de la parcialidad');
    if (i > 0 && dia <= dias[i - 1]!) {
      throw new MoneyError('Los días de las parcialidades deben ser estrictamente crecientes');
    }
  }
  if (pesos !== undefined && pesos.length !== dias.length) {
    throw new MoneyError('La cantidad de pesos debe coincidir con el número de parcialidades');
  }

  const montos =
    pesos === undefined
      ? splitCents(montoCents, dias.length)
      : allocateCents(montoCents, pesos);
  return dias.map((dia, idx) => ({
    numero: idx + 1,
    dia,
    montoCents: montos[idx] ?? 0,
  }));
}

function clasificarNivelLiquidez(puntajeBps: number): NivelLiquidezExcedente {
  if (puntajeBps < 2_500) return 'critica';
  if (puntajeBps < 5_000) return 'ajustada';
  if (puntajeBps < 7_500) return 'estable';
  return 'holgada';
}

/**
 * Califica la liquidez del excedente mensual en `bps` combinando el valle
 * mínimo frente al colchón objetivo (50%), la tasa de excedente sobre el
 * ingreso (30%, `20%` de ahorro = máximo) y los días con saldo holgado (20%).
 */
export function calcularPuntajeLiquidez(
  linea: LineaTiempoLiquidez,
  colchonObjetivoCents?: number | undefined,
): PuntajeLiquidezExcedente {
  if (colchonObjetivoCents !== undefined) {
    assertCents(colchonObjetivoCents);
    if (colchonObjetivoCents < 0) {
      throw new MoneyError('El colchón objetivo no puede ser negativo');
    }
  }
  const colchon =
    colchonObjetivoCents ??
    (linea.egresosTotalesCents === 0
      ? 0
      : dividirHalfUp(BigInt(linea.egresosTotalesCents), 4n));

  let componenteValleBps = 0;
  if (linea.saldoMinimoCents >= 0) {
    componenteValleBps =
      colchon === 0
        ? 10_000
        : Math.min(
            10_000,
            2_500 +
              dividirHalfUp(
                BigInt(linea.saldoMinimoCents) * 7_500n,
                BigInt(colchon),
              ),
          );
  }

  const excedente = linea.saldoFinalCents - linea.saldoInicialCents;
  const componenteExcedenteBps =
    linea.ingresosTotalesCents === 0 || excedente <= 0
      ? 0
      : Math.min(
          10_000,
          dividirHalfUp(
            BigInt(excedente) * 50_000n,
            BigInt(linea.ingresosTotalesCents),
          ),
        );

  const diasHolgados = linea.saldosDiarios.filter(
    (s) => s.saldoCierreCents >= colchon,
  ).length;
  const componenteDiasHolgadosBps = dividirHalfUp(
    BigInt(diasHolgados) * BPS_CIEN_PORCIENTO,
    BigInt(linea.diasMes),
  );

  const puntajeBps = dividirHalfUp(
    BigInt(componenteValleBps) * 5_000n +
      BigInt(componenteExcedenteBps) * 3_000n +
      BigInt(componenteDiasHolgadosBps) * 2_000n,
    BPS_CIEN_PORCIENTO,
  );

  return {
    colchonObjetivoCents: colchon,
    componenteValleBps,
    componenteExcedenteBps,
    componenteDiasHolgadosBps,
    diasHolgados,
    puntajeBps,
    nivel: clasificarNivelLiquidez(puntajeBps),
  };
}

function normalizarFacturas(
  facturas: readonly FacturaNominaInput[],
  diasMes: number,
): FacturaNormalizada[] {
  const idsVistos = new Set<string>();
  return facturas.map((f, indiceEntrada) => {
    const idLimpio = f.id.trim();
    if (idLimpio === '') {
      throw new Error('Cada factura requiere un id no vacío');
    }
    if (idsVistos.has(idLimpio)) {
      throw new MoneyError(`Factura duplicada: "${idLimpio}"`);
    }
    idsVistos.add(idLimpio);
    if (f.nombre.trim() === '') {
      throw new Error('Cada factura requiere un nombre no vacío');
    }

    assertCents(f.montoCents);
    if (f.montoCents <= 0) {
      throw new MoneyError(`El monto de "${f.nombre}" debe ser mayor a cero`);
    }
    validarEnteroEnRango(f.diaVencimiento, 1, 31, `El día de vencimiento de "${f.nombre}"`);

    const flexAntes = f.diasFlexAntes ?? 0;
    const flexDespues = f.diasFlexDespues ?? 0;
    validarEnteroEnRango(flexAntes, 0, MAX_DIAS_FLEXIBILIDAD, 'Los días de flexibilidad previos');
    validarEnteroEnRango(
      flexDespues,
      0,
      MAX_DIAS_FLEXIBILIDAD,
      'Los días de flexibilidad posteriores',
    );

    const maxParcialidades = f.maxParcialidades ?? 1;
    validarEnteroEnRango(
      maxParcialidades,
      1,
      MAX_PARCIALIDADES,
      `Las parcialidades máximas de "${f.nombre}"`,
    );

    const prioridad = f.prioridad ?? 'normal';
    if (ORDEN_PRIORIDAD[prioridad] === undefined) {
      throw new MoneyError(`Prioridad de factura no soportada: "${String(prioridad)}"`);
    }

    const vencimiento = Math.min(f.diaVencimiento, diasMes);
    return {
      id: idLimpio,
      nombre: f.nombre.trim(),
      montoCents: f.montoCents,
      vencimiento,
      diaMinimo: Math.max(1, vencimiento - flexAntes),
      diaMaximo: Math.min(diasMes, vencimiento + flexDespues),
      prioridad,
      maxParcialidades,
      indiceEntrada,
    };
  });
}

/**
 * Sincroniza las facturas del mes con el calendario de nómina para eliminar
 * (o minimizar) el valle negativo intra-mes:
 *
 * 1. Procesa las facturas por prioridad (`critica → normal → flexible`), monto
 *    descendente e id, eligiendo dentro de su ventana de flexibilidad el día que
 *    minimiza `deficitIntraMesCents`; desempata prefiriendo días de pago, luego
 *    la menor distancia al vencimiento original y luego el día más temprano.
 * 2. Si el valle persiste, fracciona las facturas fraccionables (monto desc) en
 *    parcialidades sobre los siguientes días de pago, eligiendo el menor número
 *    de parcialidades que más reduce el déficit.
 */
export function alinearFacturasConNomina(
  params: ParametrosAlineacionNomina,
): ResultadoAlineacionNomina {
  const {
    mes,
    saldoInicialCents,
    ingresos,
    facturas,
    permitirFraccionamiento = true,
    colchonObjetivoCents,
  } = params;

  assertCents(saldoInicialCents);
  const diasMes = resolverDiasDelMes(mes);
  const calendarioPagos = generarCalendarioPagos(mes, ingresos);
  const normalizadas = normalizarFacturas(facturas, diasMes);

  const movimientosIngreso: MovimientoDiarioInput[] = calendarioPagos.map((o) => ({
    dia: o.dia,
    montoCents: o.montoCents,
  }));
  const diasDePago = new Set(calendarioPagos.map((o) => o.dia));
  const diasDePagoOrdenados = [...diasDePago].sort((a, b) => a - b);

  const colocacion = new Map<string, readonly ParcialidadFacturaNomina[]>();
  for (const f of normalizadas) {
    colocacion.set(f.id, [{ numero: 1, dia: f.vencimiento, montoCents: f.montoCents }]);
  }

  const construirLinea = (): LineaTiempoLiquidez =>
    construirLineaTiempoLiquidez({
      diasMes,
      saldoInicialCents,
      ingresos: movimientosIngreso,
      egresos: [...colocacion.values()].flat(),
    });

  const lineaTiempoOriginal = construirLinea();
  const totalEgresosMes = lineaTiempoOriginal.egresosTotalesCents;
  const colchonMeta =
    colchonObjetivoCents ??
    (totalEgresosMes === 0 ? 0 : dividirHalfUp(BigInt(totalEgresosMes), 4n));

  // Fase 1: reprogramación dentro de la ventana de flexibilidad
  const ordenProceso = [...normalizadas].sort((a, b) => {
    const diffPrio = ORDEN_PRIORIDAD[a.prioridad] - ORDEN_PRIORIDAD[b.prioridad];
    if (diffPrio !== 0) return diffPrio;
    if (a.montoCents !== b.montoCents) return b.montoCents - a.montoCents;
    return a.id.localeCompare(b.id);
  });

  for (const f of ordenProceso) {
    let mejor: {
      readonly dia: number;
      readonly deficit: number;
      readonly faltanteColchon: number;
      readonly alineada: boolean;
      readonly distancia: number;
    } | null = null;

    for (let dia = f.diaMinimo; dia <= f.diaMaximo; dia += 1) {
      colocacion.set(f.id, [{ numero: 1, dia, montoCents: f.montoCents }]);
      const lineaCand = construirLinea();
      const candidato = {
        dia,
        deficit: lineaCand.deficitIntraMesCents,
        faltanteColchon: Math.max(0, colchonMeta - lineaCand.saldoMinimoCents),
        alineada: diasDePago.has(dia),
        distancia: Math.abs(dia - f.vencimiento),
      };
      const esMejor =
        mejor === null ||
        candidato.deficit < mejor.deficit ||
        (candidato.deficit === mejor.deficit &&
          (candidato.faltanteColchon !== mejor.faltanteColchon
            ? candidato.faltanteColchon < mejor.faltanteColchon
            : candidato.alineada !== mejor.alineada
              ? candidato.alineada
              : candidato.distancia < mejor.distancia));
      if (esMejor) {
        mejor = candidato;
      }
    }

    const diaElegido = mejor?.dia ?? f.vencimiento;
    colocacion.set(f.id, [{ numero: 1, dia: diaElegido, montoCents: f.montoCents }]);
  }

  // Fase 2: fraccionamiento en parcialidades sobre los siguientes días de pago
  const lineaActual = construirLinea();
  let deficitActual = lineaActual.deficitIntraMesCents;
  let faltanteColchonActual = Math.max(0, colchonMeta - lineaActual.saldoMinimoCents);

  if (permitirFraccionamiento && (deficitActual > 0 || faltanteColchonActual > 0)) {
    const fraccionables = normalizadas
      .filter((f) => f.maxParcialidades > 1)
      .sort((a, b) => {
        if (a.montoCents !== b.montoCents) return b.montoCents - a.montoCents;
        return a.id.localeCompare(b.id);
      });

    for (const f of fraccionables) {
      if (deficitActual === 0 && faltanteColchonActual === 0) break;
      const original = colocacion.get(f.id)!;
      const diaInicial = original[0]!.dia;
      const siguientes = diasDePagoOrdenados.filter((d) => d > diaInicial);
      const maxK = Math.min(f.maxParcialidades, 1 + siguientes.length, f.montoCents);
      if (maxK < 2) continue;

      // Curva sin la factura f para dimensionar parcialidades según capacidad por segmento
      colocacion.set(f.id, []);
      const lineaSinFactura = construirLinea();

      let mejorPlan: {
        readonly plan: readonly ParcialidadFacturaNomina[];
        readonly deficit: number;
        readonly faltanteColchon: number;
        readonly k: number;
        readonly equitativo: boolean;
      } | null = null;

      const evaluarCandidatoPlan = (
        plan: readonly ParcialidadFacturaNomina[],
        equitativo: boolean,
      ): void => {
        colocacion.set(f.id, plan);
        const lineaCand = construirLinea();
        const deficit = lineaCand.deficitIntraMesCents;
        const faltanteColchon = Math.max(0, colchonMeta - lineaCand.saldoMinimoCents);
        const mejoraContraActual =
          deficit < deficitActual ||
          (deficit === deficitActual && faltanteColchon < faltanteColchonActual);
        if (!mejoraContraActual) return;

        const mejorQuePrevio =
          mejorPlan === null ||
          deficit < mejorPlan.deficit ||
          (deficit === mejorPlan.deficit &&
            (faltanteColchon !== mejorPlan.faltanteColchon
              ? faltanteColchon < mejorPlan.faltanteColchon
              : plan.length !== mejorPlan.k
                ? plan.length < mejorPlan.k
                : equitativo && !mejorPlan.equitativo));
        if (mejorQuePrevio) {
          mejorPlan = {
            plan,
            deficit,
            faltanteColchon,
            k: plan.length,
            equitativo,
          };
        }
      };

      for (let k = 2; k <= maxK; k += 1) {
        const diasCand = [diaInicial, ...siguientes.slice(0, k - 1)];
        const planEq = planificarParcialidades(f.montoCents, diasCand);
        evaluarCandidatoPlan(planEq, true);

        // Plan ponderado por holgura de cada ventana [d_j .. d_{j+1}-1]
        const montosCapacidad: number[] = [];
        let restante = f.montoCents;
        let acumuladoPrevio = 0;
        for (let j = 0; j < diasCand.length; j += 1) {
          const dIni = diasCand[j]!;
          if (j === diasCand.length - 1) {
            montosCapacidad.push(restante);
            break;
          }
          const dFin = diasCand[j + 1]! - 1;
          let minVentana = Number.MAX_SAFE_INTEGER;
          for (let d = dIni; d <= dFin; d += 1) {
            const cierre = lineaSinFactura.saldosDiarios[d - 1]?.saldoCierreCents ?? 0;
            if (cierre < minVentana) minVentana = cierre;
          }
          const holgura = Math.max(0, minVentana - colchonMeta - acumuladoPrevio);
          const holguraSinCero = Math.max(0, minVentana - acumuladoPrevio);
          const capObjetivo = holgura > 0 ? holgura : holguraSinCero;
          const maxPermitido = restante - (diasCand.length - 1 - j);
          const cuota = Math.max(1, Math.min(maxPermitido, capObjetivo));
          montosCapacidad.push(cuota);
          restante -= cuota;
          acumuladoPrevio += cuota;
        }
        const planCap: ParcialidadFacturaNomina[] = diasCand.map((dia, idx) => ({
          numero: idx + 1,
          dia,
          montoCents: montosCapacidad[idx] ?? 0,
        }));
        evaluarCandidatoPlan(planCap, false);
      }

      if (mejorPlan !== null) {
        const planElegido: {
          readonly plan: readonly ParcialidadFacturaNomina[];
          readonly deficit: number;
          readonly faltanteColchon: number;
        } = mejorPlan;
        colocacion.set(f.id, planElegido.plan);
        deficitActual = planElegido.deficit;
        faltanteColchonActual = planElegido.faltanteColchon;
      } else {
        colocacion.set(f.id, original);
      }
    }
  }

  const lineaTiempoOptimizada = construirLinea();

  const asignaciones: AsignacionFacturaNomina[] = normalizadas.map((f) => {
    const parcialidades = colocacion.get(f.id)!;
    const diaPagoAsignado = parcialidades[0]!.dia;
    let pagoAsociadoId: string | null = null;
    for (const o of calendarioPagos) {
      if (o.dia <= diaPagoAsignado) pagoAsociadoId = o.id;
    }
    return {
      facturaId: f.id,
      nombre: f.nombre,
      prioridad: f.prioridad,
      montoCents: f.montoCents,
      diaVencimientoOriginal: f.vencimiento,
      diaPagoAsignado,
      desplazamientoDias: diaPagoAsignado - f.vencimiento,
      alineadaANomina: diasDePago.has(diaPagoAsignado),
      pagoAsociadoId,
      fraccionada: parcialidades.length > 1,
      parcialidades,
    };
  });

  const deficitIntraMesOriginalCents = lineaTiempoOriginal.deficitIntraMesCents;
  const deficitIntraMesOptimizadoCents = lineaTiempoOptimizada.deficitIntraMesCents;
  const ingresoTotalMesCents = lineaTiempoOptimizada.ingresosTotalesCents;
  const egresoTotalMesCents = lineaTiempoOptimizada.egresosTotalesCents;

  return {
    mes,
    diasMes,
    calendarioPagos,
    lineaTiempoOriginal,
    lineaTiempoOptimizada,
    asignaciones,
    deficitIntraMesOriginalCents,
    deficitIntraMesOptimizadoCents,
    reduccionDeficitCents: deficitIntraMesOriginalCents - deficitIntraMesOptimizadoCents,
    valleEliminado: deficitIntraMesOriginalCents > 0 && deficitIntraMesOptimizadoCents === 0,
    facturasMovidasCount: asignaciones.filter((a) => a.desplazamientoDias !== 0).length,
    facturasFraccionadasCount: asignaciones.filter((a) => a.fraccionada).length,
    ingresoTotalMesCents,
    egresoTotalMesCents,
    excedenteMesCents: ingresoTotalMesCents - egresoTotalMesCents,
    puntajeLiquidez: calcularPuntajeLiquidez(lineaTiempoOptimizada, colchonObjetivoCents),
  };
}

/**
 * Fachada cohesiva del sincronizador de facturas con el ciclo de nómina.
 */
export const PaycheckAlignerEngine = {
  generarCalendario: generarCalendarioPagos,
  construirLineaTiempo: construirLineaTiempoLiquidez,
  planificarParcialidades,
  calcularPuntaje: calcularPuntajeLiquidez,
  alinear: alinearFacturasConNomina,
} as const;
