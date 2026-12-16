/**
 * Pruebas unitarias exhaustivas para el simulador de estrés financiero y
 * brecha de fondo de emergencia (`EmergencyStressEngine`).
 */

import { MoneyError } from '@/shared/lib/money';

import {
  EmergencyStressEngine,
  calcularRunwayExacto,
  clasificarGastosEstres,
  generarEscenariosEstresEstandar,
  simularEscenarioEstres,
  simularEstresFinanciero,
  type PartidaGastoEstres,
} from './emergencyStressEngine';

const PARTIDAS_HOGAR_BASE: readonly PartidaGastoEstres[] = [
  {
    id: 'renta',
    nombre: 'Renta departamento',
    montoMensualCents: 1_200_000, // $12,000
    clasificacion: 'esencial',
    categoryId: 'hogar',
  },
  {
    id: 'despensa',
    nombre: 'Despensa básica',
    montoMensualCents: 500_000, // $5,000
    clasificacion: 'esencial',
    categoryId: 'comida',
  },
  {
    id: 'servicios',
    nombre: 'Luz, agua e internet',
    montoMensualCents: 200_000, // $2,000
    clasificacion: 'esencial',
    categoryId: 'servicios',
  },
  {
    id: 'restaurantes',
    nombre: 'Salidas y restaurantes',
    montoMensualCents: 400_000, // $4,000
    clasificacion: 'recortable',
    categoryId: 'ocio',
  },
  {
    id: 'streaming',
    nombre: 'Suscripciones entretenimiento',
    montoMensualCents: 100_000, // $1,000
    clasificacion: 'recortable',
    recorteMaxBps: 8_000, // 80% recortable -> $800 ahorro
    categoryId: 'entretenimiento',
  },
];

