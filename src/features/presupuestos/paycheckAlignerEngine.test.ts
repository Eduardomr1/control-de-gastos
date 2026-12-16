/**
 * Pruebas unitarias y de integración para el sincronizador de facturas con el
 * calendario de nómina (`PaycheckAlignerEngine`) y su integración con
 * `EmergencyStressEngine` (`@/features/metas`).
 */

jest.mock('@/features/metas/screens/MetasScreen', () => ({
  MetasScreen: () => null,
}));
jest.mock('@/features/metas/api/metas.local', () => ({
  limpiarMetas: jest.fn(),
}));
jest.mock('./screens/PresupuestosScreen', () => ({
  PresupuestosScreen: () => null,
}));
jest.mock('./components/ResumenDePresupuestos', () => ({
  ResumenDePresupuestos: () => null,
}));
jest.mock('./hooks/usePresupuestos', () => ({
  usePresupuestos: jest.fn(),
}));
jest.mock('./api/presupuestos.local', () => ({
  limpiarPresupuestos: jest.fn(),
}));

import { EmergencyStressEngine, type PartidaGastoEstres } from '@/features/metas';
import { DateError } from '@/shared/lib/date';
import { MoneyError, sumCents } from '@/shared/lib/money';

import {
  PaycheckAlignerEngine,
  alinearFacturasConNomina,
  calcularPuntajeLiquidez,
  construirLineaTiempoLiquidez,
  generarCalendarioPagos,
  planificarParcialidades,
} from './index';

