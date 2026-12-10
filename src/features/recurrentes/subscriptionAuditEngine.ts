/**
 * Motor determinista de auditoría de suscripciones y fugas silenciosas
 * (`SubscriptionAuditEngine`).
 *
 * Detecta y cuantifica en centavos enteros y puntos básicos (`bps`, donde
 * `10_000 bps = 100.00%`) mediante aritmética entera `BigInt`:
 * - Suscripciones zombis (inactividad prolongada, cero usos o prueba convertida).
 * - Suscripciones duplicadas (cobros repetidos del mismo servicio y solapamiento funcional).
 * - Price creep (incrementos graduales de precio en el historial o frente al monto declarado).
 * - Micro-fugas / gastos hormiga frecuentes de bajo ticket y alto impacto anualizado.
 * - ROI anual en centavos (ahorro directo + rendimiento compuesto de oportunidad en `BigInt`).
 *
 * Opera sin punto flotante en montos ni `Math.round` (BUG-001), y evalúa periodos
 * e instantes con el módulo local de fechas (BUG-002).
 */

import {
  comparaInstantes,
  monthKeyOf,
  type MonthKey,
} from '@/shared/lib/date';
import { assertCents, MoneyError, sumCents } from '@/shared/lib/money';

import type { Frecuencia, Recurrente } from './types';

const BPS_CIEN_PORCIENTO = 10_000n;
const ESCALA_FACTOR = 1_000_000_000_000n;
const SEMANAS_POR_ANIO = 52n;
const MESES_POR_ANIO = 12n;
const MS_POR_DIA = 86_400_000;
const MAX_TASA_ANUAL_BPS = 50_000;

export type TipoHallazgoSuscripcion =
  | 'zombi'
  | 'duplicada'
  | 'price_creep'
  | 'micro_fuga';

export type SeveridadHallazgo = 'baja' | 'media' | 'alta' | 'critica';

export type AccionAuditoriaSuscripcion =
  | 'cancelar'
  | 'consolidar'
  | 'renegociar_o_bajar_plan'
  | 'establecer_tope';

export type RazonSuscripcionZombi =
  | 'sin_uso_reciente'
  | 'cero_usos_en_periodo'
  | 'prueba_gratuita_convertida'
  | 'marcada_para_baja';

export type TipoDuplicadoSuscripcion =
  | 'mismo_servicio'
  | 'solapamiento_familia';

export interface UmbralesAuditoriaSuscripciones {
  /** Días sin uso a partir de los cuales una suscripción se clasifica como zombi. */
  readonly umbralDiasInactividadZombi: number;
  /** Incremento relativo mínimo en `bps` para alertar price creep (`300 = 3.00%`). */
  readonly umbralPriceCreepBps: number;
  /** Incremento absoluto mínimo por periodo en centavos para alertar price creep. */
  readonly umbralPriceCreepMinimoCents: number;
  /** Monto máximo por transacción en centavos para evaluarse como micro-fuga. */
  readonly umbralMaximoMicroGastoCents: number;
  /** Número mínimo de transacciones en la ventana para constituir micro-fuga. */
  readonly umbralMinimoOcurrenciasMicroFuga: number;
  /** Impacto mensual mínimo en centavos para reportar una micro-fuga. */
  readonly umbralImpactoMensualMicroFugaCents: number;
  /** Fracción objetivo de recorte en micro-fugas (`0..10_000 bps`, ej. `5_000 = 50%`). */
  readonly factorReduccionMicroFugasBps: number;
  /** Tasa anual esperada para el cálculo de rendimiento compuesto de oportunidad (`bps`). */
  readonly tasaRendimientoAnualBps: number;
  /** Máximo de suscripciones toleradas dentro de una misma familia funcional. */
  readonly maxSuscripcionesPorFamilia: number;
}

export const UMBRALES_AUDITORIA_DEFAULT: UmbralesAuditoriaSuscripciones = {
  umbralDiasInactividadZombi: 45,
  umbralPriceCreepBps: 300,
  umbralPriceCreepMinimoCents: 100,
  umbralMaximoMicroGastoCents: 25_000,
  umbralMinimoOcurrenciasMicroFuga: 3,
  umbralImpactoMensualMicroFugaCents: 15_000,
  factorReduccionMicroFugasBps: 5_000,
  tasaRendimientoAnualBps: 0,
  maxSuscripcionesPorFamilia: 1,
};

export interface GastoAuditoriaInput {
  readonly id: string;
  readonly nombre: string;
  readonly comercio?: string | undefined;
  readonly amountCents: number;
  /** ISO 8601 con offset explícito (BUG-002). */
  readonly occurredAt: string;
  readonly categoryId?: string | undefined;
  readonly deletedAt?: string | undefined;
  readonly esSuscripcion?: boolean | undefined;
}

export interface SenalUsoSuscripcion {
  readonly suscripcionId?: string | undefined;
  readonly nombre?: string | undefined;
  readonly ultimoUsoAt?: string | undefined;
  readonly diasSinUso?: number | undefined;
  readonly usosUltimos30Dias?: number | undefined;
  readonly pruebaGratuitaConvertida?: boolean | undefined;
  readonly marcadaParaCancelar?: boolean | undefined;
  readonly costoCancelacionCents?: number | undefined;
}

export interface ParametrosAuditoriaSuscripciones {
  readonly recurrentes?: readonly Recurrente[] | undefined;
  readonly gastos?: readonly GastoAuditoriaInput[] | undefined;
  readonly senalesUso?: readonly SenalUsoSuscripcion[] | undefined;
  /** ISO 8601 con offset para evaluar antigüedad de uso. */
  readonly fechaReferenciaIso?: string | undefined;
  /** Ingreso neto mensual opcional en centavos para medir peso relativo del ahorro. */
  readonly ingresoMensualReferenciaCents?: number | undefined;
  /** Número de meses que cubre la muestra de gastos (`>= 1`). Si se omite, se infiere de los meses locales observados. */
  readonly mesesVentanaMicroFugas?: number | undefined;
  /** Familias personalizadas de servicios equivalentes (`familia -> [alias...]`). */
  readonly gruposEquivalencia?:
    | Readonly<Record<string, readonly string[]>>
    | undefined;
  readonly umbrales?: Partial<UmbralesAuditoriaSuscripciones> | undefined;
}

export interface SuscripcionNormalizada {
  readonly id: string;
  readonly nombreOriginal: string;
  readonly claveNormalizada: string;
  readonly marcaBase: string;
  readonly familiaServicio: string | null;
  readonly frecuencia: Frecuencia;
  readonly amountCents: number;
  readonly mensualEquivalenteCents: number;
  readonly anualCents: number;
  readonly categoryId?: string | undefined;
  readonly origen: 'recurrente_declarado' | 'detectada_en_gastos';
  readonly costoCancelacionCents: number;
}

export interface SuscripcionZombiDetectada {
  readonly suscripcionId: string;
  readonly nombre: string;
  readonly marcaBase: string;
  readonly frecuencia: Frecuencia;
  readonly razon: RazonSuscripcionZombi;
  readonly diasSinUso: number | null;
  readonly usosUltimos30Dias: number | null;
  readonly costoPorUsoMensualCents: number | null;
  readonly ahorroMensualCents: number;
  readonly ahorroAnualCents: number;
  readonly severidad: SeveridadHallazgo;
}

export interface GrupoSuscripcionesDuplicadas {
  readonly claveGrupo: string;
  readonly tipoDuplicado: TipoDuplicadoSuscripcion;
  readonly etiquetaGrupo: string;
  readonly suscripcionConservadaId: string;
  readonly suscripcionConservadaNombre: string;
  readonly suscripcionesRedundantes: readonly SuscripcionNormalizada[];
  readonly ahorroMensualConsolidacionCents: number;
  readonly ahorroAnualConsolidacionCents: number;
  readonly severidad: SeveridadHallazgo;
}

