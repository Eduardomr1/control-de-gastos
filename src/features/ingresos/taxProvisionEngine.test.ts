/**
 * Pruebas unitarias y de integración para el motor de provisión fiscal y reserva
 * de ingresos (`TaxProvisionEngine`): RESICO, ISR progresivo, desglose y
 * retenciones de IVA, asignación multidepósito en subcuentas, conciliación
 * trimestral e integración con `IncomeVolatilityEngine` y `fiscalSummaryEngine`.
 */

jest.mock('./screens/AgregarIngresoScreen', () => ({
  AgregarIngresoScreen: () => null,
}));
jest.mock('./hooks/useIngresos', () => ({
  useIngresos: jest.fn(),
}));
jest.mock('./api/ingresos.local', () => ({
  limpiarIngresos: jest.fn(),
  createIngreso: jest.fn(),
}));
jest.mock('@/features/reportes/screens/ReportesScreen', () => ({
  ReportesScreen: () => null,
}));

import { evaluarResumenFiscalPeriodo } from '@/features/reportes';
import { DateError } from '@/shared/lib/date';
import { MoneyError, sumCents } from '@/shared/lib/money';

import {
  LIMITE_ANUAL_RESICO_CENTS,
  TABLA_ISR_PROGRESIVO_MENSUAL_DEFAULT,
  TABLA_RESICO_ANUAL_DEFAULT,
  TABLA_RESICO_MENSUAL_DEFAULT,
  TASA_IVA_EXENTO_BPS,
  TASA_IVA_FRONTERA_BPS,
  TASA_IVA_GENERAL_BPS,
  TASA_RETENCION_ISR_HONORARIOS_PM_BPS,
  TASA_RETENCION_ISR_RESICO_PM_BPS,
  TaxProvisionEngine,
  analizarVolatilidadIngresos,
  asignarReservaFiscalMultiDeposito,
  calcularIsrPorRegimen,
  conciliarAjusteTrimestralFiscal,
  desglosarIngresoConIva,
  estimarProvisionFiscal,
  integrarProvisionFiscalConVolatilidad,
  type Income,
  type IngresoFiscalInput,
  type TramoIsrProgresivo,
  type TramoResico,
} from './index';

function crearIngreso(
  overrides: Partial<Income> & { amountCents: number; occurredAt: string },
): Income {
  return {
    id: `inc-${overrides.occurredAt}-${overrides.amountCents}`,
    currency: 'MXN',
    fuente: 'Freelance',
    syncState: 'synced',
    updatedAt: overrides.occurredAt,
    ...overrides,
  };
}

