/**
 * Motor de detección de anomalías de gasto por categoría y por transacción.
 *
 * Compara el gasto del mes objetivo contra una ventana móvil de meses previos
 * usando estadística robusta (mediana y MAD, desviación absoluta mediana) en
 * lugar de media y desviación estándar: un solo mes extraordinario (el
 * aguinaldo gastado en diciembre, una reparación del coche) infla la media y
 * la desviación estándar, y termina escondiendo la siguiente anomalía real.
 * La mediana y la MAD tienen punto de quiebre del 50%: hace falta que la mitad
 * del historial sea atípica para que la línea base se mueva.
 *
 * Reglas del proyecto que se respetan aquí:
 * - Dinero en centavos enteros (`assertCents`, `sumCents`). Ningún monto pasa
 *   por punto flotante.
 * - El puntaje z modificado (Iglewicz & Hoaglin) se calcula en milésimas
 *   enteras con `BigInt` y redondeo half-up, así que el resultado es idéntico
 *   en cualquier motor de JavaScript (BUG-001).
 * - El mes se deriva de la hora local embebida en el ISO (`monthKeyOf`,
 *   BUG-002): un gasto de las 23:50 del 31 de enero en UTC-7 es de enero.
 */

import { monthKeyOf, type MonthKey } from '@/shared/lib/date';
import { assertCents, sumCents } from '@/shared/lib/money';

const MONTH_KEY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const BPS_CIEN = 10_000n;

/** Constante 0.6745 de Iglewicz & Hoaglin expresada en diezmilésimas. */
const K_MAD_DIEZMILESIMAS = 6_745n;
/** Constante 0.7979 (√(2/π)) para el respaldo con desviación absoluta media. */
const K_MEAN_AD_DIEZMILESIMAS = 7_979n;

export const MESES_BASE_DEFAULT = 6;
export const UMBRAL_ELEVADO_MILESIMAS_DEFAULT = 2_000;
export const UMBRAL_ATIPICO_MILESIMAS_DEFAULT = 3_500;
export const MINIMO_MESES_HISTORIAL_DEFAULT = 3;
export const MINIMO_TRANSACCIONES_HISTORIAL_DEFAULT = 5;
/** Con dispersión cero, una desviación de al menos 10% ya se considera atípica. */
export const DESVIACION_MINIMA_SIN_DISPERSION_BPS = 1_000;

export class SpendingAnomalyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendingAnomalyError';
  }
}

export interface GastoAnomaliaInput {
  readonly id?: string | undefined;
  readonly amountCents: number;
  readonly categoryId: string;
  /** ISO 8601 con offset explícito. */
  readonly occurredAt: string;
  readonly deletedAt?: string | undefined;
}

export interface ParametrosDeteccionAnomalias {
  readonly gastos: readonly GastoAnomaliaInput[];
  /** Mes a evaluar en formato `YYYY-MM`. */
  readonly mesObjetivo: MonthKey;
  /** Meses previos que forman la línea base (`2..24`, por defecto `6`). */
  readonly mesesBase?: number | undefined;
  /** Puntaje z modificado (en milésimas) a partir del cual el gasto es `elevado`. */
  readonly umbralElevadoMilesimas?: number | undefined;
  /** Puntaje z modificado (en milésimas) a partir del cual el gasto es atípico. */
  readonly umbralAtipicoMilesimas?: number | undefined;
  /** Meses de historial requeridos para emitir un veredicto estadístico. */
  readonly minimoMesesHistorial?: number | undefined;
  /** Transacciones históricas mínimas por categoría para auditar transacciones. */
  readonly minimoTransaccionesHistorial?: number | undefined;
  /**
   * Exceso mínimo sobre la mediana (en centavos) para que una alerta cuente.
   * Evita alertar porque el café pasó de $40 a $90. Por defecto `0`.
   */
  readonly montoMinimoAlertaCents?: number | undefined;
  /** Nombres legibles por `categoryId`, solo para presentación. */
  readonly nombresCategorias?: Readonly<Record<string, string>> | undefined;
}

export type ClasificacionAnomalia =
  'atipico_alza' | 'elevado' | 'nuevo' | 'normal' | 'caida' | 'historial_insuficiente';

export type NivelAlertaAnomalias = 'sin_alertas' | 'vigilancia' | 'critica';