export interface AlertaPriceCreep {
  readonly suscripcionId: string | null;
  readonly nombre: string;
  readonly claveNormalizada: string;
  readonly frecuencia: Frecuencia;
  readonly montoInicialCents: number;
  readonly montoActualCents: number;
  readonly incrementoPorPeriodoCents: number;
  readonly incrementoMensualEquivalenteCents: number;
  readonly incrementoAnualCents: number;
  readonly incrementoBps: number;
  readonly cantidadAumentos: number;
  readonly discrepanciaContraDeclarado: boolean;
  readonly historialPreciosCents: readonly number[];
  readonly severidad: SeveridadHallazgo;
}

export interface MicroFugaDetectada {
  readonly clave: string;
  readonly etiqueta: string;
  readonly tipoAgrupacion: 'comercio' | 'categoria';
  readonly categoryId?: string | undefined;
  readonly cantidadTransacciones: number;
  readonly mesesVentanaEvaluados: number;
  readonly ticketPromedioCents: number;
  readonly ticketMinCents: number;
  readonly ticketMaxCents: number;
  readonly gastoTotalVentanaCents: number;
  readonly gastoMensualEquivalenteCents: number;
  readonly gastoAnualProyectadoCents: number;
  readonly ahorroRecuperableMensualCents: number;
  readonly ahorroRecuperableAnualCents: number;
  readonly severidad: SeveridadHallazgo;
}

export interface HallazgoAuditoriaSuscripcion {
  readonly id: string;
  readonly tipo: TipoHallazgoSuscripcion;
  readonly nombreEntidad: string;
  readonly titulo: string;
  readonly descripcion: string;
  readonly categoryId?: string | undefined;
  readonly severidad: SeveridadHallazgo;
  readonly accionSugerida: AccionAuditoriaSuscripcion;
  readonly suscripcionId?: string | undefined;
  readonly solapadoConHallazgoId?: string | undefined;
  readonly ahorroMensualBrutoCents: number;
  readonly ahorroAnualBrutoCents: number;
  readonly ahorroMensualNetoCents: number;
  readonly ahorroAnualNetoCents: number;
}

export interface ResumenRoiAnualAuditoria {
  readonly ahorroMensualRecuperableCents: number;
  readonly ahorroAnualDirectoCents: number;
  readonly costoCancelacionTotalCents: number;
  readonly tasaRendimientoAnualBps: number;
  readonly rendimientoAnualOportunidadCents: number;
  readonly valorFuturo12MesesCents: number;
  readonly roiAnualNetoCents: number;
  readonly valorFuturo36MesesCents: number;
  readonly porcentajeReduccionSobreAuditableBps: number;
  readonly porcentajeAhorroSobreIngresoBps: number | null;
}

export interface ReporteAuditoriaSuscripciones {
  readonly totalSuscripcionesActivasEvaluadas: number;
  readonly totalGastosEvaluados: number;
  readonly mesesVentanaMicroFugas: number;
  readonly gastoMensualSuscripcionesCents: number;
  readonly gastoAnualSuscripcionesCents: number;
  readonly gastoMensualMicroFugasCents: number;
  readonly gastoMensualAuditableTotalCents: number;
  readonly zombis: readonly SuscripcionZombiDetectada[];
  readonly duplicadas: readonly GrupoSuscripcionesDuplicadas[];
  readonly priceCreeps: readonly AlertaPriceCreep[];
  readonly microFugas: readonly MicroFugaDetectada[];
  readonly hallazgos: readonly HallazgoAuditoriaSuscripcion[];
  readonly roiAnual: ResumenRoiAnualAuditoria;
}

interface FamiliaDefinicion {
  readonly familia: string;
  readonly alias: readonly string[];
}

const FAMILIAS_SERVICIO_DEFAULT: readonly FamiliaDefinicion[] = [
  {
    familia: 'streaming_video',
    alias: [
      'netflix',
      'disney plus',
      'disney+',
      'disney',
      'hbo max',
      'max',
      'prime video',
      'apple tv',
      'paramount',
      'crunchyroll',
      'vix',
      'mubi',
      'star plus',
      'star+',
    ],
  },
  {
    familia: 'streaming_musica',
    alias: [
      'spotify',
      'apple music',
      'youtube music',
      'tidal',
      'deezer',
      'amazon music',
    ],
  },
  {
    familia: 'almacenamiento_nube',
    alias: ['icloud', 'google one', 'dropbox', 'onedrive'],
  },
  {
    familia: 'ia_productividad',
    alias: [
      'chatgpt',
      'openai',
      'claude',
      'anthropic',
      'gemini',
      'copilot',
      'notion',
      'canva',
      'adobe',
    ],
  },
  {
    familia: 'fitness_gimnasio',
    alias: ['smart fit', 'sports world', 'anytime fitness', 'gimnasio', 'gym'],
  },
  {
    familia: 'membresia_entregas',
    alias: ['uber one', 'rappi prime', 'meli+', 'meli plus', 'amazon prime'],
  },
];

const ORDEN_SEVERIDAD: Record<SeveridadHallazgo, number> = {
  critica: 4,
  alta: 3,
  media: 2,
  baja: 1,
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

function validarMontoNoNegativo(montoCents: number, etiqueta: string): void {
  assertCents(montoCents);
  if (montoCents < 0) {
    throw new MoneyError(`${etiqueta} no puede ser negativo`);
  }
}

function validarBps(bps: number, etiqueta: string, maxBps: number): void {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > maxBps) {
    throw new MoneyError(
      `${etiqueta} en puntos básicos debe ser un entero entre 0 y ${maxBps}`,
    );
  }
}

function validarUmbrales(
  parcial?: Partial<UmbralesAuditoriaSuscripciones>,
): UmbralesAuditoriaSuscripciones {
  const combinados: UmbralesAuditoriaSuscripciones = {
    ...UMBRALES_AUDITORIA_DEFAULT,
    ...parcial,
  };

  if (
    !Number.isInteger(combinados.umbralDiasInactividadZombi) ||
    combinados.umbralDiasInactividadZombi < 1
  ) {
    throw new MoneyError(
      'El umbral de días de inactividad zombi debe ser un entero >= 1',
    );
  }
  validarBps(combinados.umbralPriceCreepBps, 'El umbral de price creep', 50_000);
  validarMontoNoNegativo(
    combinados.umbralPriceCreepMinimoCents,
    'El umbral mínimo de price creep',
  );
  validarMontoNoNegativo(
    combinados.umbralMaximoMicroGastoCents,
    'El monto máximo de micro-gasto',
  );
  if (
    !Number.isInteger(combinados.umbralMinimoOcurrenciasMicroFuga) ||
    combinados.umbralMinimoOcurrenciasMicroFuga < 2
  ) {
    throw new MoneyError(
      'El umbral mínimo de ocurrencias para micro-fugas debe ser un entero >= 2',
    );
  }
  validarMontoNoNegativo(
    combinados.umbralImpactoMensualMicroFugaCents,
    'El impacto mensual mínimo de micro-fuga',
  );
  validarBps(
    combinados.factorReduccionMicroFugasBps,
    'El factor de reducción de micro-fugas',
    10_000,
  );
  validarBps(
    combinados.tasaRendimientoAnualBps,
    'La tasa de rendimiento anual',
    MAX_TASA_ANUAL_BPS,
  );
  if (
    !Number.isInteger(combinados.maxSuscripcionesPorFamilia) ||
    combinados.maxSuscripcionesPorFamilia < 1
  ) {
    throw new MoneyError(
      'El máximo de suscripciones por familia debe ser un entero >= 1',
    );
  }

  return combinados;
}

/**
 * Normaliza un nombre de comercio o suscripción para agrupar variantes de cobro
 * (`"NETFLIX.COM *AB12"` -> `"netflix"`).
 */
