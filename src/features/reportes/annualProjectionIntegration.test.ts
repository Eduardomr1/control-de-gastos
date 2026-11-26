/**
 * Pruebas de integración entre el motor de volatilidad de ingresos
 * (`incomeVolatilityEngine`), el motor fiscal (`fiscalSummaryEngine`) y el motor
 * de proyección patrimonial anual (`annualProjectionEngine`).
 */

jest.mock('@/features/ingresos/screens/AgregarIngresoScreen', () => ({
  AgregarIngresoScreen: () => null,
}));
jest.mock('@/features/ingresos/hooks/useIngresos', () => ({
  useIngresos: jest.fn(),
}));
jest.mock('@/features/ingresos/api/ingresos.local', () => ({
  limpiarIngresos: jest.fn(),
  createIngreso: jest.fn(),
}));
jest.mock('./screens/ReportesScreen', () => ({
  ReportesScreen: () => null,
}));

import { analizarVolatilidadIngresos, type Income } from '@/features/ingresos';

import {
  TASA_IVA_GENERAL_BPS,
  evaluarResumenFiscalPeriodo,
  proyectarPatrimonioAnual,
  type GastoFiscalInput,
} from './index';

function crearIngreso(
  id: string,
  amountCents: number,
  fuente: string,
  occurredAt: string,
): Income {
  return {
    id,
    amountCents,
    currency: 'MXN',
    fuente,
    occurredAt,
    syncState: 'synced',
    updatedAt: occurredAt,
  };
}