export interface EstadisticaRobusta {
  readonly medianaCents: number;
  readonly madCents: number;
  readonly desviacionMediaCents: number;
  readonly muestras: number;
}

export interface AnomaliaCategoria {
  readonly categoryId: string;
  readonly nombre: string;
  readonly clasificacion: ClasificacionAnomalia;
  readonly actualCents: number;
  readonly medianaBaseCents: number;
  readonly madBaseCents: number;
  /** Meses de la ventana desde la primera aparición de la categoría. */
  readonly mesesHistorial: number;
  /** Puntaje z modificado en milésimas. `null` sin historial o con dispersión cero. */
  readonly puntajeZMilesimas: number | null;
  /** Desviación relativa contra la mediana en `bps`. `null` si la mediana es cero. */
  readonly desviacionBps: number | null;
  /** `max(0, actual - mediana)`. */
  readonly excesoCents: number;
  readonly dispersionCero: boolean;
  /** Serie mensual de la ventana base, del mes más antiguo al más reciente. */
  readonly serieBaseCents: readonly number[];
}

export interface TransaccionAtipica {
  readonly id: string | undefined;
  readonly categoryId: string;
  readonly occurredAt: string;
  readonly amountCents: number;
  readonly medianaTransaccionCents: number;
  readonly puntajeZMilesimas: number | null;
  /** Cuántas veces la mediana histórica representa el monto, en `bps`. */
  readonly multiploMedianaBps: number | null;
}

export interface ReporteAnomaliasGasto {
  readonly mesObjetivo: MonthKey;
  readonly mesesVentana: readonly MonthKey[];
  readonly categorias: readonly AnomaliaCategoria[];
  readonly transaccionesAtipicas: readonly TransaccionAtipica[];
  readonly totalActualCents: number;
  readonly totalBaseCents: number;
  /** Suma de excesos de categorías `atipico_alza`, `elevado` y `nuevo`. */
  readonly excesoAlertadoCents: number;
  readonly nivelAlerta: NivelAlertaAnomalias;
  readonly conteoPorClasificacion: Readonly<Record<ClasificacionAnomalia, number>>;
}