describe('EmergencyStressEngine', () => {
  describe('calcularRunwayExacto', () => {
    it('calcula días exactos (30 días/mes), meses enteros y meses en bps sin punto flotante', () => {
      const exacto = calcularRunwayExacto(300_000, 100_000);
      expect(exacto).toEqual({
        reservaEvaluadaCents: 300_000,
        burnNetoMensualCents: 100_000,
        runwayDias: 90,
        runwayMesesEnteros: 3,
        runwayMesesBps: 30_000,
        esAutosuficiente: false,
      });

      const fraccion = calcularRunwayExacto(150_000, 100_000);
      expect(fraccion.runwayDias).toBe(45);
      expect(fraccion.runwayMesesEnteros).toBe(1);
      expect(fraccion.runwayMesesBps).toBe(15_000);

      // 100_000 / 300_000 = 1/3 mes -> floor(10) días, halfUp(3_333.33) = 3_333 bps
      const tercio = calcularRunwayExacto(100_000, 300_000);
      expect(tercio.runwayDias).toBe(10);
      expect(tercio.runwayMesesEnteros).toBe(0);
      expect(tercio.runwayMesesBps).toBe(3_333);
    });

    it('maneja reserva en cero, déficit mensual cero (autosuficiente) y rechaza entradas inválidas', () => {
      const sinReserva = calcularRunwayExacto(0, 250_000);
      expect(sinReserva.runwayDias).toBe(0);
      expect(sinReserva.runwayMesesEnteros).toBe(0);
      expect(sinReserva.runwayMesesBps).toBe(0);
      expect(sinReserva.esAutosuficiente).toBe(false);

      const autosuficiente = calcularRunwayExacto(500_000, 0);
      expect(autosuficiente.runwayDias).toBeNull();
      expect(autosuficiente.runwayMesesEnteros).toBeNull();
      expect(autosuficiente.runwayMesesBps).toBeNull();
      expect(autosuficiente.esAutosuficiente).toBe(true);

      expect(() => calcularRunwayExacto(-1, 100_000)).toThrow(MoneyError);
      expect(() => calcularRunwayExacto(100_000, -50)).toThrow(MoneyError);
      expect(() => calcularRunwayExacto(100.5, 50_000)).toThrow(MoneyError);
    });
  });

  describe('clasificarGastosEstres', () => {
    it('separa gastos esenciales vs recortables, integra deuda mínima y ordena recortes prioritarios', () => {
      const desglose = clasificarGastosEstres(PARTIDAS_HOGAR_BASE, 100_000);

      // Esencial: 1,200k + 500k + 200k + 100k deuda = 2,000,000 ($20,000)
      // Recortable: 400k + 100k = 500,000 ($5,000)
      // Total: 2,500,000 ($25,000)
      expect(desglose.gastoEsencialMensualCents).toBe(2_000_000);
      expect(desglose.gastoRecortableMensualCents).toBe(500_000);
      expect(desglose.servicioDeudaMensualCents).toBe(100_000);
      expect(desglose.gastoTotalBaseMensualCents).toBe(2_500_000);

      // Ahorro austeridad: 400k (100% de restaurantes) + 80k (80% de streaming) = 480,000
      expect(desglose.ahorroMaximoAusteridadMensualCents).toBe(480_000);
      expect(desglose.gastoAusteridadMensualCents).toBe(2_020_000);
      expect(desglose.proporcionEsencialBps).toBe(8_000);
      expect(desglose.proporcionRecortableBps).toBe(2_000);
      expect(desglose.proporcionEsencialBps + desglose.proporcionRecortableBps).toBe(10_000);

      // Mayor recorte posible primero
      expect(desglose.partidasOrdenadas[0]?.id).toBe('restaurantes');
      expect(desglose.partidasOrdenadas[0]?.ahorroPosibleCents).toBe(400_000);
      expect(desglose.partidasOrdenadas[1]?.id).toBe('streaming');
      expect(desglose.partidasOrdenadas[1]?.gastoEnAusteridadCents).toBe(20_000);
    });

    it('permite presupuesto vacío y rechaza ids vacíos, duplicados o porcentajes fuera de rango', () => {
      const vacio = clasificarGastosEstres([]);
      expect(vacio.gastoTotalBaseMensualCents).toBe(0);
      expect(vacio.proporcionEsencialBps).toBe(0);
      expect(vacio.proporcionRecortableBps).toBe(0);

      expect(() =>
        clasificarGastosEstres([
          { id: ' ', nombre: 'Algo', montoMensualCents: 1_000, clasificacion: 'esencial' },
        ]),
      ).toThrow();

      expect(() =>
        clasificarGastosEstres([
          { id: 'dup', nombre: 'A', montoMensualCents: 1_000, clasificacion: 'esencial' },
          { id: 'dup', nombre: 'B', montoMensualCents: 2_000, clasificacion: 'recortable' },
        ]),
      ).toThrow(MoneyError);

      expect(() =>
        clasificarGastosEstres([
          {
            id: 'x',
            nombre: 'X',
            montoMensualCents: 1_000,
            clasificacion: 'recortable',
            recorteMaxBps: 10_001,
          },
        ]),
      ).toThrow(MoneyError);
    });
  });

  describe('simularEscenarioEstres', () => {
    it('demuestra cómo el modo austeridad evita agotamiento en despido temporal y cuantifica días ganados', () => {
      const desglose = clasificarGastosEstres(PARTIDAS_HOGAR_BASE);
      // Gasto base: 2,400,000 ($24,000); en austeridad: 1,920,000 ($19,200)
      // Reserva: 6,000,000 ($60,000) -> en despido 3 meses:
      // Sin austeridad quema 2,400k/mes -> mes 1: 3,600k, mes 2: 1,200k, mes 3: -1,200k (quiebra en día 75!)
      // Con austeridad quema 1,920k/mes -> mes 1: 4,080k, mes 2: 2,160k, mes 3: +240k (sobrevive!)
      const res = simularEscenarioEstres({
        reservaLiquidaActualCents: 6_000_000,
        ingresoMensualBaseCents: 3_500_000,
        desgloseGastos: desglose,
        horizonteMeses: 12,
        escenario: {
          id: 'despido-3m',
          nombre: 'Despido 3 meses',
          tipo: 'despido_total',
          reduccionIngresoBps: 10_000,
          duracionChoqueMeses: 3,
        },
      });

      expect(res.ahorroMensualAusteridadCents).toBe(480_000);
      expect(res.evitaAgotamientoPorAusteridad).toBe(true);

      expect(res.sinAusteridad.sobreviveChoqueCompleto).toBe(false);
      expect(res.sinAusteridad.mesAgotamiento).toBe(3);
      expect(res.sinAusteridad.runwaySimuladoDias).toBe(75);
      expect(res.sinAusteridad.runwaySimuladoMesesEnteros).toBe(2);
      expect(res.sinAusteridad.runwaySimuladoMesesBps).toBe(25_000); // 2.50 meses
      expect(res.sinAusteridad.deficitMaximoCents).toBe(1_200_000);

      expect(res.conAusteridad.sobreviveChoqueCompleto).toBe(true);
      expect(res.conAusteridad.mesAgotamiento).toBeNull();
      expect(res.conAusteridad.saldoMinimoCents).toBe(240_000);
      expect(res.conAusteridad.mesSaldoMinimo).toBe(3);
      expect(res.conAusteridad.deficitMaximoCents).toBe(0);
      expect(res.conAusteridad.runwayBajoChoqueContinuoDias).toBe(93); // floor(6_000_000 * 30 / 1_920_000)
      expect(res.diasGanadosContinuo).toBe(93 - 75);
    });

    it('modela caída parcial de ingresos, liquidación, seguro temporal y choque único inmediato', () => {
      const desglose = clasificarGastosEstres([
        { id: 'fijo', nombre: 'Fijo', montoMensualCents: 2_000_000, clasificacion: 'esencial' },
        { id: 'ocio', nombre: 'Ocio', montoMensualCents: 400_000, clasificacion: 'recortable' },
      ]);

      // Caída de ingresos 50% (ingreso base 3,000k -> 1,500k) + gasto médico extra 200k/mes
      // + seguro 300k por 2 meses + liquidación 500k + choque único 300k
      // Saldo post choque único: 1,000k + 500k - 300k = 1,200k
      const resConSeguro = simularEscenarioEstres({
        reservaLiquidaActualCents: 1_000_000,
        liquidacionInicialCents: 500_000,
        ingresoMensualBaseCents: 3_000_000,
        desgloseGastos: desglose,
        horizonteMeses: 6,
        escenario: {
          id: 'combinado',
          nombre: 'Caída + médico + seguro',
          tipo: 'combinado',
          reduccionIngresoBps: 5_000,
          duracionChoqueMeses: 4,
          choqueUnicoInicialCents: 300_000,
          gastoMensualExtraCents: 200_000,
          seguroDesempleoMensualCents: 300_000,
          mesesCoberturaSeguro: 2,
          tasaAusteridadAplicadaBps: 5_000, // recorta 50% de 400k = 200k
        },
      });

      expect(resConSeguro.ahorroMensualAusteridadCents).toBe(200_000);
      expect(resConSeguro.sinAusteridad.saldoInicialPostChoqueCents).toBe(1_200_000);
      // Mes 1 sin austeridad: ingreso 1,500k + 300k = 1,800k; gasto 2,400k + 200k = 2,600k -> flujo -800k -> saldo 400k
      // Mes 2 sin austeridad: flujo -800k -> saldo -400k (quiebra en mes 2, día 30 + floor(400*30/800) = 45)
      expect(resConSeguro.sinAusteridad.mesAgotamiento).toBe(2);
      expect(resConSeguro.sinAusteridad.runwaySimuladoDias).toBe(45);
      // En austeridad 50%: gasto mes choque = 2,200k + 200k = 2,400k -> flujo mes 1 y 2 = -600k
      // Mes 1: 600k, Mes 2: 0k (sobrevive!), Mes 3 (sin seguro): -900k -> quiebra en día 60!
      expect(resConSeguro.conAusteridad.mesAgotamiento).toBe(3);
      expect(resConSeguro.conAusteridad.runwaySimuladoDias).toBe(60);
      expect(resConSeguro.diasGanadosSimulado).toBe(15);

      // Choque único inicial que supera toda la liquidez -> quiebra en mes 0, día 0
      // Con ingreso 2,500k >= gasto 2,400k (+100k/mes), el valle máximo es exactamente el choque inicial (-300k)
      const quiebraInmediata = simularEscenarioEstres({
        reservaLiquidaActualCents: 200_000,
        ingresoMensualBaseCents: 2_500_000,
        desgloseGastos: desglose,
        escenario: {
          id: 'catastrofe',
          nombre: 'Choque único inmediato',
          tipo: 'choque_imprevisto',
          reduccionIngresoBps: 0,
          duracionChoqueMeses: 2,
          choqueUnicoInicialCents: 500_000,
        },
      });
      expect(quiebraInmediata.sinAusteridad.mesAgotamiento).toBe(0);
      expect(quiebraInmediata.sinAusteridad.mesSaldoMinimo).toBe(0);
      expect(quiebraInmediata.sinAusteridad.runwaySimuladoDias).toBe(0);
      expect(quiebraInmediata.sinAusteridad.saldoInicialPostChoqueCents).toBe(-300_000);
      expect(quiebraInmediata.sinAusteridad.deficitMaximoCents).toBe(300_000);
    });
  });

  describe('simularEstresFinanciero (batería completa y brecha de fondo)', () => {
    it('calcula fondo recomendado ajustado por perfil/dependientes, brecha en centavos e índice de resiliencia', () => {
      const sim = EmergencyStressEngine.simular({
        reservaLiquidaActualCents: 3_000_000, // $30,000
        ingresoMensualBaseCents: 4_000_000, // $40,000
        partidasGasto: PARTIDAS_HOGAR_BASE,
        pagoMinimoDeudasMensualCents: 100_000, // esencial total = $20,000/mes; total = $25,000/mes
        perfilEstabilidad: 'variable_comisiones', // +2 meses
        tieneDependientes: true, // +2 meses -> total 3 + 2 + 2 = 7 meses
        aporteMensualParaFondoCents: 500_000,
        choqueImprevistoReferenciaCents: 500_000,
      });

      expect(sim.resultadosPorEscenario).toHaveLength(4);
      expect(sim.recomendacionFondo.mesesObjetivoTotal).toBe(7);
      // Fondo esencial = 7 * 2,000,000 = 14,000,000; brecha = 11,000,000
      expect(sim.recomendacionFondo.fondoRecomendadoEsencialCents).toBe(14_000_000);
      expect(sim.recomendacionFondo.fondoRecomendadoTotalCents).toBe(17_500_000);
      expect(sim.recomendacionFondo.brechaFondoEsencialCents).toBe(11_000_000);
      expect(sim.recomendacionFondo.brechaFondoTotalCents).toBe(14_500_000);
      // Cobertura = 3M / 14M = 2142.85 bps -> 2143 bps
      expect(sim.recomendacionFondo.coberturaEsencialBps).toBe(2_143);
      // 11,000,000 / 500,000 = 22 meses
      expect(sim.recomendacionFondo.mesesParaCerrarBrechaEsencial).toBe(22);
      expect(sim.recomendacionFondo.aporteMensualSugerido12MesesCents).toBe(916_667);
      expect(sim.peorEscenarioId).toBe('despido_prolongado_6m');
      expect(sim.recortesPrioritarios.map((p) => p.id)).toEqual([
        'restaurantes',
        'streaming',
      ]);
      expect(sim.indiceResilienciaBps).toBeGreaterThanOrEqual(0);
      expect(sim.indiceResilienciaBps).toBeLessThanOrEqual(10_000);
    });

    it('soporta montos directos, perfil freelance y reporta nivel blindado sin brecha', () => {
      const blindado = simularEstresFinanciero({
        reservaLiquidaActualCents: 20_000_000, // $200,000
        ingresoMensualBaseCents: 3_000_000,
        gastoEsencialMensualDirectoCents: 1_500_000,
        gastoRecortableMensualDirectoCents: 500_000,
        perfilEstabilidad: 'freelance_independiente', // +3 meses -> 6 meses total -> 9,000,000
        choqueImprevistoReferenciaCents: 300_000,
      });

      expect(blindado.recomendacionFondo.mesesObjetivoTotal).toBe(6);
      expect(blindado.recomendacionFondo.brechaFondoEsencialCents).toBe(0);
      expect(blindado.recomendacionFondo.brechaFondoTotalCents).toBe(0);
      expect(blindado.recomendacionFondo.coberturaEsencialBps).toBe(10_000);
      expect(blindado.recomendacionFondo.coberturaRealEsencialBps).toBe(22_222);
      expect(blindado.recomendacionFondo.mesesParaCerrarBrechaEsencial).toBe(0);
      expect(blindado.recomendacionFondo.aporteMensualSugerido12MesesCents).toBe(0);
      expect(blindado.nivelResiliencia).toBe('blindado');
      expect(blindado.indiceResilienciaBps).toBe(10_000);
    });

    it('valida errores de parámetros incompatibles, horizontes inválidos y escenarios duplicados', () => {
      expect(generarEscenariosEstresEstandar()).toHaveLength(4);

      expect(() =>
        simularEstresFinanciero({
          reservaLiquidaActualCents: 100_000,
          ingresoMensualBaseCents: 100_000,
          partidasGasto: [],
          gastoEsencialMensualDirectoCents: 50_000,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        simularEstresFinanciero({
          reservaLiquidaActualCents: 100_000,
          ingresoMensualBaseCents: 100_000,
          mesesBaseObjetivo: 25,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        simularEstresFinanciero({
          reservaLiquidaActualCents: 100_000,
          ingresoMensualBaseCents: 100_000,
          horizonteMeses: 0,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        simularEstresFinanciero({
          reservaLiquidaActualCents: 100_000,
          ingresoMensualBaseCents: 100_000,
          escenarios: [
            {
              id: 'dup',
              nombre: 'Escenario 1',
              tipo: 'despido_total',
              reduccionIngresoBps: 10_000,
            },
            {
              id: 'dup',
              nombre: 'Escenario 2',
              tipo: 'caida_ingresos',
              reduccionIngresoBps: 5_000,
            },
          ],
        }),
      ).toThrow(MoneyError);
    });
  });
});