describe('Integración reportes: volatilidad + resumen fiscal + proyección anual', () => {
  it('alimenta la proyección de 12 meses con línea base conservadora y beneficio fiscal mensual', () => {
    const historialIngresos: readonly Income[] = [
      crearIngreso('i1', 2_000_000, 'Sueldo', '2026-06-15T10:00:00-07:00'),
      crearIngreso('i2', 800_000, 'Freelance', '2026-06-25T10:00:00-07:00'),
      crearIngreso('i3', 2_000_000, 'Sueldo', '2026-07-15T10:00:00-07:00'),
      crearIngreso('i4', 1_200_000, 'Freelance', '2026-07-20T10:00:00-07:00'),
      crearIngreso('i5', 2_000_000, 'Sueldo', '2026-08-15T10:00:00-07:00'),
      crearIngreso('i6', 500_000, 'Freelance', '2026-08-22T10:00:00-07:00'),
      crearIngreso('i7', 2_000_000, 'Sueldo', '2026-09-15T10:00:00-07:00'),
      crearIngreso('i8', 1_500_000, 'Freelance', '2026-09-28T10:00:00-07:00'),
      crearIngreso('i9', 2_000_000, 'Sueldo', '2026-10-15T10:00:00-07:00'),
      crearIngreso('i10', 1_000_000, 'Freelance', '2026-10-25T10:00:00-07:00'),
      crearIngreso('i11', 2_000_000, 'Sueldo', '2026-11-15T10:00:00-07:00'),
      crearIngreso('i12', 1_000_000, 'Freelance', '2026-11-24T10:00:00-07:00'),
    ];

    const gastoEsencialMensualCents = 1_800_000;
    const volatilidad = analizarVolatilidadIngresos({
      ingresos: historialIngresos,
      gastoEsencialMensualCents,
      reservaActualCents: 3_000_000,
    });

    expect(volatilidad.confianzaMuestra).toBe('solida');
    expect(volatilidad.recomendacionColchon.ingresoConservadorMensualCents).toBeGreaterThan(
      gastoEsencialMensualCents,
    );

    const gastosMes: readonly GastoFiscalInput[] = [
      {
        amountCents: 580_000, // $5,000 base + $800 IVA (software deducible 100%)
        categoryId: 'software',
        occurredAt: '2026-11-10T12:00:00-07:00',
      },
      {
        amountCents: 1_220_000, // gasto operativo no deducible
        categoryId: 'vivienda',
        occurredAt: '2026-11-01T12:00:00-07:00',
      },
    ];

    const resumenFiscal = evaluarResumenFiscalPeriodo({
      gastos: gastosMes,
      reglas: [
        { categoryId: 'software', deducible: true, tasaIvaBps: TASA_IVA_GENERAL_BPS },
        { categoryId: 'vivienda', deducible: false, tasaIvaBps: 0 },
      ],
      tasaIsrBps: 3_000, // 30% ISR
      mes: '2026-11',
    });

    // $5,000 * 30% = $1,500 ISR + $800 IVA = $2,300 (230_000 centavos) de beneficio fiscal
    expect(resumenFiscal.beneficioFiscalTotalCents).toBe(230_000);

    const sinBeneficio = proyectarPatrimonioAnual({
      mesInicio: '2026-12',
      activosLiquidosInicialesCents: volatilidad.recomendacionColchon.reservaActualCents,
      ingresoMensualNetoCents:
        volatilidad.recomendacionColchon.ingresoConservadorMensualCents,
      gastoMensualCents: gastoEsencialMensualCents,
      deudas: [
        {
          id: 'tc-negocio',
          nombre: 'Tarjeta operativa',
          saldoInicialCents: 1_200_000,
          tasaAnualBps: 4_800,
          pagoMinimoMensualCents: 120_000,
        },
      ],
      abonoExtraMensualDeudaCents: 100_000,
      rendimientoAnualInversionBps: 900,
      inflacionAnualBps: 450,
    });

    const conBeneficioFiscal = proyectarPatrimonioAnual({
      mesInicio: '2026-12',
      activosLiquidosInicialesCents: volatilidad.recomendacionColchon.reservaActualCents,
      ingresoMensualNetoCents:
        volatilidad.recomendacionColchon.ingresoConservadorMensualCents,
      gastoMensualCents: gastoEsencialMensualCents,
      beneficioFiscalMensualCents: resumenFiscal.beneficioFiscalTotalCents,
      deudas: [
        {
          id: 'tc-negocio',
          nombre: 'Tarjeta operativa',
          saldoInicialCents: 1_200_000,
          tasaAnualBps: 4_800,
          pagoMinimoMensualCents: 120_000,
        },
      ],
      abonoExtraMensualDeudaCents: 100_000,
      rendimientoAnualInversionBps: 900,
      inflacionAnualBps: 450,
    });

    expect(conBeneficioFiscal.mesLibertadDeudas).not.toBeNull();
    expect(conBeneficioFiscal.totalIngresosProyectadosCents).toBe(
      sinBeneficio.totalIngresosProyectadosCents + 12 * 230_000,
    );
    expect(conBeneficioFiscal.patrimonioNetoFinalNominalCents).toBeGreaterThan(
      sinBeneficio.patrimonioNetoFinalNominalCents + 12 * 230_000,
    );
    expect(conBeneficioFiscal.patrimonioNetoFinalRealCents).toBeGreaterThan(
      sinBeneficio.patrimonioNetoFinalRealCents,
    );
  });

  it('consume la serie histórica mensual de ingresos directamente en la proyección de patrimonio', () => {
    const volatilidad = analizarVolatilidadIngresos({
      ingresos: [
        crearIngreso('a', 1_500_000, 'Freelance', '2026-09-10T12:00:00-07:00'),
        crearIngreso('b', 2_500_000, 'Freelance', '2026-10-10T12:00:00-07:00'),
        crearIngreso('c', 2_000_000, 'Freelance', '2026-11-10T12:00:00-07:00'),
      ],
    });

    const serieIngresos = volatilidad.historialMensual.map((m) => m.totalCents);
    const proyeccion = proyectarPatrimonioAnual({
      horizonteMeses: serieIngresos.length,
      activosLiquidosInicialesCents: 500_000,
      ingresoMensualNetoCents: volatilidad.ingresoBasePonderadoCents,
      ingresosMensualesPorMesCents: serieIngresos,
      gastoMensualCents: 1_200_000,
      porcentajeExcedenteAInversionBps: 0,
    });

    expect(proyeccion.totalIngresosProyectadosCents).toBe(
      volatilidad.totalIngresosCents,
    );
    // 500k + (1.5M + 2.5M + 2.0M) - 3 * 1.2M = 500k + 6.0M - 3.6M = 2_900_000 exactos
    expect(proyeccion.patrimonioNetoFinalNominalCents).toBe(2_900_000);
  });
});