export function normalizarNombreComercio(nombre: string): string {
  const sinAcentos = nombre
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const limpio = sinAcentos
    .replace(/[*#][a-z0-9_-]+/g, ' ')
    .replace(/[^a-z0-9+\s]/g, ' ')
    .replace(/\b(?:s\s*a\s*de\s*c\s*v|sa de cv|s\s*de\s*r\s*l|llc|inc|corp|com|mx)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return limpio;
}

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contieneAlias(claveNormalizada: string, aliasNormalizado: string): boolean {
  if (aliasNormalizado === '') return false;
  if (claveNormalizada === aliasNormalizado) return true;
  const patron = new RegExp(`(?:^|\\s)${escaparRegex(aliasNormalizado)}(?:$|\\s)`);
  return patron.test(claveNormalizada);
}

function resolverMarcaYFamilia(
  nombre: string,
  gruposPersonalizados?: Readonly<Record<string, readonly string[]>>,
): { readonly marcaBase: string; readonly familiaServicio: string | null } {
  const clave = normalizarNombreComercio(nombre);
  if (clave === '') {
    return { marcaBase: 'desconocido', familiaServicio: null };
  }

  const familias: FamiliaDefinicion[] = [];
  if (gruposPersonalizados) {
    for (const [familia, alias] of Object.entries(gruposPersonalizados)) {
      familias.push({ familia, alias });
    }
  }
  familias.push(...FAMILIAS_SERVICIO_DEFAULT);

  let mejorMarca: string | null = null;
  let mejorFamilia: string | null = null;
  let mejorLongitud = 0;

  for (const def of familias) {
    for (const aliasRaw of def.alias) {
      const aliasNorm = normalizarNombreComercio(aliasRaw);
      if (contieneAlias(clave, aliasNorm) && aliasNorm.length > mejorLongitud) {
        mejorLongitud = aliasNorm.length;
        mejorMarca = aliasNorm;
        mejorFamilia = def.familia;
      }
    }
  }

  if (mejorMarca !== null) {
    return { marcaBase: mejorMarca, familiaServicio: mejorFamilia };
  }

  return { marcaBase: clave, familiaServicio: null };
}

/**
 * Convierte un monto recurrente en centavos a su equivalente mensual y anualizado
 * usando aritmética entera `BigInt` con redondeo half-up (52 semanas / 12 meses).
 */
export function anualizarMontoSuscripcionCents(
  amountCents: number,
  frecuencia: Frecuencia,
): { readonly mensualEquivalenteCents: number; readonly anualCents: number } {
  validarMontoNoNegativo(amountCents, 'El monto de la suscripción');

  const montoBig = BigInt(amountCents);
  if (frecuencia === 'semanal') {
    const anualCents = Number(montoBig * SEMANAS_POR_ANIO);
    if (!Number.isSafeInteger(anualCents)) {
      throw new MoneyError('El monto anualizado excede el máximo seguro');
    }
    return {
      mensualEquivalenteCents: dividirHalfUp(
        montoBig * SEMANAS_POR_ANIO,
        MESES_POR_ANIO,
      ),
      anualCents,
    };
  }

  if (frecuencia === 'mensual') {
    const anualCents = Number(montoBig * MESES_POR_ANIO);
    if (!Number.isSafeInteger(anualCents)) {
      throw new MoneyError('El monto anualizado excede el máximo seguro');
    }
    return {
      mensualEquivalenteCents: amountCents,
      anualCents,
    };
  }

  return {
    mensualEquivalenteCents: dividirHalfUp(montoBig, MESES_POR_ANIO),
    anualCents: amountCents,
  };
}

function inferirFrecuenciaDesdeIntervalos(
  gastosOrdenados: readonly GastoAuditoriaInput[],
): Frecuencia | null {
  if (gastosOrdenados.length < 2) return null;

  const intervalosDias: number[] = [];
  for (let i = 1; i < gastosOrdenados.length; i += 1) {
    const prev = Date.parse(gastosOrdenados[i - 1]!.occurredAt);
    const curr = Date.parse(gastosOrdenados[i]!.occurredAt);
    const dias = (curr - prev) / MS_POR_DIA;
    if (dias >= 1) {
      intervalosDias.push(dias);
    }
  }

  if (intervalosDias.length === 0) return null;

  if (intervalosDias.every((d) => d >= 5 && d <= 9)) return 'semanal';
  if (intervalosDias.every((d) => d >= 24 && d <= 35)) return 'mensual';
  if (intervalosDias.every((d) => d >= 340 && d <= 385)) return 'anual';
  return null;
}

function particionarFlujosPorMismoComercio(
  gastosOrdenados: readonly GastoAuditoriaInput[],
): readonly (readonly GastoAuditoriaInput[])[] {
  if (gastosOrdenados.length <= 1) return [gastosOrdenados];

  const porMes = new Map<MonthKey, GastoAuditoriaInput[]>();
  for (const gasto of gastosOrdenados) {
    const mk = monthKeyOf(gasto.occurredAt);
    const lista = porMes.get(mk);
    if (lista) lista.push(gasto);
    else porMes.set(mk, [gasto]);
  }

  let maxCobrosMismoMes = 0;
  for (const lista of porMes.values()) {
    if (lista.length > maxCobrosMismoMes) {
      maxCobrosMismoMes = lista.length;
    }
  }

  // Si hay exactamente <= 1 cobro por mes, es un solo flujo (p. ej. con price creep).
  if (maxCobrosMismoMes <= 1) {
    return [gastosOrdenados];
  }

  // Si todos los intervalos son semanales (~7 días), también es un único flujo semanal.
  if (inferirFrecuenciaDesdeIntervalos(gastosOrdenados) === 'semanal') {
    return [gastosOrdenados];
  }

  // Múltiples cobros mensuales del mismo servicio (p. ej. 2 cuentas de Netflix)
  const flujos: GastoAuditoriaInput[][] = [];
  for (const gasto of gastosOrdenados) {
    const mk = monthKeyOf(gasto.occurredAt);
    let asignado = false;
    for (const flujo of flujos) {
      const ultimoDelFlujo = flujo[flujo.length - 1]!;
      const ultimoMes = monthKeyOf(ultimoDelFlujo.occurredAt);
      if (ultimoMes !== mk) {
        flujo.push(gasto);
        asignado = true;
        break;
      }
    }
    if (!asignado) {
      flujos.push([gasto]);
    }
  }

  return flujos;
}

function esPosibleSuscripcionEnGastos(
  gastosGrupo: readonly GastoAuditoriaInput[],
  familiaServicio: string | null,
): { readonly esSuscripcion: boolean; readonly frecuencia: Frecuencia } {
  const marcadoExplicito = gastosGrupo.some((g) => g.esSuscripcion === true);
  const frecuencia = inferirFrecuenciaDesdeIntervalos(gastosGrupo);

  if (frecuencia !== null && gastosGrupo.length >= 2) {
    return { esSuscripcion: true, frecuencia };
  }
  if (marcadoExplicito) {
    return { esSuscripcion: true, frecuencia: frecuencia ?? 'mensual' };
  }
  if (familiaServicio !== null && gastosGrupo.length >= 2) {
    return { esSuscripcion: true, frecuencia: 'mensual' };
  }
  return { esSuscripcion: false, frecuencia: 'mensual' };
}

function calcularDiasEntreInstantes(desdeIso: string, hastaIso: string): number {
  monthKeyOf(desdeIso);
  monthKeyOf(hastaIso);
  const diffMs = Date.parse(hastaIso) - Date.parse(desdeIso);
  if (diffMs <= 0) return 0;
  return Math.floor(diffMs / MS_POR_DIA);
}

function buscarSenalUso(
  suscripcion: SuscripcionNormalizada,
  senales: readonly SenalUsoSuscripcion[],
): SenalUsoSuscripcion | undefined {
  const porId = senales.find(
    (s) => s.suscripcionId !== undefined && s.suscripcionId === suscripcion.id,
  );
  if (porId) return porId;

  return senales.find((s) => {
    if (s.nombre === undefined) return false;
    const norm = normalizarNombreComercio(s.nombre);
    return norm === suscripcion.claveNormalizada || norm === suscripcion.marcaBase;
  });
}

function severidadPorAhorroAnual(ahorroAnualCents: number): SeveridadHallazgo {
  if (ahorroAnualCents >= 300_000) return 'critica';
  if (ahorroAnualCents >= 150_000) return 'alta';
  if (ahorroAnualCents >= 50_000) return 'media';
  return 'baja';
}

/**
 * Detecta suscripciones zombis a partir de señales de inactividad o cero uso.
 */
export function detectarSuscripcionesZombi(
  suscripciones: readonly SuscripcionNormalizada[],
  senalesUso: readonly SenalUsoSuscripcion[],
  fechaReferenciaIso: string,
  umbrales: UmbralesAuditoriaSuscripciones = UMBRALES_AUDITORIA_DEFAULT,
): readonly SuscripcionZombiDetectada[] {
  monthKeyOf(fechaReferenciaIso);
  const zombis: SuscripcionZombiDetectada[] = [];

  for (const sub of suscripciones) {
    const senal = buscarSenalUso(sub, senalesUso);
    if (!senal) continue;

    let diasSinUso: number | null = null;
    if (senal.diasSinUso !== undefined) {
      if (!Number.isInteger(senal.diasSinUso) || senal.diasSinUso < 0) {
        throw new MoneyError('Los días sin uso deben ser un entero no negativo');
      }
      diasSinUso = senal.diasSinUso;
    } else if (senal.ultimoUsoAt !== undefined) {
      diasSinUso = calcularDiasEntreInstantes(
        senal.ultimoUsoAt,
        fechaReferenciaIso,
      );
    }

    const usos = senal.usosUltimos30Dias ?? null;
    if (usos !== null && (!Number.isInteger(usos) || usos < 0)) {
      throw new MoneyError('Los usos en los últimos 30 días deben ser un entero >= 0');
    }

    let razon: RazonSuscripcionZombi | null = null;
    if (senal.marcadaParaCancelar === true) {
      razon = 'marcada_para_baja';
    } else if (
      senal.pruebaGratuitaConvertida === true &&
      (usos === 0 || usos === null || (diasSinUso !== null && diasSinUso >= 7))
    ) {
      razon = 'prueba_gratuita_convertida';
    } else if (usos === 0) {
      razon = 'cero_usos_en_periodo';
    } else if (
      diasSinUso !== null &&
      diasSinUso >= umbrales.umbralDiasInactividadZombi
    ) {
      razon = 'sin_uso_reciente';
    }

    if (razon === null) continue;

    const costoPorUsoMensualCents =
      usos !== null && usos > 0
        ? dividirHalfUp(BigInt(sub.mensualEquivalenteCents), BigInt(usos))
        : null;

    zombis.push({
      suscripcionId: sub.id,
      nombre: sub.nombreOriginal,
      marcaBase: sub.marcaBase,
      frecuencia: sub.frecuencia,
      razon,
      diasSinUso,
      usosUltimos30Dias: usos,
      costoPorUsoMensualCents,
      ahorroMensualCents: sub.mensualEquivalenteCents,
      ahorroAnualCents: sub.anualCents,
      severidad: severidadPorAhorroAnual(sub.anualCents),
    });
  }

  return zombis;
}

/**
 * Detecta suscripciones duplicadas por mismo servicio o por solapamiento dentro
 * de una misma familia funcional (p. ej. múltiples servicios de streaming musical).
 */
export function detectarSuscripcionesDuplicadas(
  suscripciones: readonly SuscripcionNormalizada[],
  senalesUso: readonly SenalUsoSuscripcion[] = [],
  maxSuscripcionesPorFamilia: number = UMBRALES_AUDITORIA_DEFAULT.maxSuscripcionesPorFamilia,
): readonly GrupoSuscripcionesDuplicadas[] {
  if (!Number.isInteger(maxSuscripcionesPorFamilia) || maxSuscripcionesPorFamilia < 1) {
    throw new MoneyError('maxSuscripcionesPorFamilia debe ser un entero >= 1');
  }

  const grupos: GrupoSuscripcionesDuplicadas[] = [];
  const idsYaConsolidados = new Set<string>();

  const usoScore = (sub: SuscripcionNormalizada): number => {
    const senal = buscarSenalUso(sub, senalesUso);
    return senal?.usosUltimos30Dias ?? 0;
  };

  // 1. Duplicados exactos o variantes de la misma marca (ej. dos cuentas de Netflix / Spotify)
  const porMarca = new Map<string, SuscripcionNormalizada[]>();
  for (const sub of suscripciones) {
    const lista = porMarca.get(sub.marcaBase);
    if (lista) lista.push(sub);
    else porMarca.set(sub.marcaBase, [sub]);
  }

  for (const [marca, lista] of porMarca) {
    if (lista.length < 2) continue;

    const ordenados = [...lista].sort((a, b) => {
      const diffUso = usoScore(b) - usoScore(a);
      if (diffUso !== 0) return diffUso;
      if (a.mensualEquivalenteCents !== b.mensualEquivalenteCents) {
        return a.mensualEquivalenteCents - b.mensualEquivalenteCents;
      }
      return a.id.localeCompare(b.id);
    });

    const conservada = ordenados[0]!;
    const redundantes = ordenados.slice(1);
    for (const r of redundantes) {
      idsYaConsolidados.add(r.id);
    }

    const ahorroMensual = sumCents(
      redundantes.map((r) => r.mensualEquivalenteCents),
    );
    const ahorroAnual = sumCents(redundantes.map((r) => r.anualCents));

    grupos.push({
      claveGrupo: `marca:${marca}`,
      tipoDuplicado: 'mismo_servicio',
      etiquetaGrupo: marca,
      suscripcionConservadaId: conservada.id,
      suscripcionConservadaNombre: conservada.nombreOriginal,
      suscripcionesRedundantes: redundantes,
      ahorroMensualConsolidacionCents: ahorroMensual,
      ahorroAnualConsolidacionCents: ahorroAnual,
      severidad: severidadPorAhorroAnual(ahorroAnual),
    });
  }

  // 2. Solapamiento funcional entre marcas distintas de la misma familia
  const porFamilia = new Map<string, SuscripcionNormalizada[]>();
  for (const sub of suscripciones) {
    if (idsYaConsolidados.has(sub.id)) continue;
    if (sub.familiaServicio === null) continue;
    const lista = porFamilia.get(sub.familiaServicio);
    if (lista) lista.push(sub);
    else porFamilia.set(sub.familiaServicio, [sub]);
  }

  for (const [familia, lista] of porFamilia) {
    if (lista.length <= maxSuscripcionesPorFamilia) continue;

    const ordenados = [...lista].sort((a, b) => {
      const diffUso = usoScore(b) - usoScore(a);
      if (diffUso !== 0) return diffUso;
      if (a.mensualEquivalenteCents !== b.mensualEquivalenteCents) {
        return a.mensualEquivalenteCents - b.mensualEquivalenteCents;
      }
      return a.id.localeCompare(b.id);
    });

    const conservada = ordenados[0]!;
    const redundantes = ordenados.slice(maxSuscripcionesPorFamilia);
    if (redundantes.length === 0) continue;

    const ahorroMensual = sumCents(
      redundantes.map((r) => r.mensualEquivalenteCents),
    );
    const ahorroAnual = sumCents(redundantes.map((r) => r.anualCents));

    grupos.push({
      claveGrupo: `familia:${familia}`,
      tipoDuplicado: 'solapamiento_familia',
      etiquetaGrupo: familia,
      suscripcionConservadaId: conservada.id,
      suscripcionConservadaNombre: conservada.nombreOriginal,
      suscripcionesRedundantes: redundantes,
      ahorroMensualConsolidacionCents: ahorroMensual,
      ahorroAnualConsolidacionCents: ahorroAnual,
      severidad: severidadPorAhorroAnual(ahorroAnual),
    });
  }

  return grupos;
}

/**
 * Detecta incrementos progresivos o silenciosos de precio (`price creep`) sobre
 * cargos históricos ordenados cronológicamente y contra montos declarados en `Recurrente`.
 */
export function detectarPriceCreep(
  gastos: readonly GastoAuditoriaInput[],
  suscripcionesDeclaradas: readonly SuscripcionNormalizada[] = [],
  umbrales: UmbralesAuditoriaSuscripciones = UMBRALES_AUDITORIA_DEFAULT,
  gruposEquivalencia?: Readonly<Record<string, readonly string[]>>,
): readonly AlertaPriceCreep[] {
  const declaradasPorClave = new Map<string, SuscripcionNormalizada>();
  for (const sub of suscripcionesDeclaradas) {
    if (sub.origen === 'recurrente_declarado' && !declaradasPorClave.has(sub.claveNormalizada)) {
      declaradasPorClave.set(sub.claveNormalizada, sub);
    }
  }

  const grupos = new Map<string, GastoAuditoriaInput[]>();
  for (const g of gastos) {
    if (g.deletedAt) continue;
    assertCents(g.amountCents);
    if (g.amountCents <= 0) continue;
    monthKeyOf(g.occurredAt);
    const clave = normalizarNombreComercio(g.comercio ?? g.nombre);
    if (clave === '') continue;
    const lista = grupos.get(clave);
    if (lista) lista.push(g);
    else grupos.set(clave, [g]);
  }

  const alertas: AlertaPriceCreep[] = [];

  for (const [clave, lista] of grupos) {
    const ordenados = [...lista].sort((a, b) =>
      comparaInstantes(a.occurredAt, b.occurredAt),
    );

    const { marcaBase: marcaClave } = resolverMarcaYFamilia(
      clave,
      gruposEquivalencia,
    );
    const declarada =
      declaradasPorClave.get(clave) ??
      suscripcionesDeclaradas.find(
        (s) =>
          s.origen === 'recurrente_declarado' &&
          s.marcaBase === marcaClave,
      );

    const flujos = particionarFlujosPorMismoComercio(ordenados);

    for (const flujo of flujos) {
      if (flujo.length === 0) continue;

      const secuenciaMontos = flujo.map((g) => g.amountCents);
      const montoActual = secuenciaMontos[secuenciaMontos.length - 1]!;
      const montoInicialHist = secuenciaMontos[0]!;
      const montoInicial =
        declarada !== undefined && declarada.amountCents < montoInicialHist
          ? declarada.amountCents
          : montoInicialHist;

      if (montoActual <= montoInicial) continue;

      const discrepanciaContraDeclarado =
        declarada !== undefined && montoActual > declarada.amountCents;

      // Verifica que sea serie recurrente o suscripción declarada/marcada
      const frecuenciaHist = inferirFrecuenciaDesdeIntervalos(flujo);
      const esRecurrente =
        declarada !== undefined ||
        frecuenciaHist !== null ||
        flujo.some((g) => g.esSuscripcion === true);

      if (!esRecurrente || (flujo.length < 2 && !discrepanciaContraDeclarado)) {
        continue;
      }

      const frecuencia = declarada?.frecuencia ?? frecuenciaHist ?? 'mensual';
      const incrementoPorPeriodoCents = montoActual - montoInicial;
      const incrementoBps = dividirHalfUp(
        BigInt(incrementoPorPeriodoCents) * BPS_CIEN_PORCIENTO,
        BigInt(montoInicial),
      );

      if (
        incrementoBps < umbrales.umbralPriceCreepBps ||
        incrementoPorPeriodoCents < umbrales.umbralPriceCreepMinimoCents
      ) {
        continue;
      }

      let cantidadAumentos = 0;
      let anterior = montoInicial;
      for (const monto of secuenciaMontos) {
        if (monto > anterior) {
          cantidadAumentos += 1;
        }
        anterior = monto;
      }
      if (cantidadAumentos === 0 && discrepanciaContraDeclarado) {
        cantidadAumentos = 1;
      }

      const {
        mensualEquivalenteCents: incrementoMensualEquivalenteCents,
        anualCents: incrementoAnualCents,
      } = anualizarMontoSuscripcionCents(incrementoPorPeriodoCents, frecuencia);

      const historialCompacto: number[] = [];
      if (declarada !== undefined && declarada.amountCents < montoInicialHist) {
        historialCompacto.push(declarada.amountCents);
      }
      for (const monto of secuenciaMontos) {
        if (historialCompacto[historialCompacto.length - 1] !== monto) {
          historialCompacto.push(monto);
        }
      }

      alertas.push({
        suscripcionId: declarada?.id ?? null,
        nombre: declarada?.nombreOriginal ?? flujo[0]!.nombre.trim(),
        claveNormalizada: clave,
        frecuencia,
        montoInicialCents: montoInicial,
        montoActualCents: montoActual,
        incrementoPorPeriodoCents,
        incrementoMensualEquivalenteCents,
        incrementoAnualCents,
        incrementoBps,
        cantidadAumentos,
        discrepanciaContraDeclarado,
        historialPreciosCents: historialCompacto,
        severidad: severidadPorAhorroAnual(incrementoAnualCents),
      });
    }
  }

  return alertas;
}

/**
 * Detecta fugas recurrentes de bajo ticket (`gastos hormiga`) agrupando primero
 * por comercio normalizado y luego por categoría en los gastos restantes.
 */
export function detectarMicroFugas(
  gastos: readonly GastoAuditoriaInput[],
  clavesSuscripcionesConocidas: ReadonlySet<string>,
  mesesVentana: number,
  umbrales: UmbralesAuditoriaSuscripciones = UMBRALES_AUDITORIA_DEFAULT,
): readonly MicroFugaDetectada[] {
  if (!Number.isInteger(mesesVentana) || mesesVentana < 1) {
    throw new MoneyError('Los meses de ventana deben ser un entero >= 1');
  }

  const candidatos: GastoAuditoriaInput[] = [];
  for (const g of gastos) {
    if (g.deletedAt) continue;
    assertCents(g.amountCents);
    if (g.amountCents <= 0) continue;
    monthKeyOf(g.occurredAt);
    if (g.esSuscripcion === true) continue;
    const clave = normalizarNombreComercio(g.comercio ?? g.nombre);
    if (clavesSuscripcionesConocidas.has(clave)) continue;
    if (g.amountCents <= umbrales.umbralMaximoMicroGastoCents) {
      candidatos.push(g);
    }
  }

  if (candidatos.length === 0) return [];

  const porComercio = new Map<string, GastoAuditoriaInput[]>();
  for (const g of candidatos) {
    const clave = normalizarNombreComercio(g.comercio ?? g.nombre) || 'sin_nombre';
    const lista = porComercio.get(clave);
    if (lista) lista.push(g);
    else porComercio.set(clave, [g]);
  }

  const microFugas: MicroFugaDetectada[] = [];
  const idsConsumidos = new Set<string>();

  const construirMicroFuga = (
    clave: string,
    etiqueta: string,
    tipoAgrupacion: 'comercio' | 'categoria',
    lista: readonly GastoAuditoriaInput[],
    categoryId?: string,
  ): MicroFugaDetectada | null => {
    if (lista.length < umbrales.umbralMinimoOcurrenciasMicroFuga) return null;

    const montos = lista.map((g) => g.amountCents);
    const totalVentana = sumCents(montos);
    const gastoMensual = dividirHalfUp(BigInt(totalVentana), BigInt(mesesVentana));
    if (gastoMensual < umbrales.umbralImpactoMensualMicroFugaCents) return null;

    const gastoAnual = dividirHalfUp(
      BigInt(totalVentana) * MESES_POR_ANIO,
      BigInt(mesesVentana),
    );
    const ahorroMensual = dividirHalfUp(
      BigInt(gastoMensual) * BigInt(umbrales.factorReduccionMicroFugasBps),
      BPS_CIEN_PORCIENTO,
    );
    const ahorroAnual = dividirHalfUp(
      BigInt(gastoAnual) * BigInt(umbrales.factorReduccionMicroFugasBps),
      BPS_CIEN_PORCIENTO,
    );

    let minCents = montos[0]!;
    let maxCents = montos[0]!;
    for (const m of montos) {
      if (m < minCents) minCents = m;
      if (m > maxCents) maxCents = m;
    }

    return {
      clave,
      etiqueta,
      tipoAgrupacion,
      ...(categoryId !== undefined ? { categoryId } : {}),
      cantidadTransacciones: lista.length,
      mesesVentanaEvaluados: mesesVentana,
      ticketPromedioCents: dividirHalfUp(BigInt(totalVentana), BigInt(lista.length)),
      ticketMinCents: minCents,
      ticketMaxCents: maxCents,
      gastoTotalVentanaCents: totalVentana,
      gastoMensualEquivalenteCents: gastoMensual,
      gastoAnualProyectadoCents: gastoAnual,
      ahorroRecuperableMensualCents: ahorroMensual,
      ahorroRecuperableAnualCents: ahorroAnual,
      severidad: severidadPorAhorroAnual(ahorroAnual),
    };
  };

  for (const [clave, lista] of porComercio) {
    const catPrincipal = lista[0]?.categoryId;
    const fuga = construirMicroFuga(
      `comercio:${clave}`,
      lista[0]!.comercio?.trim() || lista[0]!.nombre.trim(),
      'comercio',
      lista,
      catPrincipal,
    );
    if (fuga) {
      microFugas.push(fuga);
      for (const item of lista) {
        idsConsumidos.add(item.id);
      }
    }
  }

  // Agrupación secundaria por categoría para gastos hormiga dispersos
  const porCategoria = new Map<string, GastoAuditoriaInput[]>();
  for (const g of candidatos) {
    if (idsConsumidos.has(g.id)) continue;
    if (!g.categoryId) continue;
    const lista = porCategoria.get(g.categoryId);
    if (lista) lista.push(g);
    else porCategoria.set(g.categoryId, [g]);
  }

  for (const [catId, lista] of porCategoria) {
    const fuga = construirMicroFuga(
      `categoria:${catId}`,
      catId,
      'categoria',
      lista,
      catId,
    );
    if (fuga) {
      microFugas.push(fuga);
    }
  }

  return microFugas.sort((a, b) => {
    if (b.ahorroRecuperableAnualCents !== a.ahorroRecuperableAnualCents) {
      return b.ahorroRecuperableAnualCents - a.ahorroRecuperableAnualCents;
    }
    return a.clave.localeCompare(b.clave);
  });
}

function calcularFactorMensualDesdeAnualEscala(tasaAnualBps: number): bigint {
  validarBps(tasaAnualBps, 'La tasa anual', MAX_TASA_ANUAL_BPS);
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

function simularValorFuturoAportesMensuales(
  aporteMensualCents: number,
  meses: number,
  factorMensualEscala: bigint,
): number {
  if (aporteMensualCents === 0 || meses === 0) return 0;
  let saldo = 0n;
  const aporteBig = BigInt(aporteMensualCents);
  for (let m = 0; m < meses; m += 1) {
    const conInteres =
      (saldo * factorMensualEscala + ESCALA_FACTOR / 2n) / ESCALA_FACTOR;
    saldo = conInteres + aporteBig;
  }
  const resultado = Number(saldo);
  if (!Number.isSafeInteger(resultado)) {
    throw new MoneyError('La proyección compuesta excede el máximo seguro');
  }
  return resultado;
}

/**
 * Calcula el ROI anual en centavos enteros para el flujo mensual recuperado,
 * combinando ahorro directo y rendimiento compuesto de oportunidad en `BigInt`.
 */
export function calcularRoiAnualAhorro(params: {
  readonly ahorroMensualRecuperableCents: number;
  readonly ahorroAnualDirectoCents: number;
  readonly gastoMensualAuditableTotalCents: number;
  readonly tasaRendimientoAnualBps?: number | undefined;
  readonly costoCancelacionTotalCents?: number | undefined;
  readonly ingresoMensualReferenciaCents?: number | undefined;
}): ResumenRoiAnualAuditoria {
  const {
    ahorroMensualRecuperableCents,
    ahorroAnualDirectoCents,
    gastoMensualAuditableTotalCents,
    tasaRendimientoAnualBps = 0,
    costoCancelacionTotalCents = 0,
    ingresoMensualReferenciaCents,
  } = params;

  validarMontoNoNegativo(ahorroMensualRecuperableCents, 'El ahorro mensual recuperable');
  validarMontoNoNegativo(ahorroAnualDirectoCents, 'El ahorro anual directo');
  validarMontoNoNegativo(gastoMensualAuditableTotalCents, 'El gasto mensual auditable');
  validarMontoNoNegativo(costoCancelacionTotalCents, 'El costo de cancelación');
  validarBps(
    tasaRendimientoAnualBps,
    'La tasa de rendimiento anual',
    MAX_TASA_ANUAL_BPS,
  );
  if (ingresoMensualReferenciaCents !== undefined) {
    validarMontoNoNegativo(ingresoMensualReferenciaCents, 'El ingreso mensual');
  }

  let rendimientoAnualOportunidadCents = 0;
  let valorFuturo12MesesCents = ahorroAnualDirectoCents;
  let valorFuturo36MesesCents = ahorroAnualDirectoCents * 3;

  if (tasaRendimientoAnualBps > 0 && ahorroMensualRecuperableCents > 0) {
    const factorMensual = calcularFactorMensualDesdeAnualEscala(
      tasaRendimientoAnualBps,
    );
    const vf12Base = simularValorFuturoAportesMensuales(
      ahorroMensualRecuperableCents,
      12,
      factorMensual,
    );
    const baseLineal12 = ahorroMensualRecuperableCents * 12;
    rendimientoAnualOportunidadCents = Math.max(0, vf12Base - baseLineal12);
    valorFuturo12MesesCents =
      ahorroAnualDirectoCents + rendimientoAnualOportunidadCents;

    const vf36Base = simularValorFuturoAportesMensuales(
      ahorroMensualRecuperableCents,
      36,
      factorMensual,
    );
    const deltaAnualAdicional = ahorroAnualDirectoCents - baseLineal12;
    valorFuturo36MesesCents = vf36Base + deltaAnualAdicional * 3;
  }

  const roiAnualNetoCents = valorFuturo12MesesCents - costoCancelacionTotalCents;

  const porcentajeReduccionSobreAuditableBps =
    gastoMensualAuditableTotalCents > 0
      ? Math.min(
          10_000,
          dividirHalfUp(
            BigInt(ahorroMensualRecuperableCents) * BPS_CIEN_PORCIENTO,
            BigInt(gastoMensualAuditableTotalCents),
          ),
        )
      : 0;

  const porcentajeAhorroSobreIngresoBps =
    ingresoMensualReferenciaCents !== undefined && ingresoMensualReferenciaCents > 0
      ? dividirHalfUp(
          BigInt(ahorroMensualRecuperableCents) * BPS_CIEN_PORCIENTO,
          BigInt(ingresoMensualReferenciaCents),
        )
      : null;

  return {
    ahorroMensualRecuperableCents,
    ahorroAnualDirectoCents,
    costoCancelacionTotalCents,
    tasaRendimientoAnualBps,
    rendimientoAnualOportunidadCents,
    valorFuturo12MesesCents,
    roiAnualNetoCents,
    valorFuturo36MesesCents,
    porcentajeReduccionSobreAuditableBps,
    porcentajeAhorroSobreIngresoBps,
  };
}

/**
 * Ejecuta una auditoría completa de suscripciones zombis, duplicadas, price creep,
 * micro-fugas y ROI anual en centavos enteros.
 */
export function auditarSuscripcionesYFugas(
  params: ParametrosAuditoriaSuscripciones,
): ReporteAuditoriaSuscripciones {
  const {
    recurrentes = [],
    gastos = [],
    senalesUso = [],
    fechaReferenciaIso = '2026-12-10T12:00:00-07:00',
    ingresoMensualReferenciaCents,
    mesesVentanaMicroFugas,
    gruposEquivalencia,
    umbrales: umbralesParciales,
  } = params;

  monthKeyOf(fechaReferenciaIso);
  const umbrales = validarUmbrales(umbralesParciales);

  const gastosActivos: GastoAuditoriaInput[] = [];
  const mesesObservados = new Set<MonthKey>();

  for (const g of gastos) {
    if (g.deletedAt) continue;
    validarMontoNoNegativo(g.amountCents, `El gasto ${g.id}`);
    const mk = monthKeyOf(g.occurredAt);
    mesesObservados.add(mk);
    if (g.amountCents > 0) {
      gastosActivos.push(g);
    }
  }

  const mesesVentana =
    mesesVentanaMicroFugas ?? Math.max(1, mesesObservados.size);
  if (!Number.isInteger(mesesVentana) || mesesVentana < 1) {
    throw new MoneyError('Los meses de ventana deben ser un entero >= 1');
  }

  for (const s of senalesUso) {
    if (s.ultimoUsoAt !== undefined) monthKeyOf(s.ultimoUsoAt);
    if (s.costoCancelacionCents !== undefined) {
      validarMontoNoNegativo(s.costoCancelacionCents, 'El costo de cancelación');
    }
  }

  // 1. Construir inventario normalizado de suscripciones declaradas + detectadas
  const suscripciones: SuscripcionNormalizada[] = [];
  const clavesDeclaradas = new Set<string>();

  for (const r of recurrentes) {
    if (r.tipo !== 'gasto' || !r.activo || r.deletedAt) continue;
    validarMontoNoNegativo(r.amountCents, `El recurrente ${r.nombre}`);
    monthKeyOf(r.inicio);

    const clave = normalizarNombreComercio(r.nombre);
    const { marcaBase, familiaServicio } = resolverMarcaYFamilia(
      r.nombre,
      gruposEquivalencia,
    );
    const { mensualEquivalenteCents, anualCents } =
      anualizarMontoSuscripcionCents(r.amountCents, r.frecuencia);

    const senalDirecta = senalesUso.find((s) => s.suscripcionId === r.id);
    const sub: SuscripcionNormalizada = {
      id: r.id,
      nombreOriginal: r.nombre.trim(),
      claveNormalizada: clave,
      marcaBase,
      familiaServicio,
      frecuencia: r.frecuencia,
      amountCents: r.amountCents,
      mensualEquivalenteCents,
      anualCents,
      ...(r.categoryId !== undefined ? { categoryId: r.categoryId } : {}),
      origen: 'recurrente_declarado',
      costoCancelacionCents: senalDirecta?.costoCancelacionCents ?? 0,
    };

    suscripciones.push(sub);
    clavesDeclaradas.add(clave);
  }

  // Agrupar gastos activos por comercio normalizado para detectar suscripciones no declaradas
  const gastosPorClave = new Map<string, GastoAuditoriaInput[]>();
  for (const g of gastosActivos) {
    const clave = normalizarNombreComercio(g.comercio ?? g.nombre);
    if (clave === '') continue;
    const lista = gastosPorClave.get(clave);
    if (lista) lista.push(g);
    else gastosPorClave.set(clave, [g]);
  }

  const clavesSuscripcionesConocidas = new Set<string>(clavesDeclaradas);
  const contadorDeclaradasPorMarca = new Map<string, number>();
  for (const s of suscripciones) {
    contadorDeclaradasPorMarca.set(
      s.marcaBase,
      (contadorDeclaradasPorMarca.get(s.marcaBase) ?? 0) + 1,
    );
  }

  for (const [clave, lista] of gastosPorClave) {
    const ordenados = [...lista].sort((a, b) =>
      comparaInstantes(a.occurredAt, b.occurredAt),
    );
    const { marcaBase, familiaServicio } = resolverMarcaYFamilia(
      clave,
      gruposEquivalencia,
    );
    const flujos = particionarFlujosPorMismoComercio(ordenados);
    const yaDeclaradaExacta = clavesDeclaradas.has(clave);

    if (yaDeclaradaExacta && flujos.length <= 1) {
      // Ya registrada como único recurrente; sus cargos no deben ir a micro-fugas.
      clavesSuscripcionesConocidas.add(clave);
      continue;
    }

    const declaradasDeEstaMarca = contadorDeclaradasPorMarca.get(marcaBase) ?? 0;

    flujos.forEach((flujo, idx) => {
      if (yaDeclaradaExacta && idx === 0) return;

      const analisis = esPosibleSuscripcionEnGastos(
        flujo,
        familiaServicio,
      );
      if (!analisis.esSuscripcion) return;

      // Si ya había un Recurrente de misma marca con nombre distinto y solo hay 1 flujo en gastos
      // con igual monto, evitamos auto-duplicar el mismo servicio si no hubo múltiples flujos.
      if (
        !yaDeclaradaExacta &&
        declaradasDeEstaMarca > 0 &&
        flujos.length === 1 &&
        suscripciones.some(
          (s) =>
            s.marcaBase === marcaBase &&
            flujo.some((g) => g.amountCents === s.amountCents),
        )
      ) {
        clavesSuscripcionesConocidas.add(clave);
        return;
      }

      const ultimo = flujo[flujo.length - 1]!;
      const { mensualEquivalenteCents, anualCents } =
        anualizarMontoSuscripcionCents(ultimo.amountCents, analisis.frecuencia);

      const idGen = `det:${clave}:${idx + 1}`;
      const senal = senalesUso.find((s) => s.suscripcionId === idGen);
      suscripciones.push({
        id: idGen,
        nombreOriginal: ultimo.comercio?.trim() || ultimo.nombre.trim(),
        claveNormalizada: clave,
        marcaBase,
        familiaServicio,
        frecuencia: analisis.frecuencia,
        amountCents: ultimo.amountCents,
        mensualEquivalenteCents,
        anualCents,
        ...(ultimo.categoryId !== undefined ? { categoryId: ultimo.categoryId } : {}),
        origen: 'detectada_en_gastos',
        costoCancelacionCents: senal?.costoCancelacionCents ?? 0,
      });
      clavesSuscripcionesConocidas.add(clave);
    });
  }

  // 2. Ejecutar los cuatro detectores especializados
  const zombis = detectarSuscripcionesZombi(
    suscripciones,
    senalesUso,
    fechaReferenciaIso,
    umbrales,
  );
  const duplicadas = detectarSuscripcionesDuplicadas(
    suscripciones,
    senalesUso,
    umbrales.maxSuscripcionesPorFamilia,
  );
  const priceCreeps = detectarPriceCreep(
    gastosActivos,
    suscripciones,
    umbrales,
    gruposEquivalencia,
  );
  const microFugas = detectarMicroFugas(
    gastosActivos,
    clavesSuscripcionesConocidas,
    mesesVentana,
    umbrales,
  );

  // 3. Consolidar hallazgos evitando doble contabilidad sobre la misma suscripción
  const hallazgos: HallazgoAuditoriaSuscripcion[] = [];
  const suscripcionCanceladaPorId = new Map<string, string>();
  let costoCancelacionTotalCents = 0;

  const mapaSubs = new Map(suscripciones.map((s) => [s.id, s]));

  for (const z of zombis) {
    const idHallazgo = `zombi:${z.suscripcionId}`;
    suscripcionCanceladaPorId.set(z.suscripcionId, idHallazgo);
    const sub = mapaSubs.get(z.suscripcionId);
    if (sub) costoCancelacionTotalCents += sub.costoCancelacionCents;

    hallazgos.push({
      id: idHallazgo,
      tipo: 'zombi',
      nombreEntidad: z.nombre,
      titulo: `Suscripción zombi: ${z.nombre}`,
      descripcion:
        z.usosUltimos30Dias === 0
          ? 'Registra 0 usos en los últimos 30 días mientras continúa generando cobros.'
          : `Lleva ${z.diasSinUso ?? umbrales.umbralDiasInactividadZombi} días sin uso activo.`,
      ...(sub?.categoryId !== undefined ? { categoryId: sub.categoryId } : {}),
      severidad: z.severidad,
      accionSugerida: 'cancelar',
      suscripcionId: z.suscripcionId,
      ahorroMensualBrutoCents: z.ahorroMensualCents,
      ahorroAnualBrutoCents: z.ahorroAnualCents,
      ahorroMensualNetoCents: z.ahorroMensualCents,
      ahorroAnualNetoCents: z.ahorroAnualCents,
    });
  }

  for (const dup of duplicadas) {
    for (const red of dup.suscripcionesRedundantes) {
      const idHallazgo = `duplicada:${dup.claveGrupo}:${red.id}`;
      const solapadaCon = suscripcionCanceladaPorId.get(red.id);
      const netoMensual = solapadaCon ? 0 : red.mensualEquivalenteCents;
      const netoAnual = solapadaCon ? 0 : red.anualCents;

      if (!solapadaCon) {
        suscripcionCanceladaPorId.set(red.id, idHallazgo);
        costoCancelacionTotalCents += red.costoCancelacionCents;
      }

      hallazgos.push({
        id: idHallazgo,
        tipo: 'duplicada',
        nombreEntidad: red.nombreOriginal,
        titulo:
          dup.tipoDuplicado === 'mismo_servicio'
            ? `Suscripción duplicada: ${red.nombreOriginal}`
            : `Solapamiento en ${dup.etiquetaGrupo}: ${red.nombreOriginal}`,
        descripcion: `Redundante frente a "${dup.suscripcionConservadaNombre}" en grupo ${dup.etiquetaGrupo}.`,
        ...(red.categoryId !== undefined ? { categoryId: red.categoryId } : {}),
        severidad: severidadPorAhorroAnual(red.anualCents),
        accionSugerida: 'consolidar',
        suscripcionId: red.id,
        ...(solapadaCon !== undefined
          ? { solapadoConHallazgoId: solapadaCon }
          : {}),
        ahorroMensualBrutoCents: red.mensualEquivalenteCents,
        ahorroAnualBrutoCents: red.anualCents,
        ahorroMensualNetoCents: netoMensual,
        ahorroAnualNetoCents: netoAnual,
      });
    }
  }

  for (const pc of priceCreeps) {
    const idHallazgo = `price_creep:${pc.claveNormalizada}`;
    const solapadaCon =
      pc.suscripcionId !== null
        ? suscripcionCanceladaPorId.get(pc.suscripcionId)
        : undefined;
    const subAsociada =
      pc.suscripcionId !== null ? mapaSubs.get(pc.suscripcionId) : undefined;

    const netoMensual = solapadaCon ? 0 : pc.incrementoMensualEquivalenteCents;
    const netoAnual = solapadaCon ? 0 : pc.incrementoAnualCents;

    hallazgos.push({
      id: idHallazgo,
      tipo: 'price_creep',
      nombreEntidad: pc.nombre,
      titulo: `Price creep en ${pc.nombre} (+${(pc.incrementoBps / 100).toFixed(2)}%)`,
      descripcion: `Incrementó de ${pc.montoInicialCents} a ${pc.montoActualCents} centavos en ${pc.cantidadAumentos} ajuste(s).`,
      ...(subAsociada?.categoryId !== undefined
        ? { categoryId: subAsociada.categoryId }
        : {}),
      severidad: pc.severidad,
      accionSugerida: 'renegociar_o_bajar_plan',
      ...(pc.suscripcionId !== null ? { suscripcionId: pc.suscripcionId } : {}),
      ...(solapadaCon !== undefined
        ? { solapadoConHallazgoId: solapadaCon }
        : {}),
      ahorroMensualBrutoCents: pc.incrementoMensualEquivalenteCents,
      ahorroAnualBrutoCents: pc.incrementoAnualCents,
      ahorroMensualNetoCents: netoMensual,
      ahorroAnualNetoCents: netoAnual,
    });
  }

  for (const mf of microFugas) {
    hallazgos.push({
      id: `micro_fuga:${mf.clave}`,
      tipo: 'micro_fuga',
      nombreEntidad: mf.etiqueta,
      titulo: `Micro-fuga en ${mf.etiqueta}`,
      descripcion: `${mf.cantidadTransacciones} compras menores con ticket promedio de ${mf.ticketPromedioCents} centavos.`,
      ...(mf.categoryId !== undefined ? { categoryId: mf.categoryId } : {}),
      severidad: mf.severidad,
      accionSugerida: 'establecer_tope',
      ahorroMensualBrutoCents: mf.ahorroRecuperableMensualCents,
      ahorroAnualBrutoCents: mf.ahorroRecuperableAnualCents,
      ahorroMensualNetoCents: mf.ahorroRecuperableMensualCents,
      ahorroAnualNetoCents: mf.ahorroRecuperableAnualCents,
    });
  }

  // Ordenar hallazgos por impacto anual neto descendente y severidad
  hallazgos.sort((a, b) => {
    if (b.ahorroAnualNetoCents !== a.ahorroAnualNetoCents) {
      return b.ahorroAnualNetoCents - a.ahorroAnualNetoCents;
    }
    const sevDiff = ORDEN_SEVERIDAD[b.severidad] - ORDEN_SEVERIDAD[a.severidad];
    if (sevDiff !== 0) return sevDiff;
    return a.id.localeCompare(b.id);
  });

  const gastoMensualSuscripcionesCents = sumCents(
    suscripciones.map((s) => s.mensualEquivalenteCents),
  );
  const gastoAnualSuscripcionesCents = sumCents(
    suscripciones.map((s) => s.anualCents),
  );
  const gastoMensualMicroFugasCents = sumCents(
    microFugas.map((m) => m.gastoMensualEquivalenteCents),
  );
  const gastoMensualAuditableTotalCents =
    gastoMensualSuscripcionesCents + gastoMensualMicroFugasCents;

  const ahorroMensualRecuperableCents = sumCents(
    hallazgos.map((h) => h.ahorroMensualNetoCents),
  );
  const ahorroAnualDirectoCents = sumCents(
    hallazgos.map((h) => h.ahorroAnualNetoCents),
  );

  const roiAnual = calcularRoiAnualAhorro({
    ahorroMensualRecuperableCents,
    ahorroAnualDirectoCents,
    gastoMensualAuditableTotalCents,
    tasaRendimientoAnualBps: umbrales.tasaRendimientoAnualBps,
    costoCancelacionTotalCents,
    ingresoMensualReferenciaCents,
  });

  return {
    totalSuscripcionesActivasEvaluadas: suscripciones.length,
    totalGastosEvaluados: gastosActivos.length,
    mesesVentanaMicroFugas: mesesVentana,
    gastoMensualSuscripcionesCents,
    gastoAnualSuscripcionesCents,
    gastoMensualMicroFugasCents,
    gastoMensualAuditableTotalCents,
    zombis,
    duplicadas,
    priceCreeps,
    microFugas,
    hallazgos,
    roiAnual,
  };
}

/**
 * Fachada cohesiva del motor de auditoría de suscripciones y fugas silenciosas.
 */
export const SubscriptionAuditEngine = {
  auditar: auditarSuscripcionesYFugas,
  normalizarNombreComercio,
  anualizarMontoSuscripcionCents,
  detectarSuscripcionesZombi,
  detectarSuscripcionesDuplicadas,
  detectarPriceCreep,
  detectarMicroFugas,
  calcularRoiAnualAhorro,
} as const;
