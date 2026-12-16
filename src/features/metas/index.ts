/**
 * Barrel del feature. Única puerta de salida: nada de `api/` ni `store/` sale
 * de aquí (Regla 4).
 */

export { MetasScreen } from './screens/MetasScreen';
export { limpiarMetas } from './api/metas.local';
export type { Meta } from './types';
export {
  calcularAporteMensualRequerido,
  calcularHitosAhorro,
  calcularVelocidadRecuperacion,
  optimizarDistribucionExcedente,
} from './savingsGoalEngine';
export type {
  PrioridadMeta,
  ParametrosCalculoMeta,
  ProyeccionMetaAhorro,
  HitoAhorro,
  ParametrosRecuperacionMeta,
  ResultadoRecuperacion,
  ItemMetaParaAsignacion,
  AsignacionMeta,
  PlanDistribucionMetas,
} from './savingsGoalEngine';
export {
  SavingsSweepEngine,
  anualizarFlujoBarridoCents,
  calcularAhorroPorRedondeo,
  construirPoolBarridoCero,
  ejecutarBarridoAhorro,
  extraerAhorroRedirigidoDeAuditoria,
  simularBarridoMultiPeriodo,
} from './savingsSweepEngine';
export type {
  AsignacionBarridoMeta,
  DesgloseAhorroRedirigidoPorTipo,
  DetalleRedondeoTransaccion,
  EstrategiaBarridoMetas,
  FlujoLibrePeriodoInput,
  GastoRedondeoInput,
  MetaBarridoInput,
  OpcionesExtraccionAuditoria,
  ParametrosBarridoAhorro,
  ParametrosPoolBarridoCero,
  ParametrosRedondeoBarrido,
  ParametrosSimulacionMultiPeriodo,
  PoolBarridoCero,
  ResultadoAhorroRedirigido,
  ResultadoBarridoAhorro,
  ResultadoBarridoRedondeo,
  SimulacionBarridoMultiPeriodo,
  SnapshotMesBarrido,
} from './savingsSweepEngine';
export {
  EmergencyStressEngine,
  calcularRunwayExacto,
  clasificarGastosEstres,
  generarEscenariosEstresEstandar,
  simularEscenarioEstres,
  simularEstresFinanciero,
} from './emergencyStressEngine';
export type {
  ClasificacionGastoEstres,
  DesgloseGastosEstres,
  EscenarioEstresInput,
  NivelResilienciaFinanciera,
  ParametrosSimulacionEstres,
  PartidaGastoEstres,
  PartidaGastoEstresNormalizada,
  PerfilEstabilidadEstres,
  RecomendacionFondoEstres,
  ResultadoEscenarioEstres,
  ResultadoRunwayExacto,
  ResultadoTrayectoriaEstres,
  SimulacionEstresCompleto,
  SnapshotMesEstres,
  TipoEscenarioEstres,
} from './emergencyStressEngine';
