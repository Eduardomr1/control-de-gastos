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