describe('PaycheckAlignerEngine', () => {
  describe('generarCalendarioPagos', () => {
    it('genera fechas reales para nóminas quincenal, catorcenal, semanal y mensual (incluyendo febrero y bisiestos)', () => {
      const quincenal = generarCalendarioPagos('2026-12', [
        {
          id: 'nom-1',
          nombre: 'Nómina Principal',
          montoPorPagoCents: 1_500_000,
          frecuencia: 'quincenal',
          diaPago: 15,
        },
      ]);
      expect(quincenal.map((o) => o.dia)).toEqual([15, 31]);

      const quincenalFeb = generarCalendarioPagos('2026-02', [
        {
          id: 'nom-feb',
          nombre: 'Quincena Febrero',
          montoPorPagoCents: 1_500_000,
          frecuencia: 'quincenal',
          diaPago: 15,
        },
      ]);
      expect(quincenalFeb.map((o) => o.dia)).toEqual([15, 28]);

      const mensualBisiesto = generarCalendarioPagos('2028-02', [
        {
          id: 'nom-mens',
          nombre: 'Mensual Fin Mes',
          montoPorPagoCents: 3_000_000,
          frecuencia: 'mensual',
          diaPago: 31,
        },
      ]);
      expect(mensualBisiesto.map((o) => o.dia)).toEqual([29]);

      const catorcenal = generarCalendarioPagos('2026-12', [
        {
          id: 'nom-cat',
          nombre: 'Catorcena',
          montoPorPagoCents: 1_000_000,
          frecuencia: 'catorcenal',
          diaPago: 1,
        },
      ]);
      expect(catorcenal.map((o) => o.dia)).toEqual([1, 15, 29]);

      const semanal = generarCalendarioPagos('2026-11', [
        {
          id: 'nom-sem',
          nombre: 'Semana',
          montoPorPagoCents: 500_000,
          frecuencia: 'semanal',
          diaPago: 4,
        },
      ]);
      expect(semanal.map((o) => o.dia)).toEqual([4, 11, 18, 25]);
    });

    it('rechaza MonthKey inválido, ingresos duplicados, montos negativos o día fuera de frecuencia', () => {
      expect(() => generarCalendarioPagos('2026-13', [])).toThrow(DateError);

      expect(() =>
        generarCalendarioPagos('2026-12', [
          { id: 'dup', nombre: 'A', montoPorPagoCents: 100_000, frecuencia: 'mensual', diaPago: 1 },
          { id: 'dup', nombre: 'B', montoPorPagoCents: 100_000, frecuencia: 'mensual', diaPago: 15 },
        ]),
      ).toThrow(MoneyError);

      expect(() =>
        generarCalendarioPagos('2026-12', [
          { id: 'neg', nombre: 'Neg', montoPorPagoCents: -100, frecuencia: 'mensual', diaPago: 1 },
        ]),
      ).toThrow(MoneyError);

      expect(() =>
        generarCalendarioPagos('2026-12', [
          { id: 'bad-sem', nombre: 'Sem', montoPorPagoCents: 100_000, frecuencia: 'semanal', diaPago: 8 },
        ]),
      ).toThrow(MoneyError);

      expect(() =>
        generarCalendarioPagos('2026-12', [
          { id: 'bad-qui', nombre: 'Qui', montoPorPagoCents: 100_000, frecuencia: 'quincenal', diaPago: 16 },
        ]),
      ).toThrow(MoneyError);
    });
  });

  describe('construirLineaTiempoLiquidez y planificarParcialidades', () => {
    it('acredita ingresos antes de egresos del mismo día y mide exactamente el valle negativo intra-mes', () => {
      const linea = construirLineaTiempoLiquidez({
        diasMes: 30,
        saldoInicialCents: 100_000, // $1,000
        ingresos: [
          { dia: 1, montoCents: 1_000_000 }, // $10,000
          { dia: 15, montoCents: 1_000_000 }, // $10,000
        ],
        egresos: [
          { dia: 1, montoCents: 900_000 }, // saldo fin día 1 = 200,000
          { dia: 5, montoCents: 600_000 }, // saldo fin día 5 = -400,000 (valle!)
          { dia: 20, montoCents: 200_000 }, // saldo fin día 20 = 400,000
        ],
      });

      expect(linea.ingresosTotalesCents).toBe(2_000_000);
      expect(linea.egresosTotalesCents).toBe(1_700_000);
      expect(linea.saldoFinalCents).toBe(400_000);
      expect(linea.saldoMinimoCents).toBe(-400_000);
      expect(linea.diaSaldoMinimo).toBe(5);
      expect(linea.deficitIntraMesCents).toBe(400_000);
      expect(linea.diasEnNegativo).toBe(10); // días 5..14 inclusive
    });

    it('reparte parcialidades indivisibles al centavo tanto equitativo como ponderado por pesos', () => {
      const equitativo = planificarParcialidades(10_001, [1, 15, 29]);
      expect(equitativo).toEqual([
        { numero: 1, dia: 1, montoCents: 3_334 },
        { numero: 2, dia: 15, montoCents: 3_334 },
        { numero: 3, dia: 29, montoCents: 3_333 },
      ]);
      expect(sumCents(equitativo.map((p) => p.montoCents))).toBe(10_001);

      const ponderado = planificarParcialidades(10_001, [1, 15], [3, 1]);
      expect(ponderado).toEqual([
        { numero: 1, dia: 1, montoCents: 7_501 },
        { numero: 2, dia: 15, montoCents: 2_500 },
      ]);
      expect(sumCents(ponderado.map((p) => p.montoCents))).toBe(10_001);

      expect(() => planificarParcialidades(0, [1, 15])).toThrow(MoneyError);
      expect(() => planificarParcialidades(100, [15, 1])).toThrow(MoneyError);
      expect(() => planificarParcialidades(2, [1, 10, 20])).toThrow(MoneyError);
      expect(() => planificarParcialidades(1_000, [1, 15], [1])).toThrow(MoneyError);
    });
  });

  describe('alinearFacturasConNomina y puntaje de liquidez', () => {
    it('elimina un valle negativo intra-mes en nómina quincenal reprogramando facturas flexibles a la segunda quincena', () => {
      // Ingresos: $15,000 día 1 + $15,000 día 16 = $30,000/mes
      // Facturas: $22,000/mes -> sobran $8,000 al mes, pero $18,000 vencían antes del día 16 (-$3,000 valle!)
      const resultado = PaycheckAlignerEngine.alinear({
        mes: '2026-12',
        saldoInicialCents: 0,
        ingresos: [
          {
            id: 'nom-q',
            nombre: 'Quincena',
            montoPorPagoCents: 1_500_000,
            frecuencia: 'quincenal',
            diaPago: 1, // días 1 y 16
          },
        ],
        facturas: [
          {
            id: 'renta',
            nombre: 'Renta',
            montoCents: 1_100_000, // $11,000 fija día 2
            diaVencimiento: 2,
            prioridad: 'critica',
          },
          {
            id: 'tarjeta',
            nombre: 'Tarjeta de crédito (corte negociable)',
            montoCents: 500_000, // $5,000 vence día 8, flex hasta día 20
            diaVencimiento: 8,
            diasFlexAntes: 2,
            diasFlexDespues: 12,
            prioridad: 'normal',
          },
          {
            id: 'seguro',
            nombre: 'Seguro auto',
            montoCents: 200_000, // $2,000 vence día 10, flex hasta día 20
            diaVencimiento: 10,
            diasFlexDespues: 10,
            prioridad: 'flexible',
          },
          {
            id: 'despensa',
            nombre: 'Despensa segunda mitad',
            montoCents: 400_000, // $4,000 vence día 20
            diaVencimiento: 20,
            diasFlexAntes: 4,
            diasFlexDespues: 5,
          },
        ],
      });

      expect(resultado.ingresoTotalMesCents).toBe(3_000_000);
      expect(resultado.egresoTotalMesCents).toBe(2_200_000);
      expect(resultado.excedenteMesCents).toBe(800_000);

      // Original tenía valle de -$3,000 ($300,000 cents) entre días 8 y 15
      expect(resultado.deficitIntraMesOriginalCents).toBe(300_000);
      expect(resultado.deficitIntraMesOptimizadoCents).toBe(0);
      expect(resultado.reduccionDeficitCents).toBe(300_000);
      expect(resultado.valleEliminado).toBe(true);
      expect(resultado.facturasMovidasCount).toBeGreaterThanOrEqual(1);
      expect(resultado.lineaTiempoOptimizada.diasEnNegativo).toBe(0);

      const tarjeta = resultado.asignaciones.find((a) => a.facturaId === 'tarjeta')!;
      expect(tarjeta.diaPagoAsignado).toBeGreaterThanOrEqual(16);
      expect(tarjeta.alineadaANomina).toBe(true);
      expect(tarjeta.pagoAsociadoId).toBe('nom-q#2');
      expect(resultado.puntajeLiquidez.puntajeBps).toBeGreaterThanOrEqual(5_000);
      expect(['estable', 'holgada']).toContain(resultado.puntajeLiquidez.nivel);
    });

    it('activa el planificador de parcialidades con holgura desigual cuando mover fechas no basta', () => {
      // Nómina catorcenal días 5 y 19 ($10,000 c/u).
      // Luz fija día 5 = $6,000 (deja solo $4,000 en la ventana 5..18).
      // Renta vence día 1 con flex hasta día 5 ($10,000, maxParcialidades = 2):
      // Split equitativo ($5,000 + $5,000) aún dejaría -$1,000; split por capacidad ($4,000 + $6,000) logra déficit 0!
      const conParcialidades = alinearFacturasConNomina({
        mes: '2026-12',
        saldoInicialCents: 0,
        ingresos: [
          {
            id: 'cat',
            nombre: 'Catorcena',
            montoPorPagoCents: 1_000_000,
            frecuencia: 'catorcenal',
            diaPago: 5, // días 5 y 19
          },
        ],
        facturas: [
          {
            id: 'luz',
            nombre: 'Servicios fijos',
            montoCents: 600_000,
            diaVencimiento: 5,
            prioridad: 'critica',
          },
          {
            id: 'renta-div',
            nombre: 'Renta fraccionable',
            montoCents: 1_000_000,
            diaVencimiento: 1,
            diasFlexDespues: 4, // solo hasta día 5
            maxParcialidades: 2,
            prioridad: 'critica',
          },
        ],
      });

      expect(conParcialidades.deficitIntraMesOriginalCents).toBe(1_000_000);
      expect(conParcialidades.deficitIntraMesOptimizadoCents).toBe(0);
      expect(conParcialidades.valleEliminado).toBe(true);
      expect(conParcialidades.facturasFraccionadasCount).toBe(1);

      const rentaAsig = conParcialidades.asignaciones.find(
        (a) => a.facturaId === 'renta-div',
      )!;
      expect(rentaAsig.fraccionada).toBe(true);
      expect(rentaAsig.parcialidades).toEqual([
        { numero: 1, dia: 5, montoCents: 400_000 },
        { numero: 2, dia: 19, montoCents: 600_000 },
      ]);
      expect(sumCents(rentaAsig.parcialidades.map((p) => p.montoCents))).toBe(1_000_000);

      // Si se deshabilita fraccionamiento, persiste el déficit residual de $6,000
      const sinParcialidades = alinearFacturasConNomina({
        mes: '2026-12',
        saldoInicialCents: 0,
        permitirFraccionamiento: false,
        ingresos: [
          {
            id: 'cat',
            nombre: 'Catorcena',
            montoPorPagoCents: 1_000_000,
            frecuencia: 'catorcenal',
            diaPago: 5,
          },
        ],
        facturas: [
          { id: 'luz', nombre: 'Servicios', montoCents: 600_000, diaVencimiento: 5 },
          {
            id: 'renta-div',
            nombre: 'Renta',
            montoCents: 1_000_000,
            diaVencimiento: 1,
            diasFlexDespues: 4,
            maxParcialidades: 2,
          },
        ],
      });
      expect(sinParcialidades.deficitIntraMesOptimizadoCents).toBe(600_000);
      expect(sinParcialidades.facturasFraccionadasCount).toBe(0);
    });

    it('soporta esquema semanal y compara puntaje de liquidez crítica frente a holgada', () => {
      const semanal = alinearFacturasConNomina({
        mes: '2026-11',
        saldoInicialCents: 200_000,
        ingresos: [
          {
            id: 'sem',
            nombre: 'Pago semanal',
            montoPorPagoCents: 500_000,
            frecuencia: 'semanal',
            diaPago: 2, // 2, 9, 16, 23, 30 -> $25,000 en noviembre
          },
        ],
        facturas: [
          {
            id: 'f1',
            nombre: 'Pago grande',
            montoCents: 900_000,
            diaVencimiento: 3,
            diasFlexDespues: 20,
            maxParcialidades: 3,
          },
          {
            id: 'f2',
            nombre: 'Internet',
            montoCents: 100_000,
            diaVencimiento: 2,
            diasFlexDespues: 7,
          },
        ],
      });

      expect(semanal.calendarioPagos.map((p) => p.dia)).toEqual([2, 9, 16, 23, 30]);
      expect(semanal.deficitIntraMesOriginalCents).toBe(300_000);
      expect(semanal.deficitIntraMesOptimizadoCents).toBe(0);
      expect(semanal.valleEliminado).toBe(true);

      const puntajeOriginal = calcularPuntajeLiquidez(semanal.lineaTiempoOriginal);
      const puntajeOptimizado = calcularPuntajeLiquidez(semanal.lineaTiempoOptimizada);
      expect(puntajeOriginal.componenteValleBps).toBe(0);
      expect(puntajeOptimizado.puntajeBps).toBeGreaterThan(puntajeOriginal.puntajeBps);

      // Línea con saldo mínimo cero y colchón cero -> componenteValleBps = 10_000
      const bordeCero = construirLineaTiempoLiquidez({
        diasMes: 30,
        saldoInicialCents: 0,
        ingresos: [{ dia: 1, montoCents: 100_000 }],
        egresos: [{ dia: 1, montoCents: 100_000 }],
      });
      const puntajeBorde = calcularPuntajeLiquidez(bordeCero, 0);
      expect(puntajeBorde.componenteValleBps).toBe(10_000);
    });
  });

  describe('integración con EmergencyStressEngine', () => {
    it('alimenta el estrés de emergencia con el excedente real liberado tras eliminar valles de nómina', () => {
      // 1. Alinear nómina quincenal ($20,000 x 2 = $40,000/mes) contra $30,000 de gastos mensuales:
      //    $22,000 vencen antes de la 2da quincena -> valle original de -$2,000;
      //    al alinear facturas flexibles a la quincena 2, el valle desaparece y quedan $10,000/mes libres.
      const alineacion = PaycheckAlignerEngine.alinear({
        mes: '2026-12',
        saldoInicialCents: 0,
        ingresos: [
          {
            id: 'nom',
            nombre: 'Nómina Quincenal',
            montoPorPagoCents: 2_000_000, // $20,000 c/quincena
            frecuencia: 'quincenal',
            diaPago: 1, // días 1 y 16
          },
        ],
        facturas: [
          {
            id: 'renta',
            nombre: 'Renta',
            montoCents: 1_200_000,
            diaVencimiento: 1,
            prioridad: 'critica',
          },
          {
            id: 'despensa',
            nombre: 'Despensa y servicios',
            montoCents: 700_000,
            diaVencimiento: 3,
            diasFlexDespues: 15,
            prioridad: 'normal',
          },
          {
            id: 'ocio',
            nombre: 'Entretenimiento y salidas',
            montoCents: 300_000,
            diaVencimiento: 5,
            diasFlexDespues: 15,
            prioridad: 'flexible',
          },
          {
            id: 'colegiatura',
            nombre: 'Educación',
            montoCents: 500_000,
            diaVencimiento: 18,
            diasFlexAntes: 2,
          },
          {
            id: 'suscripciones',
            nombre: 'Suscripciones',
            montoCents: 300_000,
            diaVencimiento: 22,
          },
        ],
      });

      expect(alineacion.deficitIntraMesOriginalCents).toBe(200_000);
      expect(alineacion.valleEliminado).toBe(true);
      expect(alineacion.excedenteMesCents).toBe(1_000_000); // $10,000/mes para construir fondo

      // 2. Clasificar las mismas facturas en esenciales vs recortables para simular choques en EmergencyStressEngine
      const idsRecortables = new Set(['ocio', 'suscripciones']);
      const partidasEstres: PartidaGastoEstres[] = alineacion.asignaciones.map((a) => ({
        id: a.facturaId,
        nombre: a.nombre,
        montoMensualCents: a.montoCents,
        clasificacion: idsRecortables.has(a.facturaId) ? 'recortable' : 'esencial',
      }));

      // Si el usuario mantenía desalineada la nómina, habría necesitado reservar $2,000 de su
      // reserva líquida ($50,000) solo para cubrir el valle operativo intra-mes; alineado conserva 100% líquido.
      const reservaBrutaCents = 5_000_000;
      const reservaEfectivaDesalineada =
        reservaBrutaCents - alineacion.deficitIntraMesOriginalCents;
      const reservaEfectivaAlineada =
        reservaBrutaCents - alineacion.deficitIntraMesOptimizadoCents;

      const estresAlineado = EmergencyStressEngine.simular({
        reservaLiquidaActualCents: reservaEfectivaAlineada,
        ingresoMensualBaseCents: alineacion.ingresoTotalMesCents,
        partidasGasto: partidasEstres,
        aporteMensualParaFondoCents: alineacion.excedenteMesCents,
        perfilEstabilidad: 'fijo_asalariado', // 3 meses de esenciales = 3 * $24,000 = $72,000
      });

      const estresDesalineado = EmergencyStressEngine.simular({
        reservaLiquidaActualCents: reservaEfectivaDesalineada,
        ingresoMensualBaseCents: alineacion.ingresoTotalMesCents,
        partidasGasto: partidasEstres,
        aporteMensualParaFondoCents: alineacion.excedenteMesCents,
        perfilEstabilidad: 'fijo_asalariado',
      });

      // Esenciales: renta (1,200k) + despensa (700k) + colegiatura (500k) = 2,400,000/mes
      expect(estresAlineado.desgloseGastos.gastoEsencialMensualCents).toBe(2_400_000);
      // Fondo recomendado (3 meses esenciales) = 7,200,000; brecha = 7,200,000 - 5,000,000 = 2,200,000
      expect(estresAlineado.recomendacionFondo.brechaFondoEsencialCents).toBe(2_200_000);
      // Con excedente mensual real de 1,000,000 -> cierra brecha en ceil(2,200k / 1,000k) = 3 meses
      expect(estresAlineado.recomendacionFondo.mesesParaCerrarBrechaEsencial).toBe(3);

      // Alinear nómina preserva $2,000 adicionales de liquidez frente a la brecha de emergencia
      expect(estresAlineado.recomendacionFondo.brechaFondoEsencialCents).toBe(
        estresDesalineado.recomendacionFondo.brechaFondoEsencialCents -
          alineacion.reduccionDeficitCents,
      );
    });
  });
});
