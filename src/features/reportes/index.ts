/**
 * Barrel del feature. Única puerta de salida: nada de `components/` ni de
 * `hooks/` sale de aquí (Regla 4).
 */

export { ReportesScreen } from './screens/ReportesScreen';
export {
  TASA_IVA_GENERAL_BPS,
  TASA_IVA_FRONTERA_BPS,
  TASA_IVA_EXENTO_BPS,
  desglosarImpuestosEnCentavos,
  evaluarResumenFiscalPeriodo,
} from './fiscalSummaryEngine';
export type {
  DesgloseImpuestos,
  GastoFiscalInput,
  ReglaDeducibilidadCategoria,
  ParametrosResumenFiscal,
  ResumenFiscalCategoria,
  ResumenFiscalPeriodo,
} from './fiscalSummaryEngine';
export {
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
} from './purchasingPowerCurve';
export type {
  CurvaPoderAdquisitivo,
  NivelSaludDti,
  ParametrosCurvaPoderAdquisitivo,
  PuntoCurvaPoderAdquisitivo,
  ResultadoVelocidadAhorro,
} from './purchasingPowerCurve';
export {
  SpendingAnomalyEngine,
  SpendingAnomalyError,
  calcularEstadisticaRobusta,
  calcularPuntajeZModificado,
  detectarAnomaliasGasto,
} from './spendingAnomalyEngine';
export type {
  AnomaliaCategoria,
  ClasificacionAnomalia,
  EstadisticaRobusta,
  GastoAnomaliaInput,
  NivelAlertaAnomalias,
  ParametrosDeteccionAnomalias,
  ReporteAnomaliasGasto,
  TransaccionAtipica,
} from './spendingAnomalyEngine';
export { proyectarPatrimonioAnual } from './annualProjectionEngine';
export type {
  EstadoFinalDeudaProyeccion,
  EstrategiaAmortizacionProyeccion,
  ParametrosProyeccionAnual,
  PasivoProyeccionInput,
  ProyeccionPatrimonioAnual,
  PuntoProyeccionMensual,
} from './annualProjectionEngine';
