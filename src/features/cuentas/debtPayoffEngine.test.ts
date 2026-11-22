/**
 * Pruebas unitarias para el motor de amortización, estrategias de liquidación
 * de deudas (Avalancha vs Bola de Nieve) y diagnóstico de salud crediticia.
 */

import { MoneyError, sumCents } from '@/shared/lib/money';

import {
  analizarSaludCrediticia,
  calcularPagoMensualFijo,
  compararEstrategiasLiquidacion,
  generarTablaAmortizacion,
  simularPlanLiquidacion,
  type CuentaDeuda,
} from './debtPayoffEngine';

describe('debtPayoffEngine', () => {
  describe('calcularPagoMensualFijo', () => {
    it('devuelve cero cuando el principal es cero', () => {
      expect(calcularPagoMensualFijo(0, 2_400, 12)).toBe(0);
    });

    it('usa división exacta hacia arriba cuando la tasa anual es 0%', () => {
      // $1,000.00 en 3 meses sin intereses -> $333.34 (33_334 centavos)
      expect(calcularPagoMensualFijo(100_000, 0, 3)).toBe(33_334);
      // División exacta sin residuo
      expect(calcularPagoMensualFijo(120_000, 0, 12)).toBe(10_000);
    });

    it('calcula el pago exacto de un solo mes con interés compuesto mensual', () => {
      // $1,000.00 al 24% anual (2% mensual) -> $1,000.00 + $20.00 = $1,020.00
      expect(calcularPagoMensualFijo(100_000, 2_400, 1)).toBe(102_000);
    });

    it('encuentra el menor pago entero en centavos que liquida dentro del plazo', () => {
      const principalCents = 1_200_000; // $12,000.00
      const tasaAnualBps = 2_400; // 24.00% anual
      const mesesPlazo = 12;

      const pagoOptimo = calcularPagoMensualFijo(
        principalCents,
        tasaAnualBps,
        mesesPlazo,
      );

      const tablaOptima = generarTablaAmortizacion({
        principalCents,
        tasaAnualBps,
        pagoMensualCents: pagoOptimo,
        mesesMaximo: mesesPlazo,
      });
      expect(tablaOptima.amortizable).toBe(true);
      expect(tablaOptima.saldoFinalCents).toBe(0);
      expect(tablaOptima.mesesHastaLiquidar).toBeLessThanOrEqual(mesesPlazo);

      // Un solo centavo menos ya no alcanza a liquidar en 12 meses
      const tablaUnCentavoMenos = generarTablaAmortizacion({
        principalCents,
        tasaAnualBps,
        pagoMensualCents: pagoOptimo - 1,
        mesesMaximo: mesesPlazo,
      });
      expect(tablaUnCentavoMenos.amortizable).toBe(false);
    });

    it('mantiene exactitud en horizontes hipotecarios largos sin punto flotante', () => {
      // $3,000,000.00 MXN al 11.25% anual (1125 bps) a 240 meses (20 años)
      const principalCents = 300_000_000;
      const tasaAnualBps = 1_125;
      const mesesPlazo = 240;

      const pago = calcularPagoMensualFijo(principalCents, tasaAnualBps, mesesPlazo);
      const tabla = generarTablaAmortizacion({
        principalCents,
        tasaAnualBps,
        pagoMensualCents: pago,
        mesesMaximo: mesesPlazo,
      });
      const tablaMenor = generarTablaAmortizacion({
        principalCents,
        tasaAnualBps,
        pagoMensualCents: pago - 1,
        mesesMaximo: mesesPlazo,
      });

      expect(tabla.amortizable).toBe(true);
      expect(tabla.mesesHastaLiquidar).toBe(mesesPlazo);
      expect(tabla.saldoFinalCents).toBe(0);
      expect(tablaMenor.amortizable).toBe(false);
    });

    it('rechaza parámetros inválidos', () => {
      expect(() => calcularPagoMensualFijo(-100, 1_200, 12)).toThrow(MoneyError);
      expect(() => calcularPagoMensualFijo(100.5, 1_200, 12)).toThrow(MoneyError);
      expect(() => calcularPagoMensualFijo(100_000, -1, 12)).toThrow(MoneyError);
      expect(() => calcularPagoMensualFijo(100_000, 12.5, 12)).toThrow(MoneyError);
      expect(() => calcularPagoMensualFijo(100_000, 1_200, 0)).toThrow(MoneyError);
      expect(() => calcularPagoMensualFijo(100_000, 1_200, 1_201)).toThrow(MoneyError);
    });
  });

  describe('generarTablaAmortizacion', () => {
    it('maneja saldo inicial cero sin generar cuotas', () => {
      const tabla = generarTablaAmortizacion({
        principalCents: 0,
        tasaAnualBps: 3_600,
        pagoMensualCents: 10_000,
      });

      expect(tabla).toEqual({
        principalCents: 0,
        tasaAnualBps: 3_600,
        pagoMensualConfiguradoCents: 10_000,
        amortizable: true,
        motivoNoAmortizable: null,
        mesesHastaLiquidar: 0,
        totalPagadoCents: 0,
        totalInteresesCents: 0,
        saldoFinalCents: 0,
        cuotas: [],
      });
    });

    it('ajusta el último pago al saldo exacto sin sobrepagar en tasa 0%', () => {
      const tabla = generarTablaAmortizacion({
        principalCents: 100_000,
        tasaAnualBps: 0,
        pagoMensualCents: 35_000,
      });

      expect(tabla.amortizable).toBe(true);
      expect(tabla.mesesHastaLiquidar).toBe(3);
      expect(tabla.totalInteresesCents).toBe(0);
      expect(tabla.totalPagadoCents).toBe(100_000);
      expect(tabla.cuotas.map((c) => c.pagoTotalCents)).toEqual([
        35_000, 35_000, 30_000,
      ]);
      expect(tabla.cuotas[2]?.saldoFinalCents).toBe(0);
    });

    it('preserva todas las invariantes contables al centavo en cada cuota', () => {
      // $10,000.00 al 24% anual (2% mensual), pago fijo de $1,200.00
      const tabla = generarTablaAmortizacion({
        principalCents: 1_000_000,
        tasaAnualBps: 2_400,
        pagoMensualCents: 120_000,
      });

      expect(tabla.amortizable).toBe(true);
      expect(tabla.motivoNoAmortizable).toBeNull();
      expect(tabla.saldoFinalCents).toBe(0);

      // Mes 1 exacto: interés = 2% de 1,000,000 = 20,000; capital = 100,000; saldo = 900,000
      expect(tabla.cuotas[0]).toEqual({
        mes: 1,
        saldoInicialCents: 1_000_000,
        interesCents: 20_000,
        capitalCents: 100_000,
        pagoTotalCents: 120_000,
        saldoFinalCents: 900_000,
      });

      for (let i = 0; i < tabla.cuotas.length; i += 1) {
        const cuota = tabla.cuotas[i]!;
        expect(cuota.pagoTotalCents).toBe(cuota.interesCents + cuota.capitalCents);
        expect(cuota.saldoFinalCents).toBe(
          cuota.saldoInicialCents - cuota.capitalCents,
        );
        if (i > 0) {
          expect(cuota.saldoInicialCents).toBe(tabla.cuotas[i - 1]!.saldoFinalCents);
        }
      }

      const capitalAcumulado = sumCents(tabla.cuotas.map((c) => c.capitalCents));
      const interesesAcumulados = sumCents(tabla.cuotas.map((c) => c.interesCents));
      expect(capitalAcumulado).toBe(1_000_000);
      expect(interesesAcumulados).toBe(tabla.totalInteresesCents);
      expect(tabla.totalPagadoCents).toBe(1_000_000 + tabla.totalInteresesCents);
    });

    it('aplica redondeo half-up exacto mediante BigInt en intereses fraccionarios', () => {
      // 100 centavos al 6% anual (0.5% mensual) -> 0.5 centavos -> redondea half-up a 1
      const tablaMedia = generarTablaAmortizacion({
        principalCents: 100,
        tasaAnualBps: 600,
        pagoMensualCents: 101,
      });
      expect(tablaMedia.cuotas[0]?.interesCents).toBe(1);
      expect(tablaMedia.cuotas[0]?.pagoTotalCents).toBe(101);
      expect(tablaMedia.saldoFinalCents).toBe(0);

      // 100,000 centavos al 18.50% anual -> 100_000 * 1850 / 120_000 = 1541.666... -> 1542
      const tablaFraccion = generarTablaAmortizacion({
        principalCents: 100_000,
        tasaAnualBps: 1_850,
        pagoMensualCents: 101_542,
      });
      expect(tablaFraccion.cuotas[0]?.interesCents).toBe(1_542);
      expect(tablaFraccion.saldoFinalCents).toBe(0);
    });

    it('detecta amortización negativa o estancada cuando el pago no supera el interés', () => {
      // Interés mensual del mes 1: 3% de 100,000 = 3,000 centavos
      const estancado = generarTablaAmortizacion({
        principalCents: 100_000,
        tasaAnualBps: 3_600,
        pagoMensualCents: 3_000,
      });
      expect(estancado.amortizable).toBe(false);
      expect(estancado.motivoNoAmortizable).toBe('pago_insuficiente_para_intereses');
      expect(estancado.mesesHastaLiquidar).toBeNull();
      expect(estancado.cuotas).toHaveLength(0);
      expect(estancado.saldoFinalCents).toBe(100_000);

      const pagoCero = generarTablaAmortizacion({
        principalCents: 100_000,
        tasaAnualBps: 0,
        pagoMensualCents: 0,
      });
      expect(pagoCero.amortizable).toBe(false);
      expect(pagoCero.motivoNoAmortizable).toBe('pago_insuficiente_para_intereses');
    });

    it('reporta excedente de horizonte cuando la deuda no termina dentro de mesesMaximo', () => {
      const tabla = generarTablaAmortizacion({
        principalCents: 1_000_000,
        tasaAnualBps: 1_200,
        pagoMensualCents: 50_000,
        mesesMaximo: 5,
      });

      expect(tabla.amortizable).toBe(false);
      expect(tabla.motivoNoAmortizable).toBe('excede_horizonte_maximo');
      expect(tabla.mesesHastaLiquidar).toBeNull();
      expect(tabla.cuotas).toHaveLength(5);
      expect(tabla.saldoFinalCents).toBeGreaterThan(0);

      const capitalPagado = 1_000_000 - tabla.saldoFinalCents;
      expect(tabla.totalPagadoCents).toBe(capitalPagado + tabla.totalInteresesCents);
    });
  });

  describe('simularPlanLiquidacion', () => {
    const portafolioMixto: readonly CuentaDeuda[] = [
      {
        id: 'tarjeta-oro',
        nombre: 'Tarjeta Oro',
        saldoCents: 1_500_000, // $15,000.00
        tasaAnualBps: 4_800, // 48.00% anual
        pagoMinimoCents: 75_000, // $750.00
        limiteCreditoCents: 2_000_000,
      },
      {
        id: 'departamental',
        nombre: 'Tarjeta Departamental',
        saldoCents: 300_000, // $3,000.00
        tasaAnualBps: 1_800, // 18.00% anual
        pagoMinimoCents: 30_000, // $300.00
        limiteCreditoCents: 500_000,
      },
      {
        id: 'prestamo-personal',
        nombre: 'Préstamo Personal',
        saldoCents: 800_000, // $8,000.00
        tasaAnualBps: 2_400, // 24.00% anual
        pagoMinimoCents: 50_000, // $500.00
      },
    ];

    it('resuelve inmediatamente portafolios vacíos o completamente liquidados', () => {
      const vacio = simularPlanLiquidacion({
        deudas: [],
        presupuestoMensualExtraCents: 50_000,
        estrategia: 'avalancha',
      });
      expect(vacio.completado).toBe(true);
      expect(vacio.mesesHastaLibertadFinanciera).toBe(0);
      expect(vacio.presupuestoMensualComprometidoCents).toBe(0);
      expect(vacio.cronogramaMensual).toEqual([]);

      const enCero = simularPlanLiquidacion({
        deudas: [
          {
            id: 'pagada',
            nombre: 'Tarjeta Saldada',
            saldoCents: 0,
            tasaAnualBps: 3_600,
            pagoMinimoCents: 20_000,
          },
        ],
        presupuestoMensualExtraCents: 10_000,
        estrategia: 'bola_de_nieve',
      });
      expect(enCero.completado).toBe(true);
      expect(enCero.mesesHastaLibertadFinanciera).toBe(0);
      expect(enCero.ordenLiquidacion[0]?.mesLiquidacion).toBe(0);
    });

    it('aplica efecto cascada (rollover) y conserva cada centavo en Avalancha', () => {
      const plan = simularPlanLiquidacion({
        deudas: portafolioMixto,
        presupuestoMensualExtraCents: 150_000, // $1,500.00 extra
        estrategia: 'avalancha',
      });

      // Presupuesto comprometido = 75,000 + 30,000 + 50,000 + 150,000 = 305,000
      expect(plan.completado).toBe(true);
      expect(plan.presupuestoMensualComprometidoCents).toBe(305_000);
      expect(plan.deudaInicialTotalCents).toBe(2_600_000);
      expect(plan.saldoPendienteCents).toBe(0);
      expect(plan.mesesHastaLibertadFinanciera).toBe(plan.cronogramaMensual.length);

      // Todos los meses previos al cierre mantienen íntegro el flujo comprometido (rollover)
      for (let i = 0; i < plan.cronogramaMensual.length - 1; i += 1) {
        const paso = plan.cronogramaMensual[i]!;
        expect(paso.pagoTotalMesCents).toBe(305_000);
        expect(paso.pagoTotalMesCents).toBe(
          paso.interesMesCents + paso.capitalMesCents,
        );
        expect(paso.capitalMesCents).toBeGreaterThan(0);
        if (i > 0) {
          expect(paso.saldoTotalRestanteCents).toBeLessThan(
            plan.cronogramaMensual[i - 1]!.saldoTotalRestanteCents,
          );
        }
      }

      // Conservación exacta del total pagado y los intereses entre resumen y cronograma
      expect(plan.totalPagadoCents).toBe(
        plan.deudaInicialTotalCents + plan.totalInteresesCents,
      );
      expect(sumCents(plan.ordenLiquidacion.map((d) => d.totalPagadoCents))).toBe(
        plan.totalPagadoCents,
      );
      expect(sumCents(plan.ordenLiquidacion.map((d) => d.interesesPagadosCents))).toBe(
        plan.totalInteresesCents,
      );
    });

    it('en Bola de Nieve liquida primero la cuenta de menor saldo', () => {
      const plan = simularPlanLiquidacion({
        deudas: portafolioMixto,
        presupuestoMensualExtraCents: 150_000,
        estrategia: 'bola_de_nieve',
      });

      expect(plan.completado).toBe(true);
      expect(plan.ordenLiquidacion[0]?.id).toBe('departamental');
      // $3,000 con $300 mínimo + $1,500 extra se liquida en 2 meses
      expect(plan.ordenLiquidacion[0]?.mesLiquidacion).toBe(2);
    });

    it('desempata determinísticamente cuentas con tasa o saldo idéntico', () => {
      const empatadasTasa: readonly CuentaDeuda[] = [
        {
          id: 'b-grande',
          nombre: 'Grande',
          saldoCents: 500_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 20_000,
        },
        {
          id: 'a-chica',
          nombre: 'Chica',
          saldoCents: 200_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 20_000,
        },
      ];

      const avalancha = simularPlanLiquidacion({
        deudas: empatadasTasa,
        presupuestoMensualExtraCents: 100_000,
        estrategia: 'avalancha',
      });
      // A igual tasa, Avalancha prioriza menor saldo para liberar flujo antes
      expect(avalancha.ordenLiquidacion[0]?.id).toBe('a-chica');

      const empatadasSaldo: readonly CuentaDeuda[] = [
        {
          id: 'b-baja',
          nombre: 'Baja',
          saldoCents: 200_000,
          tasaAnualBps: 1_200,
          pagoMinimoCents: 20_000,
        },
        {
          id: 'a-alta',
          nombre: 'Alta',
          saldoCents: 200_000,
          tasaAnualBps: 3_600,
          pagoMinimoCents: 20_000,
        },
      ];

      const bolaDeNieve = simularPlanLiquidacion({
        deudas: empatadasSaldo,
        presupuestoMensualExtraCents: 100_000,
        estrategia: 'bola_de_nieve',
      });
      // A igual saldo, Bola de Nieve prioriza la tasa más cara
      expect(bolaDeNieve.ordenLiquidacion[0]?.id).toBe('a-alta');

      const identicas: readonly CuentaDeuda[] = [
        {
          id: 'z-cuenta',
          nombre: 'Zeta',
          saldoCents: 150_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 20_000,
        },
        {
          id: 'a-cuenta',
          nombre: 'Alfa',
          saldoCents: 150_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 20_000,
        },
      ];
      const empateTotal = simularPlanLiquidacion({
        deudas: identicas,
        presupuestoMensualExtraCents: 120_000,
        estrategia: 'avalancha',
      });
      expect(empateTotal.ordenLiquidacion[0]?.id).toBe('a-cuenta');
    });

    it('detiene la simulación si el presupuesto comprometido no supera el interés mensual total', () => {
      // Interés mensual mes 1: 4% de 1,000,000 = 40,000; comprometido = 30,000 <= 40,000
      const plan = simularPlanLiquidacion({
        deudas: [
          {
            id: 'toxica',
            nombre: 'Tarjeta Tóxica',
            saldoCents: 1_000_000,
            tasaAnualBps: 4_800,
            pagoMinimoCents: 25_000,
          },
        ],
        presupuestoMensualExtraCents: 5_000,
        estrategia: 'avalancha',
      });

      expect(plan.completado).toBe(false);
      expect(plan.mesesHastaLibertadFinanciera).toBeNull();
      expect(plan.cronogramaMensual).toHaveLength(0);
      expect(plan.saldoPendienteCents).toBe(1_000_000);
      expect(plan.ordenLiquidacion[0]?.mesLiquidacion).toBeNull();
    });

    it('maneja un horizonte corto dejando constancia del avance parcial', () => {
      const plan = simularPlanLiquidacion({
        deudas: portafolioMixto,
        presupuestoMensualExtraCents: 150_000,
        estrategia: 'bola_de_nieve',
        mesesMaximo: 3,
      });

      expect(plan.completado).toBe(false);
      expect(plan.mesesHastaLibertadFinanciera).toBeNull();
      expect(plan.cronogramaMensual).toHaveLength(3);
      expect(plan.saldoPendienteCents).toBeGreaterThan(0);
      // La departamental sí terminó en el mes 2; las demás quedan con mesLiquidacion null al final
      expect(plan.ordenLiquidacion[0]?.id).toBe('departamental');
      expect(plan.ordenLiquidacion[0]?.mesLiquidacion).toBe(2);
      expect(plan.ordenLiquidacion[1]?.mesLiquidacion).toBeNull();
      expect(plan.ordenLiquidacion[2]?.mesLiquidacion).toBeNull();
    });

    it('soporta que una deuda secundaria sub-amortice temporalmente mientras se liquida la prioritaria', () => {
      const plan = simularPlanLiquidacion({
        deudas: [
          {
            id: 'cara',
            nombre: 'Tarjeta Cara',
            saldoCents: 400_000,
            tasaAnualBps: 4_800, // interés mes 1: 16,000
            pagoMinimoCents: 20_000,
          },
          {
            id: 'lenta',
            nombre: 'Línea Lenta',
            saldoCents: 500_000,
            tasaAnualBps: 1_200, // interés mes 1: 5,000 > mínimo 3,000
            pagoMinimoCents: 3_000,
          },
        ],
        presupuestoMensualExtraCents: 100_000, // comprometido: 123,000 >> 21,000 interés total
        estrategia: 'avalancha',
      });

      expect(plan.completado).toBe(true);
      expect(plan.saldoPendienteCents).toBe(0);
      expect(plan.ordenLiquidacion[0]?.id).toBe('cara');
      expect(plan.ordenLiquidacion[1]?.id).toBe('lenta');
    });

    it('valida integridad estructural y monetaria de las cuentas de deuda', () => {
      const base: CuentaDeuda = {
        id: 'c1',
        nombre: 'Tarjeta 1',
        saldoCents: 100_000,
        tasaAnualBps: 2_400,
        pagoMinimoCents: 10_000,
      };

      expect(() =>
        simularPlanLiquidacion({
          deudas: [{ ...base, id: '   ' }],
          presupuestoMensualExtraCents: 0,
          estrategia: 'avalancha',
        }),
      ).toThrow('id no vacío');

      expect(() =>
        simularPlanLiquidacion({
          deudas: [base, { ...base }],
          presupuestoMensualExtraCents: 0,
          estrategia: 'avalancha',
        }),
      ).toThrow('duplicada');

      expect(() =>
        simularPlanLiquidacion({
          deudas: [{ ...base, nombre: '' }],
          presupuestoMensualExtraCents: 0,
          estrategia: 'avalancha',
        }),
      ).toThrow('nombre no vacío');

      expect(() =>
        simularPlanLiquidacion({
          deudas: [{ ...base, limiteCreditoCents: 0 }],
          presupuestoMensualExtraCents: 0,
          estrategia: 'avalancha',
        }),
      ).toThrow(MoneyError);

      expect(() =>
        simularPlanLiquidacion({
          deudas: [base],
          presupuestoMensualExtraCents: -1,
          estrategia: 'avalancha',
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('compararEstrategiasLiquidacion', () => {
    it('cuantifica el ahorro en intereses de Avalancha y la victoria temprana de Bola de Nieve', () => {
      const deudas: readonly CuentaDeuda[] = [
        {
          id: 'chica-barata',
          nombre: 'Crédito Chico',
          saldoCents: 250_000, // $2,500
          tasaAnualBps: 1_200, // 12%
          pagoMinimoCents: 25_000,
        },
        {
          id: 'grande-cara',
          nombre: 'Tarjeta Cara',
          saldoCents: 2_000_000, // $20,000
          tasaAnualBps: 6_000, // 60%
          pagoMinimoCents: 110_000,
        },
      ];

      const comp = compararEstrategiasLiquidacion(deudas, 80_000);

      expect(comp.avalancha.completado).toBe(true);
      expect(comp.bolaDeNieve.completado).toBe(true);
      expect(comp.estrategiaRecomendada).toBe('avalancha');
      expect(comp.ahorroInteresesAvalanchaCents).toBeGreaterThan(0);
      expect(comp.diferenciaMeses).toBeGreaterThanOrEqual(0);
      // Bola de Nieve cierra su primera cuenta antes que Avalancha
      expect(comp.primeraDeudaLiquidadaBolaDeNieveMes).not.toBeNull();
      expect(comp.primeraDeudaLiquidadaAvalanchaMes).not.toBeNull();
      expect(comp.primeraDeudaLiquidadaBolaDeNieveMes!).toBeLessThan(
        comp.primeraDeudaLiquidadaAvalanchaMes!,
      );
    });

    it('reporta empate cuando solo hay una deuda o portafolio vacío', () => {
      const unaDeuda = compararEstrategiasLiquidacion(
        [
          {
            id: 'unica',
            nombre: 'Única',
            saldoCents: 500_000,
            tasaAnualBps: 2_400,
            pagoMinimoCents: 50_000,
          },
        ],
        25_000,
      );

      expect(unaDeuda.estrategiaRecomendada).toBe('empate');
      expect(unaDeuda.ahorroInteresesAvalanchaCents).toBe(0);
      expect(unaDeuda.diferenciaMeses).toBe(0);
      expect(unaDeuda.primeraDeudaLiquidadaAvalanchaMes).toBe(
        unaDeuda.primeraDeudaLiquidadaBolaDeNieveMes,
      );

      const vacio = compararEstrategiasLiquidacion([], 0);
      expect(vacio.estrategiaRecomendada).toBe('empate');
      expect(vacio.primeraDeudaLiquidadaAvalanchaMes).toBeNull();
      expect(vacio.primeraDeudaLiquidadaBolaDeNieveMes).toBeNull();
    });

    it('recomienda Avalancha cuando es la única estrategia que completa en el horizonte', () => {
      const deudas: readonly CuentaDeuda[] = [
        {
          id: 'chica-baja',
          nombre: 'Chica',
          saldoCents: 300_000,
          tasaAnualBps: 600,
          pagoMinimoCents: 20_000,
        },
        {
          id: 'grande-alta',
          nombre: 'Grande',
          saldoCents: 2_000_000,
          tasaAnualBps: 6_000,
          pagoMinimoCents: 110_000,
        },
      ];

      const planAvalancha = simularPlanLiquidacion({
        deudas,
        presupuestoMensualExtraCents: 60_000,
        estrategia: 'avalancha',
      });
      const planBola = simularPlanLiquidacion({
        deudas,
        presupuestoMensualExtraCents: 60_000,
        estrategia: 'bola_de_nieve',
      });

      expect(planAvalancha.mesesHastaLibertadFinanciera!).toBeLessThan(
        planBola.mesesHastaLibertadFinanciera!,
      );

      // Horizonte igual a los meses de Avalancha: Avalancha termina, Bola de Nieve no
      const comp = compararEstrategiasLiquidacion(
        deudas,
        60_000,
        planAvalancha.mesesHastaLibertadFinanciera!,
      );
      expect(comp.avalancha.completado).toBe(true);
      expect(comp.bolaDeNieve.completado).toBe(false);
      expect(comp.estrategiaRecomendada).toBe('avalancha');
      expect(comp.diferenciaMeses).toBe(0);
    });
  });

  describe('analizarSaludCrediticia', () => {
    it('devuelve diagnóstico limpio ante portafolio vacío', () => {
      const sinIngreso = analizarSaludCrediticia([]);
      expect(sinIngreso).toEqual({
        deudaTotalCents: 0,
        limiteTotalCents: 0,
        saldoConLimiteCents: 0,
        utilizacionGlobalBps: 0,
        nivelUtilizacionGlobal: 'saludable',
        tasaPonderadaAnualBps: 0,
        cargaMinimaMensualCents: 0,
        interesMensualEstimadoCents: 0,
        ratioServicioDeudaBps: null,
        utilizacionPorCuenta: [],
      });

      const conIngreso = analizarSaludCrediticia([], 3_000_000);
      expect(conIngreso.ratioServicioDeudaBps).toBe(0);
    });

    it('clasifica los cuatro niveles de utilización y garantiza coherencia exacta en la frontera del 30%', () => {
      const diag = analizarSaludCrediticia([
        {
          id: 'c-saludable',
          nombre: 'Exacta 30%',
          saldoCents: 30_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 3_000,
          limiteCreditoCents: 100_000,
        },
        {
          id: 'c-moderada-borde',
          nombre: 'Un centavo sobre 30%',
          saldoCents: 30_001,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 3_000,
          limiteCreditoCents: 100_000,
        },
        {
          id: 'c-alta',
          nombre: 'Uso Alto 70%',
          saldoCents: 70_000,
          tasaAnualBps: 3_600,
          pagoMinimoCents: 7_000,
          limiteCreditoCents: 100_000,
        },
        {
          id: 'c-critica',
          nombre: 'Sobregirada 110%',
          saldoCents: 110_000,
          tasaAnualBps: 4_800,
          pagoMinimoCents: 11_000,
          limiteCreditoCents: 100_000,
        },
      ]);

      // Ordenado de mayor a menor utilización
      expect(diag.utilizacionPorCuenta.map((u) => u.id)).toEqual([
        'c-critica',
        'c-alta',
        'c-moderada-borde',
        'c-saludable',
      ]);

      const critica = diag.utilizacionPorCuenta[0]!;
      expect(critica.nivel).toBe('critico');
      expect(critica.utilizacionBps).toBe(11_000);
      expect(critica.creditoDisponibleCents).toBe(-10_000);
      expect(critica.montoParaUmbralSaludableCents).toBe(80_000);

      const alta = diag.utilizacionPorCuenta[1]!;
      expect(alta.nivel).toBe('alto');
      expect(alta.utilizacionBps).toBe(7_000);
      expect(alta.montoParaUmbralSaludableCents).toBe(40_000);

      // Invariante: un solo centavo sobre 30% marca moderado y pide 1 centavo de abono
      const moderadaBorde = diag.utilizacionPorCuenta[2]!;
      expect(moderadaBorde.nivel).toBe('moderado');
      expect(moderadaBorde.montoParaUmbralSaludableCents).toBe(1);

      const saludable = diag.utilizacionPorCuenta[3]!;
      expect(saludable.nivel).toBe('saludable');
      expect(saludable.utilizacionBps).toBe(3_000);
      expect(saludable.montoParaUmbralSaludableCents).toBe(0);
    });

    it('calcula tasa ponderada, utilización separada de préstamos sin límite y DTI exacto', () => {
      const diag = analizarSaludCrediticia(
        [
          {
            id: 'tarjeta',
            nombre: 'Tarjeta Principal',
            saldoCents: 300_000, // 75% de la deuda total, tasa 40%
            tasaAnualBps: 4_000,
            pagoMinimoCents: 30_000,
            limiteCreditoCents: 600_000, // 50% de utilización
          },
          {
            id: 'prestamo',
            nombre: 'Préstamo sin límite revolvente',
            saldoCents: 100_000, // 25% de la deuda total, tasa 20%
            tasaAnualBps: 2_000,
            pagoMinimoCents: 20_000,
          },
          {
            id: 'saldada',
            nombre: 'Tarjeta en cero',
            saldoCents: 0,
            tasaAnualBps: 5_000,
            pagoMinimoCents: 10_000, // No suma a carga mínima por tener saldo 0
            limiteCreditoCents: 400_000,
          },
        ],
        200_000, // Ingreso mensual neto $2,000.00
      );

      expect(diag.deudaTotalCents).toBe(400_000);
      // Solo las 2 tarjetas con límite cuentan en utilización global: 300,000 / 1,000,000 = 30.00%
      expect(diag.limiteTotalCents).toBe(1_000_000);
      expect(diag.saldoConLimiteCents).toBe(300_000);
      expect(diag.utilizacionGlobalBps).toBe(3_000);
      expect(diag.nivelUtilizacionGlobal).toBe('saludable');
      // Tasa ponderada: 0.75 * 4000 + 0.25 * 2000 = 3500 bps (35.00%)
      expect(diag.tasaPonderadaAnualBps).toBe(3_500);
      // Carga mínima = 30,000 + 20,000 = 50,000 -> DTI = 50,000 / 200,000 = 2500 bps (25.00%)
      expect(diag.cargaMinimaMensualCents).toBe(50_000);
      expect(diag.ratioServicioDeudaBps).toBe(2_500);
      // Interés mensual: (300_000 * 4000 / 120_000 = 10_000) + (100_000 * 2000 / 120_000 = 1_667) = 11_667
      expect(diag.interesMensualEstimadoCents).toBe(11_667);
    });

    it('topa la carga mínima mensual al adeudo real cuando la cuenta casi está liquidada', () => {
      // Saldo 5,000 + interés 100 = 5,100 < mínimo configurado de 20,000
      const diag = analizarSaludCrediticia([
        {
          id: 'ultima-cuota',
          nombre: 'Última Cuota',
          saldoCents: 5_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 20_000,
        },
      ]);

      expect(diag.interesMensualEstimadoCents).toBe(100);
      expect(diag.cargaMinimaMensualCents).toBe(5_100);
    });

    it('desempata utilización idéntica por mayor saldo y luego id, y respeta límites no divisibles por 10', () => {
      const diag = analizarSaludCrediticia([
        {
          id: 'z-chica',
          nombre: 'Chica 50%',
          saldoCents: 50_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 5_000,
          limiteCreditoCents: 100_000,
        },
        {
          id: 'b-grande',
          nombre: 'Grande 50% B',
          saldoCents: 100_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 10_000,
          limiteCreditoCents: 200_000,
        },
        {
          id: 'a-grande',
          nombre: 'Grande 50% A',
          saldoCents: 100_000,
          tasaAnualBps: 2_400,
          pagoMinimoCents: 10_000,
          limiteCreditoCents: 200_000,
        },
        {
          id: 'no-divisible',
          nombre: 'Límite 100,001',
          saldoCents: 30_001, // 30_001 / 100_001 > 30%, piso 30% = 30_000
          tasaAnualBps: 1_800,
          pagoMinimoCents: 3_000,
          limiteCreditoCents: 100_001,
        },
      ]);

      expect(diag.utilizacionPorCuenta.map((u) => u.id)).toEqual([
        'a-grande',
        'b-grande',
        'z-chica',
        'no-divisible',
      ]);
      const noDivisible = diag.utilizacionPorCuenta[3]!;
      expect(noDivisible.nivel).toBe('moderado');
      expect(noDivisible.montoParaUmbralSaludableCents).toBe(1);
    });

    it('rechaza ingreso mensual neto no positivo o fraccionario', () => {
      expect(() => analizarSaludCrediticia([], 0)).toThrow(MoneyError);
      expect(() => analizarSaludCrediticia([], -50_000)).toThrow(MoneyError);
      expect(() => analizarSaludCrediticia([], 100_000.5)).toThrow(MoneyError);
    });
  });
});
