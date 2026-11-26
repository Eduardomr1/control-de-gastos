/**
 * Pruebas unitarias para primitivas `BigInt` de poder adquisitivo real,
 * deflactor inflacionario compuesto, DTI y velocidad de ahorro.
 */

import { MoneyError } from '@/shared/lib/money';

import {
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

describe('purchasingPowerCurve', () => {
  describe('aritmética BigInt y factor mensual compuesto', () => {
    it('redondea half-up exacto en divisiones positivas y con signo', () => {
      expect(dividirHalfUpBigInt(5n, 2n)).toBe(3);
      expect(dividirHalfUpBigInt(4n, 2n)).toBe(2);
      expect(dividirSignedHalfUpBigInt(-5n, 2n)).toBe(-3);
      expect(dividirSignedHalfUpBigInt(-1n, 3n)).toBe(0);
      expect(Object.is(dividirSignedHalfUpBigInt(-1n, 3n), -0)).toBe(false);
    });

    it('rechaza divisores o numeradores inválidos con MoneyError', () => {
      expect(() => dividirHalfUpBigInt(10n, 0n)).toThrow(MoneyError);
      expect(() => dividirHalfUpBigInt(-1n, 2n)).toThrow(MoneyError);
      expect(() => dividirSignedHalfUpBigInt(10n, 0n)).toThrow(MoneyError);
    });

    it('calcula raíz 12-ésima exacta para 0%, 4.00% y 12.00% anual', () => {
      expect(calcularFactorMensualDesdeAnualEscala(0)).toBe(ESCALA_FACTOR);

      const factor4 = calcularFactorMensualDesdeAnualEscala(400);
      let idx4 = ESCALA_FACTOR;
      for (let m = 0; m < 12; m += 1) {
        idx4 = avanzarIndiceEscala(idx4, factor4);
      }
      expect(dividirHalfUpBigInt(idx4 * 10_000n, ESCALA_FACTOR)).toBe(10_400);

      const factor12 = calcularFactorMensualDesdeAnualEscala(1_200);
      let idx12 = ESCALA_FACTOR;
      for (let m = 0; m < 12; m += 1) {
        idx12 = avanzarIndiceEscala(idx12, factor12);
      }
      expect(dividirHalfUpBigInt(idx12 * 10_000n, ESCALA_FACTOR)).toBe(11_200);
    });
  });

  describe('construirCurvaPoderAdquisitivo', () => {
    it('conserva igualdad exacta cuando la inflación es 0%', () => {
      const curva = construirCurvaPoderAdquisitivo({
        valoresNominalesCents: [1_000_000, 1_100_000, 1_200_000],
        inflacionAnualBps: 0,
      });

      expect(curva.tasaMensualEquivalenteBps).toBe(0);
      expect(curva.inflacionAcumuladaFinBps).toBe(0);
      expect(curva.poderAdquisitivoFinalBps).toBe(10_000);
      expect(curva.puntos.map((p) => p.realCents)).toEqual([
        1_000_000,
        1_100_000,
        1_200_000,
      ]);
      expect(curva.puntos.every((p) => p.diferenciaNominalRealCents === 0)).toBe(true);
    });

    it('deflacta exactamente al centavo en horizonte de 12 meses al 4.00% anual', () => {
      const serie = Array.from({ length: 12 }, () => 1_040_000);
      const curva = construirCurvaPoderAdquisitivo({
        valoresNominalesCents: serie,
        inflacionAnualBps: 400,
      });

      const mes12 = curva.puntos[11]!;
      expect(mes12.mesNumero).toBe(12);
      expect(mes12.indiceInflacionBps).toBe(10_400);
      // $10,400.00 nominales al final del año al 4% equivalen exactamente a $10,000.00 de mes 0
      expect(mes12.realCents).toBe(1_000_000);
      expect(mes12.diferenciaNominalRealCents).toBe(40_000);
      expect(curva.inflacionAcumuladaFinBps).toBe(400);
      // 1 / 1.04 = 0.961538 -> 9615 bps
      expect(curva.poderAdquisitivoFinalBps).toBe(9_615);
    });

    it('soporta mesesOffset=0 y patrimonio neto negativo con signo simétrico', () => {
      const serieNegativa = Array.from({ length: 13 }, () => -1_050_000);
      const curva = construirCurvaPoderAdquisitivo({
        valoresNominalesCents: serieNegativa,
        inflacionAnualBps: 500,
        mesesOffset: 0,
      });

      expect(curva.puntos[0]).toEqual({
        mesNumero: 0,
        nominalCents: -1_050_000,
        realCents: -1_050_000,
        diferenciaNominalRealCents: 0,
        indiceInflacionBps: 10_000,
        factorPoderAdquisitivoBps: 10_000,
      });
      // Mes 12 con 5.00% anual -> -1,050,000 nominal = -1,000,000 real
      expect(curva.puntos[12]?.mesNumero).toBe(12);
      expect(curva.puntos[12]?.realCents).toBe(-1_000_000);
    });

    it('rechaza series vacías, tasas fuera de rango o montos no enteros', () => {
      expect(() =>
        construirCurvaPoderAdquisitivo({
          valoresNominalesCents: [],
          inflacionAnualBps: 400,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirCurvaPoderAdquisitivo({
          valoresNominalesCents: [100_000],
          inflacionAnualBps: -1,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirCurvaPoderAdquisitivo({
          valoresNominalesCents: [100_000],
          inflacionAnualBps: 50_001,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirCurvaPoderAdquisitivo({
          valoresNominalesCents: [100.5],
          inflacionAnualBps: 400,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirCurvaPoderAdquisitivo({
          valoresNominalesCents: [100_000],
          inflacionAnualBps: 400,
          mesesOffset: -1,
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('DTI y velocidad de ahorro', () => {
    it('calcula DTI en bps y clasifica sus 5 niveles de riesgo', () => {
      expect(calcularRatioDtiBps(0, 0)).toBeNull();
      expect(clasificarSaludDti(null)).toBe('sin_ingresos');

      const dtiSaludable = calcularRatioDtiBps(300_000, 2_000_000);
      expect(dtiSaludable).toBe(1_500);
      expect(clasificarSaludDti(dtiSaludable)).toBe('saludable');

      expect(clasificarSaludDti(3_000)).toBe('manejable');
      expect(clasificarSaludDti(4_300)).toBe('elevado');
      expect(clasificarSaludDti(4_301)).toBe('critico');

      expect(() => clasificarSaludDti(-5)).toThrow(MoneyError);
    });

    it('calcula velocidad de ahorro nominal, real y tasa de ahorro con signo', () => {
      const pos = calcularVelocidadAhorro({
        ingresoMensualCents: 3_000_000,
        ahorroNominalMesCents: 600_000,
        indiceInflacionEscala: 1_050_000_000_000n,
      });
      expect(pos.tasaAhorroBps).toBe(2_000);
      // 600_000 / 1.05 = 571_428.57 -> 571_429
      expect(pos.ahorroRealMesCents).toBe(571_429);
      expect(pos.velocidadAnualizadaNominalCents).toBe(7_200_000);
      expect(pos.velocidadAnualizadaRealCents).toBe(571_429 * 12);

      const sinIngreso = calcularVelocidadAhorro({
        ingresoMensualCents: 0,
        ahorroNominalMesCents: -100_000,
      });
      expect(sinIngreso.tasaAhorroBps).toBeNull();
      expect(sinIngreso.ahorroRealMesCents).toBe(-100_000);

      expect(() =>
        calcularVelocidadAhorro({
          ingresoMensualCents: 100_000,
          ahorroNominalMesCents: 10_000,
          indiceInflacionEscala: 0n,
        }),
      ).toThrow(MoneyError);
    });
  });
});
