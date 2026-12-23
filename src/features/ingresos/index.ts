/**
 * Barrel del feature. Única puerta de salida: nada de `api/` ni `store/` sale
 * de aquí (Regla 4).
 */

export { AgregarIngresoScreen } from './screens/AgregarIngresoScreen';
export { useIngresos } from './hooks/useIngresos';
export { limpiarIngresos, createIngreso as crearIngreso } from './api/ingresos.local';
export type { Income } from './types';
export {
  analizarVolatilidadIngresos,
  calcularCoeficienteVariacionBps,
  calcularMediaMovilPonderadaCents,
} from './incomeVolatilityEngine';
export type {
  AnalisisVolatilidadIngresos,
  ClasificacionVolatilidad,
  ConfianzaMuestraIngresos,
  DesgloseFuenteIngreso,
  IngresoMensualSerie,
  IngresoVolatilidadInput,
  MetodoPonderacionIngreso,
  NaturalezaIngreso,
  ParametrosVolatilidadIngresos,
  RecomendacionColchonIngresos,
  ResultadoCoeficienteVariacion,
  ResultadoMediaMovilPonderada,
} from './incomeVolatilityEngine';
export {
  LIMITE_ANUAL_RESICO_CENTS,
  TABLA_ISR_PROGRESIVO_MENSUAL_DEFAULT,
  TABLA_RESICO_ANUAL_DEFAULT,
  TABLA_RESICO_MENSUAL_DEFAULT,
  TASA_IVA_EXENTO_BPS,
  TASA_IVA_FRONTERA_BPS,
  TASA_IVA_GENERAL_BPS,
  TASA_RETENCION_ISR_HONORARIOS_PM_BPS,
  TASA_RETENCION_ISR_RESICO_PM_BPS,
  TaxProvisionEngine,
  asignarReservaFiscalMultiDeposito,
  calcularIsrPorRegimen,
  conciliarAjusteTrimestralFiscal,
  desglosarIngresoConIva,
  estimarProvisionFiscal,
  integrarProvisionFiscalConVolatilidad,
} from './taxProvisionEngine';
export type {
  ApartadoDepositoFiscal,
  DesgloseIngresoFiscal,
  DetalleMesAjusteTrimestral,
  DistribucionSubcuentaFiscal,
  EstadoAjusteTrimestral,
  IngresoEvaluadoFiscal,
  IngresoFiscalInput,
  ModoMontoIngresoFiscal,
  OpcionesDesgloseIngresoFiscal,
  PagoProvisionalMensualInput,
  ParametrosAsignacionSubcuentasFiscal,
  ParametrosCalculoIsr,
  ParametrosConciliacionTrimestral,
  ParametrosEstimacionProvisionFiscal,
  ParametrosIntegracionFiscalVolatilidad,
  QuarterKey,
  RegimenFiscalIngreso,
  ResultadoAjusteTrimestralFiscal,
  ResultadoAsignacionSubcuentasFiscal,
  ResultadoCalculoIsr,
  ResultadoIntegracionFiscalVolatilidad,
  ResultadoProvisionFiscal,
  SubcuentaReservaFiscalInput,
  TipoSubcuentaFiscal,
  TramoIsrProgresivo,
  TramoResico,
} from './taxProvisionEngine';