interface ConfiguracionResuelta {
  readonly mesObjetivo: MonthKey;
  readonly mesesBase: number;
  readonly umbralElevado: number;
  readonly umbralAtipico: number;
  readonly minimoMesesHistorial: number;
  readonly minimoTransacciones: number;
  readonly montoMinimoAlerta: number;
  readonly nombres: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// Aritmética entera
// ---------------------------------------------------------------------------

/** División entera con redondeo half-up simétrico (lejos de cero). */
export function dividirRedondeoSimetrico(
  numerador: bigint,
  denominador: bigint,
): bigint {
  if (denominador === 0n) {
    throw new SpendingAnomalyError('División entre cero en el cálculo de anomalías');
  }
  const negativo = numerador < 0n !== denominador < 0n;
  const n = numerador < 0n ? -numerador : numerador;
  const d = denominador < 0n ? -denominador : denominador;
  const q = (n * 2n + d) / (d * 2n);
  return negativo ? -q : q;
}

/** Mediana entera de una lista de centavos; los pares se promedian half-up. */
export function medianaCents(valores: readonly number[]): number {
  if (valores.length === 0) {
    throw new SpendingAnomalyError(
      'No se puede calcular la mediana de una lista vacía',
    );
  }
  const ordenados = [...valores].sort((a, b) => a - b);
  const mitad = Math.floor(ordenados.length / 2);
  if (ordenados.length % 2 === 1) {
    return ordenados[mitad] as number;
  }
  const suma =
    BigInt(ordenados[mitad - 1] as number) + BigInt(ordenados[mitad] as number);
  return Number(dividirRedondeoSimetrico(suma, 2n));
}

/** Mediana, MAD y desviación absoluta media (respaldo cuando la MAD es cero). */
export function calcularEstadisticaRobusta(
  valores: readonly number[],
): EstadisticaRobusta {
  for (const v of valores) {
    assertCents(v);
  }
  const mediana = medianaCents(valores);
  const desviaciones = valores.map((v) => Math.abs(v - mediana));
  const mad = medianaCents(desviaciones);
  const desviacionMedia = Number(
    dividirRedondeoSimetrico(BigInt(sumCents(desviaciones)), BigInt(valores.length)),
  );
  return {
    medianaCents: mediana,
    madCents: mad,
    desviacionMediaCents: desviacionMedia,
    muestras: valores.length,
  };
}

/**
 * Puntaje z modificado en milésimas: `0.6745 · (x − mediana) / MAD`.
 * Si la MAD es cero se recurre a `0.7979 · (x − mediana) / desviaciónMedia`
 * (la variante recomendada por la literatura para distribuciones con muchos
 * empates). Si ambas son cero, no hay dispersión y se devuelve `null`.
 */
export function calcularPuntajeZModificado(
  valorCents: number,
  estadistica: EstadisticaRobusta,
): number | null {
  assertCents(valorCents);
  const delta = BigInt(valorCents - estadistica.medianaCents);
  if (estadistica.madCents > 0) {
    // z·1000 = 6745·delta / (10·MAD)
    return Number(
      dividirRedondeoSimetrico(
        K_MAD_DIEZMILESIMAS * delta,
        10n * BigInt(estadistica.madCents),
      ),
    );
  }
  if (estadistica.desviacionMediaCents > 0) {
    return Number(
      dividirRedondeoSimetrico(
        K_MEAN_AD_DIEZMILESIMAS * delta,
        10n * BigInt(estadistica.desviacionMediaCents),
      ),
    );
  }
  return null;
}

/** `(actual − base) / base` en `bps`; `null` cuando la base es cero. */
export function calcularDesviacionBps(
  actualCents: number,
  baseCents: number,
): number | null {
  if (baseCents === 0) return null;
  return Number(
    dividirRedondeoSimetrico(
      BigInt(actualCents - baseCents) * BPS_CIEN,
      BigInt(baseCents),
    ),
  );
}

// ---------------------------------------------------------------------------
// Calendario
// ---------------------------------------------------------------------------

function validarMes(mes: string, campo: string): void {
  if (!MONTH_KEY_RE.test(mes)) {
    throw new SpendingAnomalyError(
      `${campo} debe tener formato YYYY-MM, se recibió: "${mes}"`,
    );
  }
}

/** Desplaza una clave de mes `n` meses (negativo hacia atrás). */
export function desplazarMes(mes: MonthKey, n: number): MonthKey {
  validarMes(mes, 'mes');
  const [anioTxt, mesTxt] = mes.split('-') as [string, string];
  const indice = Number(anioTxt) * 12 + (Number(mesTxt) - 1) + n;
  const anio = Math.floor(indice / 12);
  const m = (indice % 12) + 1;
  return `${String(anio).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

/** Meses de la ventana base, del más antiguo al inmediatamente anterior al objetivo. */
export function construirVentanaBase(
  mesObjetivo: MonthKey,
  mesesBase: number,
): MonthKey[] {
  const ventana: MonthKey[] = [];
  for (let i = mesesBase; i >= 1; i -= 1) {
    ventana.push(desplazarMes(mesObjetivo, -i));
  }
  return ventana;
}

// ---------------------------------------------------------------------------
// Validación de parámetros
// ---------------------------------------------------------------------------

function enteroEnRango(
  valor: number | undefined,
  porDefecto: number,
  min: number,
  max: number,
  campo: string,
): number {
  const v = valor ?? porDefecto;
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new SpendingAnomalyError(
      `${campo} debe ser un entero entre ${min} y ${max}, se recibió: ${v}`,
    );
  }
  return v;
}

function resolverConfiguracion(p: ParametrosDeteccionAnomalias): ConfiguracionResuelta {
  validarMes(p.mesObjetivo, 'mesObjetivo');
  const mesesBase = enteroEnRango(p.mesesBase, MESES_BASE_DEFAULT, 2, 24, 'mesesBase');
  const umbralElevado = enteroEnRango(
    p.umbralElevadoMilesimas,
    UMBRAL_ELEVADO_MILESIMAS_DEFAULT,
    1,
    1_000_000,
    'umbralElevadoMilesimas',
  );
  const umbralAtipico = enteroEnRango(
    p.umbralAtipicoMilesimas,
    UMBRAL_ATIPICO_MILESIMAS_DEFAULT,
    1,
    1_000_000,
    'umbralAtipicoMilesimas',
  );
  if (umbralAtipico < umbralElevado) {
    throw new SpendingAnomalyError(
      'umbralAtipicoMilesimas no puede ser menor que umbralElevadoMilesimas',
    );
  }
  const minimoMesesHistorial = enteroEnRango(
    p.minimoMesesHistorial,
    Math.min(MINIMO_MESES_HISTORIAL_DEFAULT, mesesBase),
    1,
    mesesBase,
    'minimoMesesHistorial',
  );
  const minimoTransacciones = enteroEnRango(
    p.minimoTransaccionesHistorial,
    MINIMO_TRANSACCIONES_HISTORIAL_DEFAULT,
    2,
    10_000,
    'minimoTransaccionesHistorial',
  );
  const montoMinimoAlerta = p.montoMinimoAlertaCents ?? 0;
  assertCents(montoMinimoAlerta);
  if (montoMinimoAlerta < 0) {
    throw new SpendingAnomalyError('montoMinimoAlertaCents no puede ser negativo');
  }
  return {
    mesObjetivo: p.mesObjetivo,
    mesesBase,
    umbralElevado,
    umbralAtipico,
    minimoMesesHistorial,
    minimoTransacciones,
    montoMinimoAlerta,
    nombres: p.nombresCategorias ?? {},
  };
}

// ---------------------------------------------------------------------------
// Clasificación
// ---------------------------------------------------------------------------

const SEVERIDAD: Readonly<Record<ClasificacionAnomalia, number>> = {
  atipico_alza: 0,
  elevado: 1,
  nuevo: 2,
  caida: 3,
  historial_insuficiente: 4,
  normal: 5,
};

interface GastoNormalizado {
  readonly gasto: GastoAnomaliaInput;
  readonly mes: MonthKey;
}

function normalizarGastos(gastos: readonly GastoAnomaliaInput[]): GastoNormalizado[] {
  const resultado: GastoNormalizado[] = [];
  for (const gasto of gastos) {
    if (gasto.deletedAt) continue;
    assertCents(gasto.amountCents);
    if (gasto.amountCents < 0) {
      throw new SpendingAnomalyError(
        `amountCents no puede ser negativo (gasto ${gasto.id ?? 'sin id'})`,
      );
    }
    if (!gasto.categoryId) {
      throw new SpendingAnomalyError(
        `categoryId es obligatorio (gasto ${gasto.id ?? 'sin id'})`,
      );
    }
    resultado.push({ gasto, mes: monthKeyOf(gasto.occurredAt) });
  }
  return resultado;
}

function clasificarCategoria(
  actual: number,
  serie: readonly number[],
  mesesHistorial: number,
  cfg: ConfiguracionResuelta,
): {
  clasificacion: ClasificacionAnomalia;
  estadistica: EstadisticaRobusta | null;
  z: number | null;
  dispersionCero: boolean;
} {
  if (mesesHistorial === 0) {
    return {
      clasificacion: actual > 0 ? 'nuevo' : 'normal',
      estadistica: null,
      z: null,
      dispersionCero: false,
    };
  }
  const historial = serie.slice(serie.length - mesesHistorial);
  const estadistica = calcularEstadisticaRobusta(historial);
  if (mesesHistorial < cfg.minimoMesesHistorial) {
    return {
      clasificacion: 'historial_insuficiente',
      estadistica,
      z: null,
      dispersionCero: false,
    };
  }
  const z = calcularPuntajeZModificado(actual, estadistica);
  const exceso = actual - estadistica.medianaCents;
  const superaMonto = exceso >= cfg.montoMinimoAlerta;

  if (z === null) {
    // Sin dispersión todo el historial es igual a la mediana, y como el
    // historial arranca en el primer mes con gasto positivo, la mediana es > 0.
    const desviacion = calcularDesviacionBps(
      actual,
      estadistica.medianaCents,
    ) as number;
    let clasificacion: ClasificacionAnomalia = 'normal';
    if (desviacion >= DESVIACION_MINIMA_SIN_DISPERSION_BPS && superaMonto) {
      clasificacion = 'atipico_alza';
    } else if (desviacion <= -DESVIACION_MINIMA_SIN_DISPERSION_BPS) {
      clasificacion = 'caida';
    }
    return { clasificacion, estadistica, z: null, dispersionCero: true };
  }

  let clasificacion: ClasificacionAnomalia = 'normal';
  if (z >= cfg.umbralAtipico && superaMonto) clasificacion = 'atipico_alza';
  else if (z >= cfg.umbralElevado && superaMonto) clasificacion = 'elevado';
  else if (z <= -cfg.umbralAtipico) clasificacion = 'caida';
  return { clasificacion, estadistica, z, dispersionCero: false };
}

function detectarTransaccionesAtipicas(
  normalizados: readonly GastoNormalizado[],
  ventana: ReadonlySet<MonthKey>,
  cfg: ConfiguracionResuelta,
): TransaccionAtipica[] {
  const historicoPorCategoria = new Map<string, number[]>();
  const actualesPorCategoria = new Map<string, GastoAnomaliaInput[]>();
  for (const { gasto, mes } of normalizados) {
    if (ventana.has(mes)) {
      const lista = historicoPorCategoria.get(gasto.categoryId) ?? [];
      lista.push(gasto.amountCents);
      historicoPorCategoria.set(gasto.categoryId, lista);
    } else if (mes === cfg.mesObjetivo) {
      const lista = actualesPorCategoria.get(gasto.categoryId) ?? [];
      lista.push(gasto);
      actualesPorCategoria.set(gasto.categoryId, lista);
    }
  }

  const atipicas: TransaccionAtipica[] = [];
  for (const [categoryId, actuales] of actualesPorCategoria) {
    const historico = historicoPorCategoria.get(categoryId);
    if (!historico || historico.length < cfg.minimoTransacciones) continue;
    const estadistica = calcularEstadisticaRobusta(historico);
    for (const gasto of actuales) {
      const z = calcularPuntajeZModificado(gasto.amountCents, estadistica);
      const exceso = gasto.amountCents - estadistica.medianaCents;
      const multiplo =
        estadistica.medianaCents === 0
          ? null
          : Number(
              dividirRedondeoSimetrico(
                BigInt(gasto.amountCents) * BPS_CIEN,
                BigInt(estadistica.medianaCents),
              ),
            );
      const esAtipica =
        exceso > 0 &&
        exceso >= cfg.montoMinimoAlerta &&
        (z === null
          ? (multiplo ?? Number.POSITIVE_INFINITY) >=
            Number(BPS_CIEN) + DESVIACION_MINIMA_SIN_DISPERSION_BPS
          : z >= cfg.umbralAtipico);
      if (esAtipica) {
        atipicas.push({
          id: gasto.id,
          categoryId,
          occurredAt: gasto.occurredAt,
          amountCents: gasto.amountCents,
          medianaTransaccionCents: estadistica.medianaCents,
          puntajeZMilesimas: z,
          multiploMedianaBps: multiplo,
        });
      }
    }
  }
  return atipicas.sort(
    (a, b) =>
      b.amountCents -
        b.medianaTransaccionCents -
        (a.amountCents - a.medianaTransaccionCents) ||
      a.categoryId.localeCompare(b.categoryId) ||
      a.occurredAt.localeCompare(b.occurredAt),
  );
}

function determinarNivelAlerta(
  categorias: readonly AnomaliaCategoria[],
  transacciones: readonly TransaccionAtipica[],
): NivelAlertaAnomalias {
  if (categorias.some((c) => c.clasificacion === 'atipico_alza')) return 'critica';
  if (
    transacciones.length > 0 ||
    categorias.some((c) => c.clasificacion === 'elevado' || c.clasificacion === 'nuevo')
  ) {
    return 'vigilancia';
  }
  return 'sin_alertas';
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

/**
 * Detecta anomalías de gasto del `mesObjetivo` contra la ventana base.
 *
 * Una categoría entra al reporte si tuvo gasto en la ventana o en el mes
 * objetivo. Los meses sin gasto posteriores a su primera aparición cuentan
 * como cero (dejar de gastar también es información); los anteriores no,
 * para que una categoría creada hace dos meses no arrastre ceros ficticios.
 */
export function detectarAnomaliasGasto(
  p: ParametrosDeteccionAnomalias,
): ReporteAnomaliasGasto {
  const cfg = resolverConfiguracion(p);
  const mesesVentana = construirVentanaBase(cfg.mesObjetivo, cfg.mesesBase);
  const indiceMes = new Map(mesesVentana.map((m, i) => [m, i]));
  const normalizados = normalizarGastos(p.gastos);

  const series = new Map<string, number[]>();
  const actuales = new Map<string, number[]>();
  for (const { gasto, mes } of normalizados) {
    const i = indiceMes.get(mes);
    if (i !== undefined) {
      const serie =
        series.get(gasto.categoryId) ?? new Array<number>(cfg.mesesBase).fill(0);
      serie[i] = sumCents([serie[i] as number, gasto.amountCents]);
      series.set(gasto.categoryId, serie);
      if (!actuales.has(gasto.categoryId)) actuales.set(gasto.categoryId, []);
    } else if (mes === cfg.mesObjetivo) {
      const lista = actuales.get(gasto.categoryId) ?? [];
      lista.push(gasto.amountCents);
      actuales.set(gasto.categoryId, lista);
    }
  }

  const categorias: AnomaliaCategoria[] = [];
  for (const [categoryId, montos] of actuales) {
    const actual = sumCents(montos);
    const serie = series.get(categoryId) ?? new Array<number>(cfg.mesesBase).fill(0);
    const primera = series.has(categoryId) ? serie.findIndex((v) => v > 0) : -1;
    const mesesHistorial = primera === -1 ? 0 : cfg.mesesBase - primera;
    const { clasificacion, estadistica, z, dispersionCero } = clasificarCategoria(
      actual,
      serie,
      mesesHistorial,
      cfg,
    );
    const mediana = estadistica?.medianaCents ?? 0;
    categorias.push({
      categoryId,
      nombre: cfg.nombres[categoryId] ?? categoryId,
      clasificacion,
      actualCents: actual,
      medianaBaseCents: mediana,
      madBaseCents: estadistica?.madCents ?? 0,
      mesesHistorial,
      puntajeZMilesimas: z,
      desviacionBps: estadistica ? calcularDesviacionBps(actual, mediana) : null,
      excesoCents: Math.max(0, actual - mediana),
      dispersionCero,
      serieBaseCents: serie,
    });
  }

  categorias.sort(
    (a, b) =>
      SEVERIDAD[a.clasificacion] - SEVERIDAD[b.clasificacion] ||
      b.excesoCents - a.excesoCents ||
      a.categoryId.localeCompare(b.categoryId),
  );

  const transaccionesAtipicas = detectarTransaccionesAtipicas(
    normalizados,
    new Set(mesesVentana),
    cfg,
  );

  const conteo: Record<ClasificacionAnomalia, number> = {
    atipico_alza: 0,
    elevado: 0,
    nuevo: 0,
    normal: 0,
    caida: 0,
    historial_insuficiente: 0,
  };
  for (const c of categorias) conteo[c.clasificacion] += 1;

  return {
    mesObjetivo: cfg.mesObjetivo,
    mesesVentana,
    categorias,
    transaccionesAtipicas,
    totalActualCents: sumCents(categorias.map((c) => c.actualCents)),
    totalBaseCents: sumCents(categorias.map((c) => c.medianaBaseCents)),
    excesoAlertadoCents: sumCents(
      categorias
        .filter(
          (c) =>
            c.clasificacion === 'atipico_alza' ||
            c.clasificacion === 'elevado' ||
            c.clasificacion === 'nuevo',
        )
        .map((c) => c.excesoCents),
    ),
    nivelAlerta: determinarNivelAlerta(categorias, transaccionesAtipicas),
    conteoPorClasificacion: conteo,
  };
}

/**
 * Fachada con configuración fija, para que la pantalla de reportes y las
 * notificaciones compartan los mismos umbrales sin repetirlos.
 */
export class SpendingAnomalyEngine {
  constructor(
    private readonly opciones: Omit<
      ParametrosDeteccionAnomalias,
      'gastos' | 'mesObjetivo'
    > = {},
  ) {
    // Valida la configuración en construcción, no en el primer uso.
    resolverConfiguracion({ ...opciones, gastos: [], mesObjetivo: '2000-01' });
  }

  detectar(
    gastos: readonly GastoAnomaliaInput[],
    mesObjetivo: MonthKey,
  ): ReporteAnomaliasGasto {
    return detectarAnomaliasGasto({ ...this.opciones, gastos, mesObjetivo });
  }

  /** Solo las categorías que requieren atención, en orden de severidad. */
  alertas(
    gastos: readonly GastoAnomaliaInput[],
    mesObjetivo: MonthKey,
  ): AnomaliaCategoria[] {
    return this.detectar(gastos, mesObjetivo).categorias.filter(
      (c) =>
        c.clasificacion === 'atipico_alza' ||
        c.clasificacion === 'elevado' ||
        c.clasificacion === 'nuevo',
    );
  }
}