describe('TaxProvisionEngine', () => {
  describe('desglosarIngresoConIva', () => {
    it('desglosa ingreso bruto con IVA 16% conservando centavos exactos', () => {
      const res = desglosarIngresoConIva(1_160_000);
      expect(res).toEqual({
        montoOriginalCents: 1_160_000,
        modoMonto: 'bruto_con_iva',
        subtotalCents: 1_000_000,
        ivaTrasladadoCents: 160_000,
        totalFacturadoCents: 1_160_000,
        tasaIvaBps: TASA_IVA_GENERAL_BPS,
        retencionIsrCents: 0,
        retencionIvaCents: 0,
        flujoEfectivoRecibidoCents: 1_160_000,
      });
    });

    it('calcula IVA sobre subtotal en modo subtotal_sin_iva y soporta frontera/exento', () => {
      const subtotalGeneral = desglosarIngresoConIva(1_000_000, {
        modoMonto: 'subtotal_sin_iva',
        tasaIvaBps: TASA_IVA_GENERAL_BPS,
      });
      expect(subtotalGeneral.totalFacturadoCents).toBe(1_160_000);
      expect(subtotalGeneral.ivaTrasladadoCents).toBe(160_000);

      const frontera = desglosarIngresoConIva(108_000, {
        tasaIvaBps: TASA_IVA_FRONTERA_BPS,
      });
      expect(frontera.subtotalCents).toBe(100_000);
      expect(frontera.ivaTrasladadoCents).toBe(8_000);

      const exento = desglosarIngresoConIva(250_000, {
        tasaIvaBps: TASA_IVA_EXENTO_BPS,
      });
      expect(exento.subtotalCents).toBe(250_000);
      expect(exento.ivaTrasladadoCents).toBe(0);
      expect(exento.totalFacturadoCents).toBe(250_000);

      const cero = desglosarIngresoConIva(0);
      expect(cero.totalFacturadoCents).toBe(0);
      expect(cero.flujoEfectivoRecibidoCents).toBe(0);
    });

    it('conserva subtotal + iva === totalFacturado en barrido de centavos impares', () => {
      for (let bruto = 0; bruto <= 250; bruto += 1) {
        const d = desglosarIngresoConIva(bruto, { tasaIvaBps: 1_600 });
        expect(d.subtotalCents + d.ivaTrasladadoCents).toBe(bruto);
        expect(d.flujoEfectivoRecibidoCents).toBe(bruto);
      }
    });

    it('aplica retenciones automáticas de Persona Moral para RESICO (1.25% ISR + 2/3 IVA) y progresivo (10% ISR + 2/3 IVA)', () => {
      const resicoPm = desglosarIngresoConIva(1_000_000, {
        regimen: 'resico',
        modoMonto: 'subtotal_sin_iva',
        tasaIvaBps: TASA_IVA_GENERAL_BPS,
        aplicaRetencionPersonaMoral: true,
      });
      // ISR: 1.25% de $10,000 = $125.00 (12_500); IVA ret: 2/3 de $1,600 = $1,066.67 (106_667)
      expect(resicoPm.retencionIsrCents).toBe(12_500);
      expect(resicoPm.retencionIvaCents).toBe(106_667);
      expect(resicoPm.flujoEfectivoRecibidoCents).toBe(
        1_160_000 - 12_500 - 106_667,
      );

      const honorariosPm = desglosarIngresoConIva(1_160_000, {
        regimen: 'progresivo',
        modoMonto: 'bruto_con_iva',
        tasaIvaBps: TASA_IVA_GENERAL_BPS,
        aplicaRetencionPersonaMoral: true,
      });
      // ISR: 10.00% de $10,000 = $1,000.00 (100_000); IVA ret: 106_667
      expect(honorariosPm.retencionIsrCents).toBe(100_000);
      expect(honorariosPm.retencionIvaCents).toBe(106_667);
      expect(honorariosPm.flujoEfectivoRecibidoCents).toBe(
        1_160_000 - 100_000 - 106_667,
      );

      const tasaFijaPm = desglosarIngresoConIva(1_160_000, {
        regimen: 'tasa_fija',
        tasaIvaBps: TASA_IVA_GENERAL_BPS,
        aplicaRetencionPersonaMoral: true,
      });
      expect(tasaFijaPm.retencionIsrCents).toBe(0);
      expect(tasaFijaPm.retencionIvaCents).toBe(106_667);
    });

    it('acepta tasas y montos directos de retención y rechaza valores inválidos', () => {
      const personalizado = desglosarIngresoConIva(1_160_000, {
        tasaIvaBps: 1_600,
        tasaRetencionIsrBps: 200,
        tasaRetencionIvaSobreIvaBps: 5_000,
      });
      expect(personalizado.retencionIsrCents).toBe(20_000);
      expect(personalizado.retencionIvaCents).toBe(80_000);

      const directo = desglosarIngresoConIva(1_160_000, {
        tasaIvaBps: 1_600,
        isrRetenidoDirectoCents: 15_000,
        ivaRetenidoDirectoCents: 60_000,
      });
      expect(directo.retencionIsrCents).toBe(15_000);
      expect(directo.retencionIvaCents).toBe(60_000);
      expect(directo.flujoEfectivoRecibidoCents).toBe(1_085_000);

      const sinIvaConTasaRetIva = desglosarIngresoConIva(500_000, {
        tasaIvaBps: 0,
        tasaRetencionIvaSobreIvaBps: 6_667,
      });
      expect(sinIvaConTasaRetIva.retencionIvaCents).toBe(0);

      expect(() => desglosarIngresoConIva(-1)).toThrow(MoneyError);
      expect(() => desglosarIngresoConIva(10.5)).toThrow(MoneyError);
      expect(() => desglosarIngresoConIva(100_000, { tasaIvaBps: 10_001 })).toThrow(
        MoneyError,
      );
      expect(() =>
        desglosarIngresoConIva(100_000, { tasaRetencionIsrBps: -1 }),
      ).toThrow(MoneyError);
      expect(() =>
        desglosarIngresoConIva(100_000, { tasaRetencionIvaSobreIvaBps: 10_001 }),
      ).toThrow(MoneyError);
      expect(() =>
        desglosarIngresoConIva(100_000, { isrRetenidoDirectoCents: 200_000 }),
      ).toThrow(MoneyError);
      expect(() =>
        desglosarIngresoConIva(116_000, {
          tasaIvaBps: 1_600,
          ivaRetenidoDirectoCents: 16_001,
        }),
      ).toThrow(MoneyError);
      expect(() =>
        desglosarIngresoConIva(116_000, {
          tasaIvaBps: 1_600,
          isrRetenidoDirectoCents: 105_000,
          ivaRetenidoDirectoCents: 15_000,
        }),
      ).toThrow(MoneyError);
      expect(() =>
        desglosarIngresoConIva(Number.MAX_SAFE_INTEGER, {
          modoMonto: 'subtotal_sin_iva',
          tasaIvaBps: 1_600,
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('calcularIsrPorRegimen', () => {
    it('evalúa los 5 tramos mensuales de RESICO y sus fronteras exactas', () => {
      expect(TABLA_RESICO_MENSUAL_DEFAULT).toHaveLength(5);
      expect(TABLA_RESICO_ANUAL_DEFAULT).toHaveLength(5);
      expect(TASA_RETENCION_ISR_RESICO_PM_BPS).toBe(125);
      expect(TASA_RETENCION_ISR_HONORARIOS_PM_BPS).toBe(1_000);

      const cero = calcularIsrPorRegimen({ baseGravableCents: 0, regimen: 'resico' });
      expect(cero.isrCausadoCents).toBe(0);
      expect(cero.tasaMarginalBps).toBe(0);
      expect(cero.tasaEfectivaIsrBps).toBe(0);

      const tramo1 = calcularIsrPorRegimen({
        baseGravableCents: 2_500_000,
        regimen: 'resico',
      });
      expect(tramo1.tasaMarginalBps).toBe(100);
      expect(tramo1.isrCausadoCents).toBe(25_000);
      expect(tramo1.tramoAplicadoIndice).toBe(0);

      const tramo2 = calcularIsrPorRegimen({
        baseGravableCents: 2_500_001,
        regimen: 'resico',
      });
      expect(tramo2.tasaMarginalBps).toBe(110);
      expect(tramo2.isrCausadoCents).toBe(27_500);
      expect(tramo2.tramoAplicadoIndice).toBe(1);
      expect(tramo2.limiteInferiorTramoCents).toBe(2_500_001);

      const tramo3 = calcularIsrPorRegimen({
        baseGravableCents: 6_000_000,
        regimen: 'resico',
      });
      expect(tramo3.tasaMarginalBps).toBe(150);
      expect(tramo3.isrCausadoCents).toBe(90_000);

      const tramo4 = calcularIsrPorRegimen({
        baseGravableCents: 10_000_000,
        regimen: 'resico',
      });
      expect(tramo4.tasaMarginalBps).toBe(200);
      expect(tramo4.isrCausadoCents).toBe(200_000);

      const tramo5 = calcularIsrPorRegimen({
        baseGravableCents: 25_000_000,
        regimen: 'resico',
      });
      expect(tramo5.tasaMarginalBps).toBe(250);
      expect(tramo5.isrCausadoCents).toBe(625_000);
      expect(tramo5.excedeLimiteResico).toBe(false);
      expect(tramo5.proyeccionAnualExcedeLimiteResico).toBe(false);
    });

    it('detecta límite anual RESICO de $3.5M MXN y escala tabla trimestral y anual', () => {
      // $300,000 en 1 mes: proyectado anual ($3.6M) > $3.5M pero real acumulado <= $3.5M
      const proyeccionAlta = calcularIsrPorRegimen({
        baseGravableCents: 30_000_000,
        regimen: 'resico',
        mesesPeriodo: 1,
      });
      expect(proyeccionAlta.excedeLimiteResico).toBe(false);
      expect(proyeccionAlta.proyeccionAnualExcedeLimiteResico).toBe(true);
      expect(proyeccionAlta.isrCausadoCents).toBe(750_000);

      // Escalamiento trimestral (3 meses): $75,000 sigue al 1.00%, $75,000.01 sube a 1.10%
      const resicoQ1 = calcularIsrPorRegimen({
        baseGravableCents: 7_500_000,
        regimen: 'resico',
        mesesPeriodo: 3,
      });
      expect(resicoQ1.tasaMarginalBps).toBe(100);
      expect(resicoQ1.isrCausadoCents).toBe(75_000);

      const resicoQ2 = calcularIsrPorRegimen({
        baseGravableCents: 7_500_001,
        regimen: 'resico',
        mesesPeriodo: 3,
      });
      expect(resicoQ2.tasaMarginalBps).toBe(110);

      // Anual (12 meses) superando $3.5M
      const anualExcedido = calcularIsrPorRegimen({
        baseGravableCents: LIMITE_ANUAL_RESICO_CENTS + 10_000_000,
        regimen: 'resico',
        mesesPeriodo: 12,
      });
      expect(anualExcedido.excedeLimiteResico).toBe(true);
      expect(anualExcedido.proyeccionAnualExcedeLimiteResico).toBe(true);
      expect(anualExcedido.tasaMarginalBps).toBe(250);
    });

    it('calcula ISR progresivo por tramos SAT sin brechas de centavo y escala multi-mes', () => {
      expect(TABLA_ISR_PROGRESIVO_MENSUAL_DEFAULT).toHaveLength(11);

      const cero = calcularIsrPorRegimen({
        baseGravableCents: 0,
        regimen: 'progresivo',
      });
      expect(cero.isrCausadoCents).toBe(0);

      const borde1 = calcularIsrPorRegimen({
        baseGravableCents: 74_604,
        regimen: 'progresivo',
      });
      expect(borde1.tramoAplicadoIndice).toBe(0);
      expect(borde1.isrCausadoCents).toBe(1_432);

      const borde2 = calcularIsrPorRegimen({
        baseGravableCents: 74_605,
        regimen: 'progresivo',
      });
      expect(borde2.tramoAplicadoIndice).toBe(1);
      expect(borde2.cuotaFijaAplicadaCents).toBe(1_432);
      expect(borde2.excedenteLimiteInferiorCents).toBe(0);
      expect(borde2.isrCausadoCents).toBe(1_432);

      // $25,000.00 -> tramo 6 (índice 5): cuota 164_018 + (2_500_000 - 1_548_772)*2136/10000 = 164_018 + 203_182 = 367_200
      const medio = calcularIsrPorRegimen({
        baseGravableCents: 2_500_000,
        regimen: 'progresivo',
      });
      expect(medio.tramoAplicadoIndice).toBe(5);
      expect(medio.tasaMarginalBps).toBe(2_136);
      expect(medio.isrCausadoCents).toBe(367_200);
      expect(medio.tasaEfectivaIsrBps).toBe(1_469);

      // Tramo máximo 35.00%
      const alto = calcularIsrPorRegimen({
        baseGravableCents: 40_000_000,
        regimen: 'progresivo',
      });
      expect(alto.tramoAplicadoIndice).toBe(10);
      expect(alto.tasaMarginalBps).toBe(3_500);
      expect(alto.isrCausadoCents).toBe(12_632_085);

      // Escalado trimestral (3 meses) sin huecos entre 74_604*3 = 223_812 y 223_813
      const qBorde = calcularIsrPorRegimen({
        baseGravableCents: 223_813,
        regimen: 'progresivo',
        mesesPeriodo: 3,
      });
      expect(qBorde.tramoAplicadoIndice).toBe(1);
      expect(qBorde.limiteInferiorTramoCents).toBe(223_813);
      expect(qBorde.isrCausadoCents).toBe(1_432 * 3);
    });

    it('soporta tasa_fija, exento, tablas personalizadas y valida errores de configuración', () => {
      const fija = calcularIsrPorRegimen({
        baseGravableCents: 1_000_000,
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 2_000,
      });
      expect(fija.isrCausadoCents).toBe(200_000);
      expect(fija.tasaMarginalBps).toBe(2_000);
      expect(fija.tasaEfectivaIsrBps).toBe(2_000);

      const fijaCero = calcularIsrPorRegimen({
        baseGravableCents: 0,
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 2_000,
      });
      expect(fijaCero.isrCausadoCents).toBe(0);
      expect(fijaCero.tasaMarginalBps).toBe(0);

      const exento = calcularIsrPorRegimen({
        baseGravableCents: 5_000_000,
        regimen: 'exento',
      });
      expect(exento.isrCausadoCents).toBe(0);
      expect(exento.tasaEfectivaIsrBps).toBe(0);

      const customResico: readonly TramoResico[] = [
        { limiteSuperiorCents: 1_000_000, tasaBps: 50 },
        { limiteSuperiorCents: null, tasaBps: 150 },
      ];
      const resCustom = calcularIsrPorRegimen({
        baseGravableCents: 2_500_000,
        regimen: 'resico',
        mesesPeriodo: 2,
        tablaResico: customResico,
      });
      expect(resCustom.tasaMarginalBps).toBe(150);
      expect(resCustom.isrCausadoCents).toBe(37_500);

      expect(() =>
        calcularIsrPorRegimen({ baseGravableCents: 100_000, regimen: 'tasa_fija' }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100_000,
          regimen: 'resico',
          mesesPeriodo: 0,
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100_000,
          regimen: 'resico',
          mesesPeriodo: 13,
        }),
      ).toThrow(MoneyError);

      // Validaciones de tablas personalizadas inválidas
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'resico',
          tablaResico: [],
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'resico',
          tablaResico: [
            { limiteSuperiorCents: null, tasaBps: 100 },
            { limiteSuperiorCents: 200, tasaBps: 200 },
          ],
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'resico',
          tablaResico: [
            { limiteSuperiorCents: 500, tasaBps: 100 },
            { limiteSuperiorCents: 500, tasaBps: 200 },
          ],
        }),
      ).toThrow(MoneyError);

      const progInvalidaNoCero: readonly TramoIsrProgresivo[] = [
        {
          limiteInferiorCents: 100,
          limiteSuperiorCents: null,
          cuotaFijaCents: 0,
          tasaExcedenteBps: 100,
        },
      ];
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'progresivo',
          tablaProgresiva: progInvalidaNoCero,
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'progresivo',
          tablaProgresiva: [],
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'progresivo',
          tablaProgresiva: [
            {
              limiteInferiorCents: 0,
              limiteSuperiorCents: null,
              cuotaFijaCents: 0,
              tasaExcedenteBps: 100,
            },
            {
              limiteInferiorCents: 100,
              limiteSuperiorCents: null,
              cuotaFijaCents: 10,
              tasaExcedenteBps: 200,
            },
          ],
        }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularIsrPorRegimen({
          baseGravableCents: 100,
          regimen: 'progresivo',
          tablaProgresiva: [
            {
              limiteInferiorCents: 0,
              limiteSuperiorCents: 500,
              cuotaFijaCents: 0,
              tasaExcedenteBps: 100,
            },
            {
              limiteInferiorCents: 500,
              limiteSuperiorCents: 400,
              cuotaFijaCents: 5,
              tasaExcedenteBps: 200,
            },
          ],
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('estimarProvisionFiscal', () => {
    it('maneja lista vacía y registros borrados suavemente conservando saldo a favor de IVA', () => {
      const res = estimarProvisionFiscal({
        ingresos: [
          {
            amountCents: 1_000_000,
            occurredAt: '2026-10-15T10:00:00-07:00',
            deletedAt: '2026-10-16T10:00:00-07:00',
          },
        ],
        regimen: 'resico',
        ivaAcreditableCents: 80_000,
      });

      expect(res.cantidadIngresosEvaluados).toBe(0);
      expect(res.isrCausadoCents).toBe(0);
      expect(res.ivaNetoPorPagarCents).toBe(0);
      expect(res.saldoAFavorIvaCents).toBe(80_000);
      expect(res.ingresoNetoDisponibleCents).toBe(0);
      expect(res.tasaEfectivaIsrBps).toBe(0);
      expect(res.tasaEfectivaProvisionSobreFlujoBps).toBe(0);
      expect(res.tasaEfectivaCargaTotalBps).toBe(0);
    });

    it('filtra por mes local respetando BUG-002 (23:50 -07:00) y calcula RESICO + IVA + retenciones', () => {
      const ingresos: readonly IngresoFiscalInput[] = [
        // 23:50 del 30 de septiembre en Culiacán -> es septiembre aunque sea 1 oct UTC
        {
          id: 'sep-pm',
          amountCents: 2_000_000,
          fuente: 'Freelance PM',
          occurredAt: '2026-09-30T23:50:00-07:00',
          modoMonto: 'subtotal_sin_iva',
          tasaIvaBps: TASA_IVA_GENERAL_BPS,
          aplicaRetencionPersonaMoral: true,
        },
        // Mismo mes, cliente persona física (sin retención)
        {
          id: 'sep-pf',
          amountCents: 1_160_000,
          fuente: 'Consultoría PF',
          occurredAt: '2026-09-12T10:00:00-07:00',
          modoMonto: 'bruto_con_iva',
          tasaIvaBps: TASA_IVA_GENERAL_BPS,
        },
        // Reembolso exento de ISR en mismo mes
        {
          id: 'sep-exento',
          amountCents: 200_000,
          fuente: 'Reembolso viáticos',
          occurredAt: '2026-09-18T10:00:00-07:00',
          exentoIsr: true,
        },
        // Octubre (debe ignorarse al filtrar mes 2026-09)
        {
          id: 'oct-1',
          amountCents: 5_000_000,
          occurredAt: '2026-10-01T09:00:00-07:00',
        },
      ];

      const res = estimarProvisionFiscal({
        ingresos,
        regimen: 'resico',
        mes: '2026-09',
        deduccionesAutorizadasCents: 500_000, // RESICO ignora deducciones en ISR
        ivaAcreditableCents: 80_000,
      });

      expect(res.mes).toBe('2026-09');
      expect(res.cantidadIngresosEvaluados).toBe(3);
      // Subtotal gravable ISR = $20,000 + $10,000 = $30,000 (3_000_000); exento = 200_000
      expect(res.ingresoGravableIsrBrutoCents).toBe(3_000_000);
      expect(res.ingresosExentosIsrCents).toBe(200_000);
      expect(res.ingresoSubtotalTotalCents).toBe(3_200_000);
      expect(res.deduccionesAplicadasIsrCents).toBe(0);
      expect(res.deduccionesIgnoradasResicoCents).toBe(500_000);
      // $30,000 en RESICO entra en tramo 2 ($25k-$50k -> 1.10% = 110 bps) -> ISR = 33_000
      expect(res.tasaMarginalIsrBps).toBe(110);
      expect(res.isrCausadoCents).toBe(33_000);
      // Retención ISR PM: 1.25% de $20,000 = 25_000 -> neto por pagar ISR = 8_000
      expect(res.isrRetenidoTotalCents).toBe(25_000);
      expect(res.isrNetoPorPagarCents).toBe(8_000);
      expect(res.saldoAFavorIsrCents).toBe(0);
      // IVA trasladado: $3,200 + $1,600 = $4,800 (480_000)
      // IVA retenido PM: 2/3 de 320_000 = 213_333; IVA acreditable = 80_000
      // IVA neto por pagar = 480_000 - 213_333 - 80_000 = 186_667
      expect(res.ivaTrasladadoTotalCents).toBe(480_000);
      expect(res.ivaRetenidoTotalCents).toBe(213_333);
      expect(res.ivaNetoPorPagarCents).toBe(186_667);
      expect(res.provisionTotalPorPagarCents).toBe(8_000 + 186_667);
      // Identidad de conservación exacta en efectivo
      expect(
        res.ingresoNetoDisponibleCents + res.provisionTotalPorPagarCents,
      ).toBe(res.flujoEfectivoRecibidoCents);
      expect(res.ingresoNetoTrasIsrCents).toBe(3_200_000 - 33_000);
      // 33_000 / 3_200_000 = 103.125 bps -> 103 bps
      expect(res.tasaEfectivaIsrBps).toBe(103);
      expect(res.tasaEfectivaSobreBaseBps).toBe(110);
    });

    it('aplica deducciones en régimen progresivo y reporta saldo a favor cuando retenciones superan ISR', () => {
      const res = estimarProvisionFiscal({
        ingresos: [
          {
            amountCents: 1_500_000,
            occurredAt: '2026-08-15T10:00:00-07:00',
            aplicaRetencionPersonaMoral: true, // 10% = 150_000 retenidos
          },
        ],
        regimen: 'progresivo',
        deduccionesAutorizadasCents: 500_000, // base = 1_000_000 ($10,000)
      });

      // Base $10,000 (1_000_000) en tramo 3 (633_206..1_112_801):
      // 37_183 + roundHalfUp((1_000_000 - 633_206)*1088/10000) = 37_183 + 39_907 = 77_090
      expect(res.baseGravableIsrCents).toBe(1_000_000);
      expect(res.isrCausadoCents).toBe(77_090);
      expect(res.isrRetenidoTotalCents).toBe(150_000);
      expect(res.isrNetoPorPagarCents).toBe(0);
      expect(res.saldoAFavorIsrCents).toBe(150_000 - 77_090);
      expect(res.provisionTotalPorPagarCents).toBe(0);
      expect(res.ingresoNetoDisponibleCents).toBe(res.flujoEfectivoRecibidoCents);

      const retDefaults = estimarProvisionFiscal({
        ingresos: [{ amountCents: 1_160_000, occurredAt: '2026-08-15T10:00:00-07:00' }],
        regimen: 'resico',
        tasaIvaDefaultBps: 1_600,
        tasaRetencionIsrDefaultBps: 125,
        tasaRetencionIvaSobreIvaDefaultBps: 5_000,
      });
      expect(retDefaults.isrRetenidoTotalCents).toBe(12_500);
      expect(retDefaults.ivaRetenidoTotalCents).toBe(80_000);
    });

    it('rechaza DateError al filtrar sin occurredAt o con MonthKey inválido', () => {
      expect(() =>
        estimarProvisionFiscal({
          ingresos: [{ amountCents: 100_000 }],
          regimen: 'resico',
          mes: '2026-09',
        }),
      ).toThrow(DateError);

      expect(() =>
        estimarProvisionFiscal({
          ingresos: [],
          regimen: 'resico',
          mes: '2026-13',
        }),
      ).toThrow(DateError);

      expect(() =>
        estimarProvisionFiscal({
          ingresos: [{ amountCents: 100_000, occurredAt: '2026-09-10T10:00:00' }],
          regimen: 'resico',
        }),
      ).toThrow(DateError);
    });
  });

  describe('asignarReservaFiscalMultiDeposito', () => {
    it('reparte reserva consolidada entre múltiples depósitos y subcuentas sin deriva de centavos', () => {
      const asignacion = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'dep-1',
            amountCents: 1_160_003,
            fuente: 'Cliente A',
            occurredAt: '2026-11-05T10:00:00-07:00',
            tasaIvaBps: 1_600,
            aplicaRetencionPersonaMoral: true,
          },
          {
            id: 'dep-2',
            amountCents: 1_740_005,
            fuente: 'Cliente B',
            occurredAt: '2026-11-18T10:00:00-07:00',
            tasaIvaBps: 1_600,
          },
          {
            id: 'dep-3',
            amountCents: 500_000,
            fuente: 'Regalo familiar',
            occurredAt: '2026-11-22T10:00:00-07:00',
            exentoIsr: true,
          },
        ],
        regimen: 'resico',
        ivaAcreditableCents: 40_000,
        margenContingenciaBps: 1_000, // +10% del ISR causado a contingencia
      });

      expect(asignacion.invarianteConservacionCentavosValido).toBe(true);
      expect(asignacion.deficitLiquidezApartadoCents).toBe(0);
      expect(asignacion.asignacionPorDeposito).toHaveLength(3);
      expect(asignacion.distribucionSubcuentas).toHaveLength(3);

      const sumaDepositos = sumCents(
        asignacion.asignacionPorDeposito.map((d) => d.apartadoTotalCents),
      );
      const sumaSubcuentas = sumCents(
        asignacion.distribucionSubcuentas.map((s) => s.montoTransferidoCents),
      );
      expect(sumaDepositos).toBe(asignacion.totalApartadoAsignadoCents);
      expect(sumaSubcuentas).toBe(asignacion.totalApartadoAsignadoCents);
      expect(
        asignacion.totalNetoLibreDepositosCents +
          asignacion.totalApartadoAsignadoCents,
      ).toBe(asignacion.provision.flujoEfectivoRecibidoCents);

      // El regalo exento sin IVA no debe cargar IVA ni ISR cuando los otros depósitos cubren todo
      const depRegalo = asignacion.asignacionPorDeposito[2]!;
      expect(depRegalo.apartadoIvaCents).toBe(0);
      expect(depRegalo.apartadoIsrCents).toBe(0);
    });

    it('descuenta saldos previos de subcuentas, soporta aplicarSaldoPrevioComoCobertura=false y maneja déficit de liquidez', () => {
      const cubierto = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'dep-1',
            amountCents: 2_000_000,
            occurredAt: '2026-11-10T10:00:00-07:00',
          },
        ],
        regimen: 'resico', // ISR 1% = 20_000
        saldoPrevioIsrCents: 35_000, // excedente previo de 15_000
      });
      expect(cubierto.transferenciaRequeridaTotalCents).toBe(0);
      expect(cubierto.totalApartadoAsignadoCents).toBe(0);
      expect(cubierto.excedentePrevioSubcuentasCents).toBe(15_000);
      expect(cubierto.distribucionSubcuentas[0]?.saldoFinalCents).toBe(35_000);

      const sinCoberturaPrevia = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'dep-1',
            amountCents: 2_000_000,
            occurredAt: '2026-11-10T10:00:00-07:00',
          },
        ],
        regimen: 'resico',
        saldoPrevioIsrCents: 35_000,
        aplicarSaldoPrevioComoCobertura: false,
      });
      expect(sinCoberturaPrevia.transferenciaRequeridaTotalCents).toBe(20_000);
      expect(sinCoberturaPrevia.totalApartadoAsignadoCents).toBe(20_000);
      expect(sinCoberturaPrevia.distribucionSubcuentas[0]?.saldoFinalCents).toBe(
        55_000,
      );

      // Déficit de liquidez + redistribución por tope de capacidad entre depósitos desiguales
      // Depósito 1 recibe $1,000 con tasa_fija 90% ISR = $900 + margen 20% ISR = $180 -> requerido $1,080 > $1,000 cash
      const deficit = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'dep-chico',
            amountCents: 100_000,
            occurredAt: '2026-11-10T10:00:00-07:00',
          },
        ],
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 9_000,
        margenContingenciaBps: 2_000,
      });
      expect(deficit.invarianteConservacionCentavosValido).toBe(true);
      expect(deficit.totalApartadoAsignadoCents).toBe(100_000);
      expect(deficit.deficitLiquidezApartadoCents).toBe(8_000);
      expect(deficit.totalNetoLibreDepositosCents).toBe(0);

      // Rebalanceo cuando un depósito queda saturado por su capacidad y el resto absorbe el apartado
      const rebalanceo = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'dep-saturado',
            amountCents: 100_000,
            occurredAt: '2026-11-01T10:00:00-07:00',
            tasaIvaBps: 1_600,
            isrRetenidoDirectoCents: 80_000, // deja solo 20_000 líquidos
          },
          {
            id: 'dep-holgado',
            amountCents: 500_000,
            occurredAt: '2026-11-15T10:00:00-07:00',
            tasaIvaBps: 0,
          },
        ],
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 5_000, // ISR = 293_104 - 80_000 ret = 213_104 neto
      });
      expect(rebalanceo.invarianteConservacionCentavosValido).toBe(true);
      for (const dep of rebalanceo.asignacionPorDeposito) {
        expect(dep.apartadoTotalCents).toBeLessThanOrEqual(
          dep.flujoEfectivoRecibidoCents,
        );
        expect(dep.netoLibreDepositoCents).toBeGreaterThanOrEqual(0);
      }
    });

    it('soporta subcuentas personalizadas y valida pesos y conflictos', () => {
      const custom = asignarReservaFiscalMultiDeposito({
        ingresos: [
          {
            id: 'd1',
            amountCents: 1_160_000,
            occurredAt: '2026-11-10T10:00:00-07:00',
            tasaIvaBps: 1_600,
          },
          {
            id: 'd2',
            amountCents: 1_160_000,
            occurredAt: '2026-11-20T10:00:00-07:00',
            tasaIvaBps: 1_600,
          },
        ],
        regimen: 'resico',
        subcuentasPersonalizadas: [
          {
            id: 'sat-corriente',
            nombre: 'Cuenta SAT corriente',
            pesoBps: 7_000,
            saldoPrevioCents: 10_000,
          },
          {
            id: 'cetes-fiscal',
            nombre: 'CETES provisión anual',
            pesoBps: 3_000,
          },
        ],
      });

      expect(custom.invarianteConservacionCentavosValido).toBe(true);
      expect(custom.distribucionSubcuentas).toHaveLength(2);
      expect(custom.distribucionSubcuentas[0]?.tipo).toBe('personalizada');
      expect(custom.distribucionSubcuentas[0]?.saldoPrevioCents).toBe(10_000);
      expect(
        sumCents(
          custom.asignacionPorDeposito.map(
            (d) => d.apartadoPorSubcuentaCents['sat-corriente'] ?? 0,
          ),
        ),
      ).toBe(custom.distribucionSubcuentas[0]?.montoTransferidoCents);

      expect(() =>
        asignarReservaFiscalMultiDeposito({
          ingresos: [],
          regimen: 'resico',
          subcuentasPersonalizadas: [],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        asignarReservaFiscalMultiDeposito({
          ingresos: [],
          regimen: 'resico',
          subcuentasPersonalizadas: [
            { id: 'a', nombre: 'A', pesoBps: 5_000 },
            { id: 'b', nombre: 'B', pesoBps: 4_000 },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        asignarReservaFiscalMultiDeposito({
          ingresos: [],
          regimen: 'resico',
          subcuentasPersonalizadas: [
            { id: 'dup', nombre: 'A', pesoBps: 5_000 },
            { id: 'dup', nombre: 'B', pesoBps: 5_000 },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        asignarReservaFiscalMultiDeposito({
          ingresos: [],
          regimen: 'resico',
          saldoPrevioIsrCents: 1_000,
          subcuentasPersonalizadas: [{ id: 'a', nombre: 'A', pesoBps: 10_000 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        asignarReservaFiscalMultiDeposito({
          ingresos: [],
          regimen: 'resico',
          subcuentasPersonalizadas: [{ id: ' ', nombre: 'A', pesoBps: 10_000 }],
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('conciliarAjusteTrimestralFiscal', () => {
    it('detecta faltante por enterar al saltar de tramo RESICO en el acumulado trimestral', () => {
      // Meses Q1: Ene $20k (pagó 1% = $200), Feb $20k (pagó 1% = $200), Mar $40k (si solo pagó $400 = 1%):
      // Total Q1 = $80k (> $75k límite trimestral 1% -> sube a 1.10% = $880 = 88_000).
      // Faltante = $80.00 (8_000 centavos)
      const q1 = conciliarAjusteTrimestralFiscal({
        trimestre: '2026-Q1',
        regimen: 'resico',
        ingresos: [
          { amountCents: 2_000_000, occurredAt: '2026-01-15T10:00:00-07:00' },
          { amountCents: 2_000_000, occurredAt: '2026-02-15T10:00:00-07:00' },
          { amountCents: 4_000_000, occurredAt: '2026-03-15T10:00:00-07:00' },
          // Ingreso de Q2 que debe ignorarse
          { amountCents: 9_000_000, occurredAt: '2026-04-02T10:00:00-07:00' },
        ],
        pagosProvisionales: [
          { mes: '2026-01', isrPagadoCents: 20_000 },
          { mes: '2026-02', isrPagadoCents: 20_000 },
          { mes: '2026-03', isrPagadoCents: 40_000 },
        ],
        reservaActualSubcuentaCents: 5_000,
      });

      expect(q1.trimestre).toBe('2026-Q1');
      expect(q1.mesesEvaluados).toEqual(['2026-01', '2026-02', '2026-03']);
      expect(q1.estadoAjuste).toBe('faltante_por_enterar');
      expect(q1.isrNetoObligacionTrimestralCents).toBe(88_000);
      expect(q1.isrProvisionalPagadoCents).toBe(80_000);
      expect(q1.deltaIsrTrimestralCents).toBe(8_000);
      expect(q1.deltaTotalTrimestralCents).toBe(8_000);
      expect(q1.faltantePorPagarCents).toBe(8_000);
      expect(q1.saldoAFavorCents).toBe(0);
      expect(q1.brechaSubcuentaCents).toBe(3_000);
      expect(q1.excedenteLiberableSubcuentaCents).toBe(0);
      // 8_000 / 88_000 = 909.09 bps -> 909 bps
      expect(q1.desviacionProvisionalBps).toBe(909);
      expect(q1.detalleMensual).toHaveLength(3);
      // En marzo individual ($40k -> 1.10% = 44_000) vs 40_000 pagado -> delta mes 4_000
      expect(q1.detalleMensual[2]?.deltaIsrMesCents).toBe(4_000);
    });

    it('detecta saldo a favor cuando los pagos provisionales exceden la obligación trimestral y libera excedente', () => {
      // Un mes alto de $50k en febrero (pagó 1.10% = 55_000) y $0 en enero y marzo -> total $50k (<= $75k -> 1.00% = 50_000)
      const q1 = conciliarAjusteTrimestralFiscal({
        trimestre: '2026-Q1',
        regimen: 'resico',
        ingresos: [
          { amountCents: 5_000_000, occurredAt: '2026-02-20T12:00:00-07:00' },
        ],
        isrProvisionalPagadoTotalCents: 55_000,
        reservaActualSubcuentaCents: 12_000,
      });

      expect(q1.estadoAjuste).toBe('saldo_a_favor');
      expect(q1.isrNetoObligacionTrimestralCents).toBe(50_000);
      expect(q1.deltaIsrTrimestralCents).toBe(-5_000);
      expect(q1.faltantePorPagarCents).toBe(0);
      expect(q1.saldoAFavorCents).toBe(5_000);
      expect(q1.brechaSubcuentaCents).toBe(0);
      expect(q1.excedenteLiberableSubcuentaCents).toBe(12_000);
      expect(q1.desviacionProvisionalBps).toBe(-1_000);
    });

    it('reporta al_corriente, soporta deducciones/IVA por mes e inferencia automática de meses', () => {
      const exacto = conciliarAjusteTrimestralFiscal({
        meses: ['2026-04', '2026-05', '2026-06'],
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 2_000,
        tasaIvaDefaultBps: 1_600,
        ingresos: [
          { amountCents: 1_160_000, occurredAt: '2026-04-10T10:00:00-07:00' },
          { amountCents: 1_160_000, occurredAt: '2026-05-10T10:00:00-07:00' },
          { amountCents: 1_160_000, occurredAt: '2026-06-10T10:00:00-07:00' },
        ],
        deduccionesPorMes: {
          '2026-04': 200_000,
          '2026-05': 200_000,
          '2026-06': 200_000,
        },
        ivaAcreditablePorMes: {
          '2026-04': 32_000,
          '2026-05': 32_000,
          '2026-06': 32_000,
        },
        pagosProvisionales: [
          { mes: '2026-04', isrPagadoCents: 100_000, ivaPagadoCents: 64_000 },
          { mes: '2026-04', isrPagadoCents: 60_000, ivaPagadoCents: 64_000 },
          { mes: '2026-05', isrPagadoCents: 160_000, ivaPagadoCents: 128_000 },
          { mes: '2026-06', isrPagadoCents: 160_000, ivaPagadoCents: 128_000 },
        ],
      });

      // Base = 3_000_000 - 600_000 = 2_400_000 * 20% = 480_000 ISR
      // IVA = 480_000 - 96_000 = 384_000
      expect(exacto.estadoAjuste).toBe('al_corriente');
      expect(exacto.deltaTotalTrimestralCents).toBe(0);
      expect(exacto.desviacionProvisionalBps).toBe(0);

      // Inferencia sin trimestre ni meses explícitos
      const inferido = conciliarAjusteTrimestralFiscal({
        regimen: 'resico',
        ingresos: [
          { amountCents: 1_000_000, occurredAt: '2026-07-10T10:00:00-07:00' },
          { amountCents: 1_000_000, occurredAt: '2026-09-10T10:00:00-07:00' },
        ],
      });
      expect(inferido.mesesEvaluados).toEqual(['2026-07', '2026-09']);
      expect(inferido.mesesPeriodo).toBe(2);
    });

    it('valida errores de entradas en conciliación trimestral', () => {
      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q5',
          regimen: 'resico',
          ingresos: [],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          meses: ['2026-01'],
          regimen: 'resico',
          ingresos: [],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          meses: ['2026-01', '2026-01'],
          regimen: 'resico',
          ingresos: [],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          meses: [],
          regimen: 'resico',
          ingresos: [],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'resico',
          ingresos: [],
          pagosProvisionales: [{ mes: '2026-04', isrPagadoCents: 100 }],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'resico',
          ingresos: [],
          pagosProvisionales: [{ mes: '2026-01', isrPagadoCents: 100 }],
          isrProvisionalPagadoTotalCents: 100,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'progresivo',
          ingresos: [],
          deduccionesAutorizadasTrimestreCents: 100,
          deduccionesPorMes: { '2026-01': 100 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'progresivo',
          ingresos: [],
          ivaAcreditableTrimestreCents: 100,
          ivaAcreditablePorMes: { '2026-01': 100 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'resico',
          ingresos: [{ amountCents: 1_000 }],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          regimen: 'resico',
          ingresos: [{ amountCents: 1_000 }],
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'progresivo',
          ingresos: [],
          deduccionesPorMes: { '2026-04': 500 },
        }),
      ).toThrow(DateError);

      expect(() =>
        conciliarAjusteTrimestralFiscal({
          trimestre: '2026-Q1',
          regimen: 'progresivo',
          ingresos: [],
          ivaAcreditablePorMes: { '2026-04': 500 },
        }),
      ).toThrow(DateError);

      const treceMeses: IngresoFiscalInput[] = [
        ...Array.from({ length: 12 }, (_, idx) => ({
          amountCents: 100_000,
          occurredAt: `2026-${String(idx + 1).padStart(2, '0')}-10T10:00:00-07:00`,
        })),
        { amountCents: 100_000, occurredAt: '2027-01-10T10:00:00-07:00' },
      ];
      expect(() =>
        conciliarAjusteTrimestralFiscal({
          regimen: 'resico',
          ingresos: treceMeses,
        }),
      ).toThrow(DateError);
    });
  });

  describe('integración con IncomeVolatilityEngine y FiscalSummaryEngine', () => {
    it('integra métricas de IncomeVolatilityEngine y cuantifica salto de tramo (+1 sigma) y excedente neto real', () => {
      const historialFreelance: readonly Income[] = [
        crearIngreso({ amountCents: 2_000_000, occurredAt: '2026-06-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 4_500_000, occurredAt: '2026-07-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 1_500_000, occurredAt: '2026-08-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 5_500_000, occurredAt: '2026-09-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 2_500_000, occurredAt: '2026-10-15T10:00:00-07:00' }),
        crearIngreso({ amountCents: 4_000_000, occurredAt: '2026-11-15T10:00:00-07:00' }),
      ];

      const gastoEsencial = 2_400_000;
      const integrado = TaxProvisionEngine.integrarConVolatilidad({
        parametrosVolatilidad: {
          ingresos: historialFreelance,
          gastoEsencialMensualCents: gastoEsencial,
          reservaActualCents: 4_000_000,
          dependientes: 1,
        },
        regimen: 'progresivo',
        deduccionesMensualesCents: 300_000,
        gastoEsencialMensualCents: gastoEsencial,
        reservaFiscalActualCents: 300_000,
        porcentajeExcedenteLibreAMetasBps: 6_000,
      });

      expect(integrado.analisisVolatilidad.confianzaMuestra).toBe('solida');
      expect(integrado.ingresoNetoBaselineMensualCents).toBeLessThan(
        integrado.ingresoBrutoBaselineMensualCents,
      );
      expect(integrado.sobreestimacionExcedenteSinImpuestosCents).toBeGreaterThan(0);
      // En tarifa progresiva, un mes pico (+1 sigma) salta a tramos marginales mayores -> sobrecosto > 0
      expect(integrado.impactoFiscalPicoUnaSigmaCents).toBeGreaterThan(0);
      expect(integrado.sobrecostoEscalonVolatilidadCents).toBeGreaterThan(0);
      expect(integrado.colchonFiscalRecomendadoCents).toBe(
        integrado.provisionFiscalBaselineMensualCents +
          integrado.sobrecostoEscalonVolatilidadCents,
      );
      expect(integrado.brechaColchonFiscalCents).toBe(
        Math.max(0, integrado.colchonFiscalRecomendadoCents - 300_000),
      );

      // Conservación exacta de la cascada de flujo de efectivo en línea base
      expect(
        integrado.provisionFiscalBaselineMensualCents +
          gastoEsencial +
          integrado.aporteSuavizadorViablePostImpuestosCents +
          integrado.montoSugeridoMetasCents +
          integrado.montoSugeridoLiquidezLibreCents,
      ).toBe(integrado.provisionBaselineMensual.flujoEfectivoRecibidoCents);

      expect(
        integrado.montoSugeridoMetasCents +
          integrado.montoSugeridoLiquidezLibreCents,
      ).toBe(integrado.excedenteLibreFinalCents);

      // El ingreso conservador post-impuestos cae debajo de $24,000 esenciales -> dispara alerta de sustento
      expect(integrado.alertaRiesgoSustentoPostImpuestos).toBe(true);
      expect(
        integrado.coberturaEsencialConservadoraPostImpuestosBps,
      ).toBeLessThan(10_000);
    });

    it('acepta analisisVolatilidad precalculado, maneja serie salarial estable y serie vacía', () => {
      const volatilidadEstable = analizarVolatilidadIngresos({
        ingresos: [
          crearIngreso({ fuente: 'Sueldo', amountCents: 3_000_000, occurredAt: '2026-09-15T10:00:00-07:00' }),
          crearIngreso({ fuente: 'Sueldo', amountCents: 3_000_000, occurredAt: '2026-10-15T10:00:00-07:00' }),
          crearIngreso({ fuente: 'Sueldo', amountCents: 3_000_000, occurredAt: '2026-11-15T10:00:00-07:00' }),
        ],
        gastoEsencialMensualCents: 1_500_000,
        reservaActualCents: 10_000_000,
      });

      const estable = integrarProvisionFiscalConVolatilidad({
        analisisVolatilidad: volatilidadEstable,
        regimen: 'tasa_fija',
        tasaIsrFijaBps: 1_000,
        gastoEsencialMensualCents: 1_500_000,
      });
      expect(estable.sobrecostoEscalonVolatilidadCents).toBe(0);
      expect(estable.impactoFiscalPicoUnaSigmaCents).toBe(0);
      expect(estable.alertaRiesgoSustentoPostImpuestos).toBe(false);
      // 3_000_000 - 10% (300_000) = 2_700_000 netos - 1_500_000 = 1_200_000 excedente todo a metas
      expect(estable.excedenteNetoPostImpuestosCents).toBe(1_200_000);
      expect(estable.montoSugeridoMetasCents).toBe(1_200_000);

      const sinDatos = integrarProvisionFiscalConVolatilidad({
        parametrosVolatilidad: { ingresos: [] },
        regimen: 'resico',
      });
      expect(sinDatos.ingresoNetoBaselineMensualCents).toBe(0);
      expect(sinDatos.coberturaEsencialConservadoraPostImpuestosBps).toBe(10_000);
      expect(sinDatos.alertaRiesgoSustentoPostImpuestos).toBe(false);

      expect(() =>
        integrarProvisionFiscalConVolatilidad({ regimen: 'resico' }),
      ).toThrow(MoneyError);
      expect(() =>
        integrarProvisionFiscalConVolatilidad({
          analisisVolatilidad: volatilidadEstable,
          parametrosVolatilidad: { ingresos: [] },
          regimen: 'resico',
        }),
      ).toThrow(MoneyError);
    });

    it('conecta el resumen fiscal de gastos (Reportes) con la provisión de ingresos y asignación multidepósito', () => {
      // 1. Gastos deducibles del mes de noviembre evaluados en FiscalSummaryEngine
      const resumenGastos = evaluarResumenFiscalPeriodo({
        gastos: [
          {
            amountCents: 580_000, // $5,000 subtotal + $800 IVA
            categoryId: 'equipo',
            occurredAt: '2026-11-05T11:00:00-07:00',
          },
          {
            amountCents: 348_000, // $3,000 subtotal + $480 IVA
            categoryId: 'software',
            occurredAt: '2026-11-12T11:00:00-07:00',
          },
        ],
        reglas: [
          { categoryId: 'equipo', deducible: true, tasaIvaBps: 1_600 },
          { categoryId: 'software', deducible: true, tasaIvaBps: 1_600 },
        ],
        mes: '2026-11',
      });

      expect(resumenGastos.totalDeducibleCents).toBe(800_000);
      expect(resumenGastos.ivaAcreditableCents).toBe(128_000);

      // 2. Dos depósitos freelance en noviembre con IVA 16% alimentan la asignación multidepósito
      const asignacion = TaxProvisionEngine.asignarSubcuentas({
        ingresos: [
          {
            id: 'fac-1',
            amountCents: 2_320_000, // $20,000 subtotal + $3,200 IVA
            fuente: 'Freelance',
            occurredAt: '2026-11-08T10:00:00-07:00',
            tasaIvaBps: 1_600,
          },
          {
            id: 'fac-2',
            amountCents: 1_160_000, // $10,000 subtotal + $1,600 IVA
            fuente: 'Freelance',
            occurredAt: '2026-11-24T10:00:00-07:00',
            tasaIvaBps: 1_600,
          },
        ],
        regimen: 'progresivo',
        mes: '2026-11',
        deduccionesAutorizadasCents: resumenGastos.totalDeducibleCents,
        ivaAcreditableCents: resumenGastos.ivaAcreditableCents,
      });

      // Subtotal ingresos = 3_000_000 - 800_000 deducciones = 2_200_000 base gravable ISR
      expect(asignacion.provision.baseGravableIsrCents).toBe(2_200_000);
      // IVA trasladado = 480_000 - 128_000 acreditable = 352_000 IVA por pagar
      expect(asignacion.provision.ivaNetoPorPagarCents).toBe(352_000);
      expect(asignacion.invarianteConservacionCentavosValido).toBe(true);
      expect(
        asignacion.totalApartadoAsignadoCents +
          asignacion.totalNetoLibreDepositosCents,
      ).toBe(3_480_000);
    });
  });

  describe('fachada TaxProvisionEngine', () => {
    it('expone todos los métodos públicos desde el barrel de ingresos', () => {
      expect(TaxProvisionEngine.desglosarIngreso).toBe(desglosarIngresoConIva);
      expect(TaxProvisionEngine.calcularIsr).toBe(calcularIsrPorRegimen);
      expect(TaxProvisionEngine.estimar).toBe(estimarProvisionFiscal);
      expect(TaxProvisionEngine.asignarSubcuentas).toBe(
        asignarReservaFiscalMultiDeposito,
      );
      expect(TaxProvisionEngine.conciliarTrimestre).toBe(
        conciliarAjusteTrimestralFiscal,
      );
      expect(TaxProvisionEngine.integrarConVolatilidad).toBe(
        integrarProvisionFiscalConVolatilidad,
      );
    });
  });
});
