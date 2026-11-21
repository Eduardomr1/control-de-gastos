/**
 * Pruebas unitarias para el motor de volatilidad de ingresos, media móvil
 * ponderada, desglose recurrente vs variable y cálculo de colchón freelance.
 */

import { DateError } from '@/shared/lib/date';
import { MoneyError } from '@/shared/lib/money';

import {
  analizarVolatilidadIngresos,
  calcularCoeficienteVariacionBps,
  calcularMediaMovilPonderadaCents,
  type IngresoVolatilidadInput,
} from './incomeVolatilityEngine';
import type { Income } from './types';

function crearIngreso(
  overrides: Partial<Income> & { amountCents: number; occurredAt: string },
): Income {
  return {
    id: `inc-${overrides.occurredAt}-${overrides.amountCents}`,
    currency: 'MXN',
    fuente: 'Sueldo',
    syncState: 'synced',
    updatedAt: overrides.occurredAt,
    ...overrides,
  };
}

describe('incomeVolatilityEngine', () => {
  describe('calcularMediaMovilPonderadaCents', () => {
    it('devuelve cero y pesos vacíos cuando no hay valores', () => {
      expect(calcularMediaMovilPonderadaCents([])).toEqual({
        promedioPonderadoCents: 0,
        pesos: [],
      });
    });

    it('calcula media móvil ponderada lineal con redondeo half-up exacto', () => {
      // Valores: [10_000, 20_000, 30_000], pesos [1, 2, 3]
      // Suma ponderada: 10_000 + 40_000 + 90_000 = 140_000 / 6 = 23_333.33... -> 23_333
      const res = calcularMediaMovilPonderadaCents([10_000, 20_000, 30_000], 'lineal');
      expect(res.pesos).toEqual([1, 2, 3]);
      expect(res.promedioPonderadoCents).toBe(23_333);

      // Empate exacto .5 sube: [1, 2] pesos [1, 2] -> (1 + 4)/3 = 1.66 -> 2; [1, 4] pesos [1, 1] -> 5/2 = 2.5 -> 3
      expect(calcularMediaMovilPonderadaCents([1, 4], 'uniforme')).toEqual({
        promedioPonderadoCents: 3,
        pesos: [1, 1],
      });
    });

    it('soporta ponderación exponencial y acota exponentes en series largas', () => {
      // [100_000, 200_000, 400_000] con pesos [1, 2, 4] -> (100k + 400k + 1600k)/7 = 300_000
      const exp = calcularMediaMovilPonderadaCents(
        [100_000, 200_000, 400_000],
        'exponencial',
      );
      expect(exp.pesos).toEqual([1, 2, 4]);
      expect(exp.promedioPonderadoCents).toBe(300_000);

      const serieLarga = Array.from({ length: 25 }, () => 50_000);
      const larga = calcularMediaMovilPonderadaCents(serieLarga, 'exponencial');
      expect(larga.pesos[20]).toBe(2 ** 20);
      expect(larga.pesos[24]).toBe(2 ** 20);
      expect(larga.promedioPonderadoCents).toBe(50_000);
    });

    it('rechaza montos negativos o no enteros con MoneyError', () => {
      expect(() => calcularMediaMovilPonderadaCents([-100])).toThrow(MoneyError);
      expect(() => calcularMediaMovilPonderadaCents([100.5])).toThrow(MoneyError);
    });
  });

  describe('calcularCoeficienteVariacionBps', () => {
    it('maneja arreglo vacío y serie en ceros sin NaN', () => {
      expect(calcularCoeficienteVariacionBps([])).toEqual({
        promedioCents: 0,
        desviacionEstandarCents: 0,
        cvBps: 0,
        coeficienteEstabilidadBps: 0,
      });

      expect(calcularCoeficienteVariacionBps([0, 0, 0])).toEqual({
        promedioCents: 0,
        desviacionEstandarCents: 0,
        cvBps: 0,
        coeficienteEstabilidadBps: 0,
      });
    });

    it('reporta estabilidad perfecta (10000 bps) cuando todos los meses son idénticos', () => {
      expect(calcularCoeficienteVariacionBps([2_500_000, 2_500_000, 2_500_000])).toEqual({
        promedioCents: 2_500_000,
        desviacionEstandarCents: 0,
        cvBps: 0,
        coeficienteEstabilidadBps: 10_000,
      });
    });

    it('calcula desviación estándar y CV en bps con raíz entera BigInt exacta', () => {
      // [90_000, 100_000, 110_000]: media=100_000, var=(1e8 + 0 + 1e8)/3, sigma=8164.9658 -> 8165, cv=816.496 -> 816 bps
      const res = calcularCoeficienteVariacionBps([90_000, 100_000, 110_000]);
      expect(res.promedioCents).toBe(100_000);
      expect(res.desviacionEstandarCents).toBe(8_165);
      expect(res.cvBps).toBe(816);
      expect(res.coeficienteEstabilidadBps).toBe(9_184);
    });

    it('acota coeficienteEstabilidadBps a 0 cuando el CV supera el 100%', () => {
      const alternado = calcularCoeficienteVariacionBps([0, 200_000, 0, 200_000]);
      expect(alternado.cvBps).toBe(10_000);
      expect(alternado.coeficienteEstabilidadBps).toBe(0);

      const extremo = calcularCoeficienteVariacionBps([0, 0, 0, 400_000]);
      expect(extremo.cvBps).toBe(17_321);
      expect(extremo.coeficienteEstabilidadBps).toBe(0);
    });

    it('mantiene exactitud con BigInt en montos muy grandes sin desbordamiento', () => {
      const grande = 50_000_000_000_000;
      const res = calcularCoeficienteVariacionBps([grande, grande * 2, grande * 3]);
      expect(res.promedioCents).toBe(grande * 2);
      // sigma = grande * sqrt(2/3), CV = sqrt(1/6) = 4082.48 bps -> 4082 bps
      expect(res.cvBps).toBe(4_082);
    });

    it('rechaza valores negativos o decimales', () => {
      expect(() => calcularCoeficienteVariacionBps([-1])).toThrow(MoneyError);
      expect(() => calcularCoeficienteVariacionBps([12.34])).toThrow(MoneyError);
    });
  });

  describe('analizarVolatilidadIngresos', () => {
    it('devuelve diagnóstico sin_datos y dimensiona colchón cuando hay gasto esencial', () => {
      const res = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({
            amountCents: 1_500_000,
            occurredAt: '2026-09-10T10:00:00-07:00',
            deletedAt: '2026-09-12T10:00:00-07:00',
          }),
        ],
        gastoEsencialMensualCents: 1_200_000,
        reservaActualCents: 2_000_000,
        dependientes: 1,
      });

      expect(res.mesesAnalizados).toBe(0);
      expect(res.clasificacionVolatilidad).toBe('sin_datos');
      expect(res.confianzaMuestra).toBe('insuficiente');
      expect(res.totalIngresosCents).toBe(0);
      expect(res.tendenciaMensualBps).toBeNull();
      // sin_datos = 6 meses base + 1 dependiente = 7 meses * 1_200_000 = 8_400_000
      expect(res.recomendacionColchon.mesesReservaRecomendados).toBe(7);
      expect(res.recomendacionColchon.colchonSeguridadRecomendadoCents).toBe(8_400_000);
      expect(res.recomendacionColchon.brechaColchonCents).toBe(6_400_000);
      // 2_000_000 / 8_400_000 = 2380.95 bps -> 2381 bps
      expect(res.recomendacionColchon.coberturaColchonBps).toBe(2_381);
      expect(res.recomendacionColchon.aporteSuavizadorMensualCents).toBe(533_334);

      const vacioSinGasto = analizarVolatilidadIngresos({ ingresos: [] });
      expect(vacioSinGasto.recomendacionColchon.colchonSeguridadRecomendadoCents).toBe(0);
      expect(vacioSinGasto.recomendacionColchon.coberturaColchonBps).toBe(10_000);
      expect(vacioSinGasto.recomendacionColchon.aporteSuavizadorMensualCents).toBe(0);
    });

    it('evalúa ingreso salarial estable con 100% recurrente y 3 meses de reserva base', () => {
      const ingresos: readonly Income[] = [
        crearIngreso({ amountCents: 2_000_000, fuente: 'Sueldo', occurredAt: '2026-06-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_000_000, fuente: 'Nómina', occurredAt: '2026-07-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_000_000, fuente: 'Sueldo', occurredAt: '2026-08-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_000_000, fuente: 'Sueldo', occurredAt: '2026-09-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_000_000, fuente: 'Sueldo', occurredAt: '2026-10-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_000_000, fuente: 'Sueldo', occurredAt: '2026-11-15T10:00:00-07:00' }),
      ];

      const res = analizarVolatilidadIngresos({
        ingresos,
        gastoEsencialMensualCents: 1_400_000,
        reservaActualCents: 4_500_000,
      });

      expect(res.mesesAnalizados).toBe(6);
      expect(res.mesesConIngreso).toBe(6);
      expect(res.confianzaMuestra).toBe('solida');
      expect(res.clasificacionVolatilidad).toBe('estable');
      expect(res.cvBps).toBe(0);
      expect(res.coeficienteEstabilidadBps).toBe(10_000);
      expect(res.proporcionRecurrenteBps).toBe(10_000);
      expect(res.proporcionVariableBps).toBe(0);
      expect(res.ingresoBasePonderadoCents).toBe(2_000_000);
      expect(res.medianaMensualCents).toBe(2_000_000);
      expect(res.tendenciaMensualBps).toBe(0);
      // 3 meses * 1_400_000 = 4_200_000 <= reserva 4_500_000 -> brecha 0
      expect(res.recomendacionColchon.mesesReservaRecomendados).toBe(3);
      expect(res.recomendacionColchon.colchonSeguridadRecomendadoCents).toBe(4_200_000);
      expect(res.recomendacionColchon.brechaColchonCents).toBe(0);
      expect(res.recomendacionColchon.aporteSuavizadorMensualCents).toBe(0);
      expect(res.recomendacionColchon.ingresoConservadorMensualCents).toBe(2_000_000);
    });

    it('rellena meses vacíos intermedios para no ocultar baches de flujo freelance', () => {
      // Enero 30,000 MXN, Febrero $0 (sin registros), Marzo 30,000 MXN
      const res = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({ amountCents: 3_000_000, fuente: 'Freelance', occurredAt: '2026-01-15T12:00:00-07:00' }),
          crearIngreso({ amountCents: 3_000_000, fuente: 'Freelance', occurredAt: '2026-03-15T12:00:00-07:00' }),
        ],
      });

      expect(res.mesesAnalizados).toBe(3);
      expect(res.mesesConIngreso).toBe(2);
      expect(res.confianzaMuestra).toBe('preliminar');
      expect(res.primerMes).toBe('2026-01');
      expect(res.ultimoMes).toBe('2026-03');
      expect(res.historialMensual.map((m) => [m.mes, m.totalCents])).toEqual([
        ['2026-01', 3_000_000],
        ['2026-02', 0],
        ['2026-03', 3_000_000],
      ]);
      // WMA [3M, 0, 3M] con pesos [1, 2, 3]: (3M + 0 + 9M)/6 = 2_000_000
      expect(res.ingresoBasePonderadoCents).toBe(2_000_000);
      // Media simple = 2_000_000, mediana = 3_000_000, min = 0, max = 3_000_000
      expect(res.promedioMensualCents).toBe(2_000_000);
      expect(res.medianaMensualCents).toBe(3_000_000);
      expect(res.minimoMensualCents).toBe(0);
      expect(res.maximoMensualCents).toBe(3_000_000);
      // stdDev = sqrt(2e12) = 1_414_214, CV = 7071 bps -> muy_volatil
      expect(res.cvBps).toBe(7_071);
      expect(res.clasificacionVolatilidad).toBe('muy_volatil');
      // muy_volatil (8) + variable >= 80% (+2) = 10 meses usando baseline 2_000_000
      expect(res.recomendacionColchon.mesesReservaRecomendados).toBe(10);
      expect(res.recomendacionColchon.colchonSeguridadRecomendadoCents).toBe(20_000_000);
      expect(res.recomendacionColchon.ingresoConservadorMensualCents).toBe(
        2_000_000 - res.desviacionEstandarCents,
      );
    });

    it('desglosa fuentes recurrentes vs variables respetando overrides y orden estable', () => {
      const ingresos: readonly IngresoVolatilidadInput[] = [
        { amountCents: 1_000_000, fuente: 'Sueldo', occurredAt: '2026-09-01T10:00:00-07:00' },
        { amountCents: 500_000, fuente: 'Retainer', occurredAt: '2026-09-05T10:00:00-07:00' },
        { amountCents: 500_000, fuente: 'Freelance', occurredAt: '2026-09-20T10:00:00-07:00' },
        { amountCents: 500_000, fuente: 'Sueldo', occurredAt: '2026-10-01T10:00:00-07:00', naturaleza: 'variable' },
        { amountCents: 1_000_000, fuente: 'Sueldo', occurredAt: '2026-10-15T10:00:00-07:00' },
        { amountCents: 500_000, fuente: '  ', occurredAt: '2026-10-20T10:00:00-07:00' },
      ];

      const res = analizarVolatilidadIngresos({
        ingresos,
        fuentesRecurrentes: ['Retainer'],
        fuentesVariables: ['beca'],
      });

      // Recurrente: 1_000_000 (Sueldo Sep) + 500_000 (Retainer) + 1_000_000 (Sueldo Oct) = 2_500_000
      // Variable: 500_000 (Freelance) + 500_000 (Sueldo override) + 500_000 (Otro) = 1_500_000
      expect(res.totalIngresosCents).toBe(4_000_000);
      expect(res.ingresoRecurrenteCents).toBe(2_500_000);
      expect(res.ingresoVariableCents).toBe(1_500_000);
      expect(res.proporcionRecurrenteBps).toBe(6_250);
      expect(res.proporcionVariableBps).toBe(3_750);
      expect(res.proporcionRecurrenteBps + res.proporcionVariableBps).toBe(10_000);

      // Desglose ordenado por monto descendente y luego alfabético en empates de 500_000
      expect(
        res.desglosePorFuente.map((d) => [d.fuente, d.naturaleza, d.totalCents, d.mesesActivos]),
      ).toEqual([
        ['Sueldo', 'recurrente', 2_000_000, 2],
        ['Freelance', 'variable', 500_000, 1],
        ['Otro', 'variable', 500_000, 1],
        ['Retainer', 'recurrente', 500_000, 1],
        ['Sueldo', 'variable', 500_000, 1],
      ]);
    });

    it('aplica ventanaMeses, mesReferencia, tendencia y clasificación moderada/volátil', () => {
      const ingresos: readonly Income[] = [
        // Mes antiguo fuera de ventana
        crearIngreso({ amountCents: 100_000, fuente: 'Otro', occurredAt: '2026-05-10T10:00:00-07:00' }),
        // Ventana 4 meses (Jul..Oct): [1_000_000, 1_500_000, 1_500_000, 2_000_000]
        crearIngreso({ amountCents: 1_000_000, fuente: 'Sueldo', occurredAt: '2026-07-10T10:00:00-07:00' }),
        crearIngreso({ amountCents: 1_000_000, fuente: 'Sueldo', occurredAt: '2026-08-10T10:00:00-07:00' }),
        crearIngreso({ amountCents: 500_000, fuente: 'Freelance', occurredAt: '2026-08-18T10:00:00-07:00' }),
        crearIngreso({ amountCents: 1_500_000, fuente: 'Sueldo', occurredAt: '2026-09-10T10:00:00-07:00' }),
        crearIngreso({ amountCents: 1_000_000, fuente: 'Sueldo', occurredAt: '2026-10-10T10:00:00-07:00' }),
        crearIngreso({ amountCents: 1_000_000, fuente: 'Freelance', occurredAt: '2026-10-22T10:00:00-07:00' }),
        // Mes futuro posterior a mesReferencia (debe ignorarse)
        crearIngreso({ amountCents: 9_999_900, fuente: 'Venta', occurredAt: '2026-11-05T10:00:00-07:00' }),
      ];

      const moderado = analizarVolatilidadIngresos({
        ingresos,
        ventanaMeses: 4,
        mesReferencia: '2026-10',
      });

      expect(moderado.mesesAnalizados).toBe(4);
      expect(moderado.primerMes).toBe('2026-07');
      expect(moderado.ultimoMes).toBe('2026-10');
      expect(moderado.totalIngresosCents).toBe(6_000_000);
      // Primera mitad: [1.0M, 1.5M] avg 1.25M; segunda mitad: [1.5M, 2.0M] avg 1.75M -> +40% (+4000 bps)
      expect(moderado.tendenciaMensualBps).toBe(4_000);
      // mean=1.5M, diffs=[-0.5M, 0, 0, +0.5M], var=0.5e12/4=1.25e11, std=353_553, cv=2357 bps -> moderado
      expect(moderado.cvBps).toBe(2_357);
      expect(moderado.clasificacionVolatilidad).toBe('moderado');

      // Caso volátil (CV entre 35% y 60%) con >=50% variable (+1 mes) y 2 dependientes (+2 meses)
      const volatil = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({ amountCents: 500_000, fuente: 'Freelance', occurredAt: '2026-08-10T10:00:00-07:00' }),
          crearIngreso({ amountCents: 1_500_000, fuente: 'Freelance', occurredAt: '2026-09-10T10:00:00-07:00' }),
          crearIngreso({ amountCents: 400_000, fuente: 'Sueldo', occurredAt: '2026-10-10T10:00:00-07:00' }),
        ],
        dependientes: 2,
      });
      // mean = 800_000, std = 496_655, cv = 6_208? Wait: var=((300k)^2+(700k)^2+(400k)^2)/3 = (9+49+16)e10/3 = 24.66e10 -> std=496655 -> 6208.
      // Ajuste para quedar dentro de (3500..6000]: [600k, 1_500k, 900k] -> mean=1M, std=374_166 -> cv=3742
      const volatilAcotado = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({ amountCents: 600_000, fuente: 'Freelance', occurredAt: '2026-08-10T10:00:00-07:00' }),
          crearIngreso({ amountCents: 1_500_000, fuente: 'Freelance', occurredAt: '2026-09-10T10:00:00-07:00' }),
          crearIngreso({ amountCents: 900_000, fuente: 'Sueldo', occurredAt: '2026-10-10T10:00:00-07:00' }),
        ],
        dependientes: 5, // cap en +3 meses
      });
      expect(volatilAcotado.cvBps).toBe(3_742);
      expect(volatilAcotado.clasificacionVolatilidad).toBe('volatil');
      expect(volatilAcotado.tendenciaMensualBps).toBe(10_000);
      // volatil (6) + variable 70% (+1) + dependientes cap (3) = 10 meses
      expect(volatilAcotado.recomendacionColchon.mesesReservaRecomendados).toBe(10);
      expect(volatil.clasificacionVolatilidad).toBe('muy_volatil');
    });

    it('agrupa por mes local respetando BUG-002 (23:50 de fin de mes en -07:00)', () => {
      const res = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({
            amountCents: 1_200_000,
            fuente: 'Sueldo',
            occurredAt: '2026-09-30T23:50:00-07:00',
          }),
        ],
      });

      expect(res.primerMes).toBe('2026-09');
      expect(res.ultimoMes).toBe('2026-09');
      expect(res.historialMensual[0]?.mes).toBe('2026-09');
      expect(res.tendenciaMensualBps).toBeNull();
    });

    it('lanza DateError o MoneyError ante entradas inválidas', () => {
      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [
            crearIngreso({ amountCents: 100_000, occurredAt: '2026-09-10T10:00:00' }),
          ],
        }),
      ).toThrow(DateError);

      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [],
          mesReferencia: '2026-13',
        }),
      ).toThrow(DateError);

      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [],
          ventanaMeses: 0,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [],
          gastoEsencialMensualCents: -1,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [],
          reservaActualCents: 12.5,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        analizarVolatilidadIngresos({
          ingresos: [],
          dependientes: -1,
        }),
      ).toThrow(MoneyError);
    });
  });
});
