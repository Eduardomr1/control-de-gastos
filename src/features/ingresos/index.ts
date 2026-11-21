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
