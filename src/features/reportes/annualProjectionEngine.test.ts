/**
 * Pruebas unitarias para el motor de proyección patrimonial a 12 meses,
 * amortización multi-deuda con rollover, velocidad de ahorro, DTI y poder
 * adquisitivo real en centavos enteros (`BigInt`).
 */

import { DateError } from '@/shared/lib/date';
import { MoneyError } from '@/shared/lib/money';

import {
  proyectarPatrimonioAnual,
  type PasivoProyeccionInput,
} from './annualProjectionEngine';

describe('annualProjectionEngine', () => {
  it('proyecta 12 meses sin deuda ni inflación preservando la identidad contable exacta', () => {
    const res = proyectarPatrimonioAnual({
      activosLiquidosInicialesCents: 5_000_000, // $50,000
      ingresoMensualNetoCents: 3_000_000, // $30,000
      gastoMensualCents: 1_800_000, // $18,000 -> +$12,000/mes
    });

    expect(res.horizonteMeses).toBe(12);
    expect(res.patrimonioNetoInicialCents).toBe(5_000_000);
    expect(res.patrimonioNetoFinalNominalCents).toBe(19_400_000);
    expect(res.patrimonioNetoFinalRealCents).toBe(19_400_000);
    expect(res.crecimientoPatrimonialNominalCents).toBe(14_400_000);
    expect(res.velocidadAhorroMensualPromedioNominalCents).toBe(1_200_000);
    expect(res.velocidadAhorroMensualPromedioRealCents).toBe(1_200_000);
    expect(res.tasaAhorroPromedioBps).toBe(4_000);
    expect(res.mesLibertadDeudas).toBe(0);
    expect(res.mesesHastaPatrimonioPositivo).toBe(0);
    expect(res.dtiInicialBps).toBe(0);
    expect(res.dtiFinalBps).toBe(0);
    expect(res.nivelDtiFinal).toBe('saludable');
    expect(res.curvaMensual).toHaveLength(12);

    // Identidad contable exacta en cada uno de los 12 meses
    let previo = res.patrimonioNetoInicialCents;
    for (const punto of res.curvaMensual) {
      expect(punto.patrimonioNetoNominalCents - previo).toBe(
        punto.cambioPatrimonioNominalCents,
      );
      expect(punto.cambioPatrimonioNominalCents).toBe(
        punto.ingresoTotalCents -
          punto.gastoTotalCents +
          punto.rendimientoInversionCents -
          punto.interesesDeudaCents,
      );
      expect(punto.activosLiquidosCents + punto.activosInvertidosCents).toBe(
        punto.activosTotalesCents,
      );
      previo = punto.patrimonioNetoNominalCents;
    }
  });

  it('compone rendimiento anual de inversiones y reparte excedentes entre líquido e inversión', () => {
    const res = proyectarPatrimonioAnual({
      activosLiquidosInicialesCents: 1_000_000,
      activosInvertidosInicialesCents: 10_000_000, // $100,000 invertidos
      ingresoMensualNetoCents: 2_000_000,
      gastoMensualCents: 1_000_000, // +$10,000/mes excedente
      rendimientoAnualInversionBps: 1_200, // 12% anual compuesto
      porcentajeExcedenteAInversionBps: 5_000, // 50% líquido, 50% inversión
    });

    expect(res.totalRendimientosInversionCents).toBeGreaterThan(1_200_000);
    // $10,000/mes * 12 = $120,000 de flujo operativo -> 50% líquido (+$60,000) + $10,000 inicial = $70,000
    expect(res.curvaMensual[11]?.activosLiquidosCents).toBe(7_000_000);
    expect(res.activosFinalesCents).toBe(
      11_000_000 + 12_000_000 + res.totalRendimientosInversionCents,
    );
  });

  it('compara estrategias avalancha vs bola de nieve con rollover y ahorro en intereses', () => {
    const deudas: readonly PasivoProyeccionInput[] = [
      {
        id: 'tc-cara',
        nombre: 'Tarjeta 60%',
        saldoInicialCents: 1_000_000, // $10,000 al 60% anual
        tasaAnualBps: 6_000,
        pagoMinimoMensualCents: 50_000,
      },
      {
        id: 'auto-barato',
        nombre: 'Préstamo 18%',
        saldoInicialCents: 600_000, // $6,000 al 18% anual
        tasaAnualBps: 1_800,
        pagoMinimoMensualCents: 60_000,
      },
    ];

    const avalancha = proyectarPatrimonioAnual({
      activosLiquidosInicialesCents: 2_000_000,
      ingresoMensualNetoCents: 4_000_000,
      gastoMensualCents: 1_500_000,
      deudas,
      abonoExtraMensualDeudaCents: 150_000, // Total compromiso $2,600/mes
      estrategiaDeuda: 'avalancha',
    });

    const bolaDeNieve = proyectarPatrimonioAnual({
      activosLiquidosInicialesCents: 2_000_000,
      ingresoMensualNetoCents: 4_000_000,
      gastoMensualCents: 1_500_000,
      deudas,
      abonoExtraMensualDeudaCents: 150_000,
      estrategiaDeuda: 'bola_de_nieve',
    });

    expect(avalancha.deudaFinalTotalCents).toBe(0);
    expect(avalancha.deudasLiquidadasCount).toBe(2);
    expect(avalancha.mesLibertadDeudas).not.toBeNull();
    expect(avalancha.dtiInicialBps).toBe(650); // 260_000 / 4_000_000 = 6.50%
    expect(avalancha.dtiFinalBps).toBe(0);
    // Avalancha ataca primero la de 60% y ahorra intereses frente a Bola de Nieve
    expect(avalancha.totalInteresesDeudaCents).toBeLessThan(
      bolaDeNieve.totalInteresesDeudaCents,
    );
    expect(avalancha.patrimonioNetoFinalNominalCents).toBeGreaterThan(
      bolaDeNieve.patrimonioNetoFinalNominalCents,
    );
  });

  it('etiqueta meses calendario cruzando cambio de año y detecta cruce a patrimonio positivo', () => {
    const res = proyectarPatrimonioAnual({
      horizonteMeses: 6,
      mesInicio: '2026-10',
      activosLiquidosInicialesCents: 100_000,
      ingresoMensualNetoCents: 2_000_000,
      gastoMensualCents: 1_000_000,
      deudas: [
        {
          id: 'prestamo',
          nombre: 'Crédito personal',
          saldoInicialCents: 400_000, // Patrimonio inicial = -300_000
          tasaAnualBps: 0,
          pagoMinimoMensualCents: 100_000,
        },
      ],
    });

    expect(res.curvaMensual.map((p) => p.mes)).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
    ]);
    expect(res.patrimonioNetoInicialCents).toBe(-300_000);
    // +1,000,000/mes -> ya en mes 1 sube a +700,000
    expect(res.mesesHastaPatrimonioPositivo).toBe(1);
    expect(res.mesLibertadDeudas).toBe(4);
  });

  it('deflacta el patrimonio con inflación anual del 5.00% y calcula erosión real', () => {
    const res = proyectarPatrimonioAnual({
      horizonteMeses: 12,
      activosLiquidosInicialesCents: 10_000_000, // $100,000
      ingresoMensualNetoCents: 1_000_000,
      gastoMensualCents: 1_000_000, // Ahorro nominal 0
      inflacionAnualBps: 500, // 5% anual
    });

    expect(res.patrimonioNetoFinalNominalCents).toBe(10_000_000);
    // $100,000 / 1.05 = $95,238.10 -> 9_523_810 centavos reales
    expect(res.patrimonioNetoFinalRealCents).toBe(9_523_810);
    expect(res.crecimientoPatrimonialNominalCents).toBe(0);
    expect(res.crecimientoPatrimonialRealCents).toBe(-476_190);
    expect(res.curvaMensual[11]?.indiceInflacionBps).toBe(10_500);
    expect(res.curvaMensual[11]?.erosionInflacionariaCents).toBe(476_190);
  });

  it('maneja meses deficitarios retirando de líquido, inversión y sobregiro sin perder identidad', () => {
    const res = proyectarPatrimonioAnual({
      horizonteMeses: 3,
      activosLiquidosInicialesCents: 100_000,
      activosInvertidosInicialesCents: 150_000,
      ingresoMensualNetoCents: 0,
      ingresosMensualesPorMesCents: [0, 0, 50_000],
      gastoMensualCents: 200_000,
      deudas: [
        {
          id: 'd1',
          nombre: 'Deuda',
          saldoInicialCents: 100_000,
          tasaAnualBps: 0,
          pagoMinimoMensualCents: 50_000,
        },
      ],
    });

    // Mes 1: ingreso 0 -> dti null (sin_ingresos), déficit 250_000 agota 100k líquido y 150k invertido -> 0 activos
    expect(res.curvaMensual[0]?.dtiBps).toBeNull();
    expect(res.curvaMensual[0]?.nivelDti).toBe('sin_ingresos');
    expect(res.curvaMensual[0]?.activosTotalesCents).toBe(0);
    // Mes 2: déficit otros 250_000 -> activosLiquidos = -250_000 (sobregiro)
    expect(res.curvaMensual[1]?.activosLiquidosCents).toBe(-250_000);
    // Mes 3: ingreso 50k, gasto 200k, deuda 0 (ya liquidada en mes 2) -> déficit 150k -> -400_000
    expect(res.curvaMensual[2]?.patrimonioNetoNominalCents).toBe(-400_000);
    // Inició en +150_000 (>= 0) aunque cayó a negativo por déficit
    expect(res.mesesHastaPatrimonioPositivo).toBe(0);
    expect(res.mesLibertadDeudas).toBe(2);

    // Si inicia negativo y cierra negativo, mesesHastaPatrimonioPositivo y mesLibertadDeudas son null
    const siempreNegativo = proyectarPatrimonioAnual({
      horizonteMeses: 2,
      activosLiquidosInicialesCents: 50_000,
      ingresoMensualNetoCents: 100_000,
      gastoMensualCents: 150_000,
      deudas: [
        {
          id: 'd2',
          nombre: 'Deuda grande',
          saldoInicialCents: 500_000,
          tasaAnualBps: 0,
          pagoMinimoMensualCents: 20_000,
        },
      ],
    });
    expect(siempreNegativo.patrimonioNetoInicialCents).toBe(-450_000);
    expect(siempreNegativo.mesesHastaPatrimonioPositivo).toBeNull();
    expect(siempreNegativo.mesLibertadDeudas).toBeNull();
  });

  it('rechaza parámetros inválidos con MoneyError, DateError o Error', () => {
    expect(() =>
      proyectarPatrimonioAnual({
        horizonteMeses: 0,
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
      }),
    ).toThrow(MoneyError);

    expect(() =>
      proyectarPatrimonioAnual({
        horizonteMeses: 61,
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
      }),
    ).toThrow(MoneyError);

    expect(() =>
      proyectarPatrimonioAnual({
        mesInicio: '2026-13',
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
      }),
    ).toThrow(DateError);

    expect(() =>
      proyectarPatrimonioAnual({
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
        porcentajeExcedenteAInversionBps: 10_001,
      }),
    ).toThrow(MoneyError);

    expect(() =>
      proyectarPatrimonioAnual({
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
        ingresosMensualesPorMesCents: [-1],
      }),
    ).toThrow(MoneyError);

    expect(() =>
      proyectarPatrimonioAnual({
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
        deudas: [
          {
            id: ' ',
            nombre: 'Inválida',
            saldoInicialCents: 10_000,
            tasaAnualBps: 100,
            pagoMinimoMensualCents: 1_000,
          },
        ],
      }),
    ).toThrow('Cada pasivo requiere un id no vacío');

    expect(() =>
      proyectarPatrimonioAnual({
        activosLiquidosInicialesCents: 0,
        ingresoMensualNetoCents: 100_000,
        gastoMensualCents: 50_000,
        deudas: [
          {
            id: 'dup',
            nombre: 'A',
            saldoInicialCents: 10_000,
            tasaAnualBps: 100,
            pagoMinimoMensualCents: 1_000,
          },
          {
            id: 'dup',
            nombre: 'B',
            saldoInicialCents: 10_000,
            tasaAnualBps: 100,
            pagoMinimoMensualCents: 1_000,
          },
        ],
      }),
    ).toThrow('Pasivo duplicado con id "dup"');
  });
});
