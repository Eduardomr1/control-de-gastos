/**
 * Barrel del feature. Única puerta de salida: nada de `api/` ni `store/` sale
 * de aquí (Regla 4).
 */

export { RecurrentesScreen } from './screens/RecurrentesScreen';
export { useRecurrentes, useArranqueDeRecurrentes } from './hooks/useRecurrentes';
export { limpiarRecurrentes } from './api/recurrentes.local';
export { validarEntradaRecurrente } from './validacion';
export type { Frecuencia, Recurrente } from './types';
export {
  SubscriptionAuditEngine,
  UMBRALES_AUDITORIA_DEFAULT,
  anualizarMontoSuscripcionCents,
  auditarSuscripcionesYFugas,
  calcularRoiAnualAhorro,
  detectarMicroFugas,
  detectarPriceCreep,
  detectarSuscripcionesDuplicadas,
  detectarSuscripcionesZombi,
  normalizarNombreComercio,
} from './subscriptionAuditEngine';
export type {
  AccionAuditoriaSuscripcion,
  AlertaPriceCreep,
  GastoAuditoriaInput,
  GrupoSuscripcionesDuplicadas,
  HallazgoAuditoriaSuscripcion,
  MicroFugaDetectada,
  ParametrosAuditoriaSuscripciones,
  RazonSuscripcionZombi,
  ReporteAuditoriaSuscripciones,
  ResumenRoiAnualAuditoria,
  SenalUsoSuscripcion,
  SeveridadHallazgo,
  SuscripcionNormalizada,
  SuscripcionZombiDetectada,
  TipoDuplicadoSuscripcion,
  TipoHallazgoSuscripcion,
  UmbralesAuditoriaSuscripciones,
} from './subscriptionAuditEngine';
