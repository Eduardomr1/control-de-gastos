/**
 * Pruebas unitarias para el motor de resumen fiscal, desglose exacto de IVA
 * y control de topes de deducibilidad por categoría.
 */

import { DateError } from '@/shared/lib/date';
import { MoneyError, sumCents } from '@/shared/lib/money';
import type { Expense } from '@/types/expense';

import {
  TASA_IVA_EXENTO_BPS,
  TASA_IVA_FRONTERA_BPS,
  TASA_IVA_GENERAL_BPS,
  desglosarImpuestosEnCentavos,
  evaluarResumenFiscalPeriodo,
  type GastoFiscalInput,
  type ReglaDeducibilidadCategoria,
} from './fiscalSummaryEngine';

function crearGasto(
  overrides: Partial<Expense> & { amountCents: number; categoryId: string },
): Expense {
  return {
    id: `g-${overrides.categoryId}-${overrides.amountCents}`,
    currency: 'MXN',
    occurredAt: '2026-09-15T12:00:00-07:00',
    syncState: 'synced',
    updatedAt: '2026-09-15T12:00:00-07:00',
    ...overrides,
  };
}

describe('fiscalSummaryEngine', () => {
  describe('desglosarImpuestosEnCentavos', () => {
    it('desglosa exactamente el IVA general de 16% (1600 bps) y usa 1600 bps por defecto', () => {
      const resultado = desglosarImpuestosEnCentavos(116_000, TASA_IVA_GENERAL_BPS);
      const porDefecto = desglosarImpuestosEnCentavos(116_000);

      expect(resultado).toEqual({
        totalBrutoCents: 116_000,
        subtotalCents: 100_000,
        ivaCents: 16_000,
        tasaIvaBps: 1_600,
      });
      expect(porDefecto).toEqual(resultado);
      expect(resultado.subtotalCents + resultado.ivaCents).toBe(
        resultado.totalBrutoCents,
      );
    });

    it('soporta IVA fronterizo de 8% (800 bps) y tasa exenta de 0% (0 bps)', () => {
      const fronteraExacto = desglosarImpuestosEnCentavos(
        108_000,
        TASA_IVA_FRONTERA_BPS,
      );
      expect(fronteraExacto).toEqual({
        totalBrutoCents: 108_000,
        subtotalCents: 100_000,
        ivaCents: 8_000,
        tasaIvaBps: 800,
      });

      // $100.00 bruto al 8%: 10000 / 1.08 = 9259.259... -> 9259 base + 741 IVA
      const fronteraNoDivisible = desglosarImpuestosEnCentavos(
        10_000,
        TASA_IVA_FRONTERA_BPS,
      );
      expect(fronteraNoDivisible).toEqual({
        totalBrutoCents: 10_000,
        subtotalCents: 9_259,
        ivaCents: 741,
        tasaIvaBps: 800,
      });

      const exento = desglosarImpuestosEnCentavos(45_678, TASA_IVA_EXENTO_BPS);
      expect(exento).toEqual({
        totalBrutoCents: 45_678,
        subtotalCents: 45_678,
        ivaCents: 0,
        tasaIvaBps: 0,
      });
    });

    it('maneja cero centavos y montos mínimos sin deriva de punto flotante', () => {
      expect(desglosarImpuestosEnCentavos(0, 1_600)).toEqual({
        totalBrutoCents: 0,
        subtotalCents: 0,
        ivaCents: 0,
        tasaIvaBps: 1_600,
      });

      // $100.00 al 16%: 10000 / 1.16 = 8620.6896... -> 8621 base + 1379 IVA
      expect(desglosarImpuestosEnCentavos(10_000, 1_600)).toEqual({
        totalBrutoCents: 10_000,
        subtotalCents: 8_621,
        ivaCents: 1_379,
        tasaIvaBps: 1_600,
      });

      // 1 centavo al 100% (empate exacto 0.5 -> half-up sube base a 1, IVA 0)
      expect(desglosarImpuestosEnCentavos(1, 10_000)).toEqual({
        totalBrutoCents: 1,
        subtotalCents: 1,
        ivaCents: 0,
        tasaIvaBps: 10_000,
      });
    });

    it('conserva exactamente los centavos en todo un barrido de montos y tasas', () => {
      const tasas = [0, 800, 1_600, 2_100, 10_000];
      for (const tasa of tasas) {
        for (let bruto = 0; bruto <= 300; bruto += 1) {
          const d = desglosarImpuestosEnCentavos(bruto, tasa);
          expect(d.subtotalCents + d.ivaCents).toBe(bruto);
          expect(d.subtotalCents).toBeGreaterThanOrEqual(0);
          expect(d.ivaCents).toBeGreaterThanOrEqual(0);
          expect(Number.isSafeInteger(d.subtotalCents)).toBe(true);
          expect(Number.isSafeInteger(d.ivaCents)).toBe(true);
        }
      }
    });

    it('preserva exactitud con BigInt cerca de MAX_SAFE_INTEGER', () => {
      // Múltiplo exacto de 116 dentro del rango seguro de enteros JS
      const base = 70_000_000_000_000;
      const bruto = base + (base * 16) / 100; // 81_200_000_000_000
      const d = desglosarImpuestosEnCentavos(bruto, 1_600);

      expect(d.subtotalCents).toBe(base);
      expect(d.ivaCents).toBe(bruto - base);
      expect(d.subtotalCents + d.ivaCents).toBe(bruto);
    });

    it('rechaza montos o tasas inválidas con MoneyError', () => {
      expect(() => desglosarImpuestosEnCentavos(-1, 1_600)).toThrow(MoneyError);
      expect(() => desglosarImpuestosEnCentavos(100.5, 1_600)).toThrow(MoneyError);
      expect(() => desglosarImpuestosEnCentavos(Number.NaN, 1_600)).toThrow(
        MoneyError,
      );
      expect(() => desglosarImpuestosEnCentavos(10_000, -100)).toThrow(MoneyError);
      expect(() => desglosarImpuestosEnCentavos(10_000, 16.5)).toThrow(MoneyError);
      expect(() => desglosarImpuestosEnCentavos(10_000, 10_001)).toThrow(MoneyError);
    });
  });

  describe('evaluarResumenFiscalPeriodo', () => {
    it('devuelve resumen en ceros cuando no hay gastos activos', () => {
      const resumen = evaluarResumenFiscalPeriodo({
        gastos: [],
        reglas: [{ categoryId: 'oficina', deducible: true }],
        tasaIsrBps: 3_000,
      });

      expect(resumen).toEqual({
        mes: null,
        cantidadGastosEvaluados: 0,
        tasaIsrBps: 3_000,
        tasaIvaDefaultBps: 1_600,
        totalGastoBrutoCents: 0,
        totalSubtotalCents: 0,
        totalIvaCents: 0,
        totalDeducibleCents: 0,
        totalNoDeducibleCents: 0,
        totalExcedenteTopesCents: 0,
        ivaAcreditableCents: 0,
        ivaNoAcreditableCents: 0,
        escudoFiscalIsrCents: 0,
        beneficioFiscalTotalCents: 0,
        costoNetoPostFiscalCents: 0,
        tasaEfectivaRecuperacionBps: 0,
        categoriasConTopeAplicado: [],
        desglosePorCategoria: [],
      });
    });

    it('agrega categorías deducibles, no deducibles y sin regla con escudo fiscal de ISR', () => {
      const gastos: readonly Expense[] = [
        crearGasto({ amountCents: 232_000, categoryId: 'software' }), // $2,000 base + $320 IVA
        crearGasto({ amountCents: 116_000, categoryId: 'software' }), // $1,000 base + $160 IVA
        crearGasto({ amountCents: 116_000, categoryId: 'entretenimiento' }), // no deducible
        crearGasto({ amountCents: 58_000, categoryId: 'sin-regla' }), // $500 base + $80 IVA -> no deducible
      ];

      const reglas: readonly ReglaDeducibilidadCategoria[] = [
        { categoryId: 'software', nombre: 'Software y Nube', deducible: true },
        {
          categoryId: 'entretenimiento',
          nombre: 'Entretenimiento',
          deducible: false,
          porcentajeDeducible: 50, // ignorado cuando deducible=false
        },
      ];

      const resumen = evaluarResumenFiscalPeriodo({
        gastos,
        reglas,
        tasaIsrBps: 3_000, // 30% ISR
      });

      expect(resumen.cantidadGastosEvaluados).toBe(4);
      expect(resumen.totalGastoBrutoCents).toBe(522_000);
      expect(resumen.totalSubtotalCents).toBe(450_000);
      expect(resumen.totalIvaCents).toBe(72_000);
      expect(resumen.totalDeducibleCents).toBe(300_000);
      expect(resumen.totalNoDeducibleCents).toBe(150_000);
      expect(resumen.ivaAcreditableCents).toBe(48_000);
      expect(resumen.ivaNoAcreditableCents).toBe(24_000);
      // 30% de $3,000.00 deducibles = $900.00 (90_000 centavos)
      expect(resumen.escudoFiscalIsrCents).toBe(90_000);
      // Beneficio total = $900.00 ISR + $480.00 IVA = $1,380.00
      expect(resumen.beneficioFiscalTotalCents).toBe(138_000);
      expect(resumen.costoNetoPostFiscalCents).toBe(522_000 - 138_000);
      // 138_000 / 522_000 = 26.43678...% -> 2_644 bps
      expect(resumen.tasaEfectivaRecuperacionBps).toBe(2_644);
      expect(resumen.categoriasConTopeAplicado).toEqual([]);

      // Ordenado por gasto bruto descendente
      expect(resumen.desglosePorCategoria.map((c) => c.categoryId)).toEqual([
        'software',
        'entretenimiento',
        'sin-regla',
      ]);
      expect(resumen.desglosePorCategoria[0]?.nombre).toBe('Software y Nube');
      expect(resumen.desglosePorCategoria[2]?.nombre).toBe('sin-regla');
    });

    it('aplica deducibilidad parcial (50%) y proporcionalidad de IVA acreditable sin perder centavos', () => {
      const resumen = evaluarResumenFiscalPeriodo({
        gastos: [
          { amountCents: 232_000, categoryId: 'restaurantes' }, // 200_000 base + 32_000 IVA
          // Caso con centavos impares: 117 -> 101 base + 16 IVA -> 50% de 101 = 51 deducible
          { amountCents: 117, categoryId: 'impar' },
        ],
        reglas: [
          {
            categoryId: 'restaurantes',
            deducible: true,
            porcentajeDeducible: 50,
          },
          {
            categoryId: 'impar',
            deducible: true,
            porcentajeDeducible: 50,
          },
        ],
        tasaIsrBps: 2_500, // 25% ISR
      });

      const rest = resumen.desglosePorCategoria[0]!;
      expect(rest.porcentajeDeducibleAplicado).toBe(50);
      expect(rest.deducibleCents).toBe(100_000);
      expect(rest.noDeducibleCents).toBe(100_000);
      expect(rest.ivaAcreditableCents).toBe(16_000);
      expect(rest.ivaNoAcreditableCents).toBe(16_000);
      expect(rest.escudoFiscalIsrCents).toBe(25_000);

      const impar = resumen.desglosePorCategoria[1]!;
      expect(impar.subtotalCents).toBe(101);
      expect(impar.ivaCents).toBe(16);
      expect(impar.deducibleCents).toBe(51);
      expect(impar.noDeducibleCents).toBe(50);
      expect(impar.ivaAcreditableCents + impar.ivaNoAcreditableCents).toBe(16);

      // Conservación exacta en todo el periodo
      expect(resumen.totalDeducibleCents + resumen.totalNoDeducibleCents).toBe(
        resumen.totalSubtotalCents,
      );
      expect(resumen.ivaAcreditableCents + resumen.ivaNoAcreditableCents).toBe(
        resumen.totalIvaCents,
      );
      expect(resumen.totalSubtotalCents + resumen.totalIvaCents).toBe(
        resumen.totalGastoBrutoCents,
      );
    });

    it('respeta topes mensuales deducibles (bajo tope, exacto y excedido) y ajusta el IVA acreditable', () => {
      const reglas: readonly ReglaDeducibilidadCategoria[] = [
        {
          categoryId: 'combustible',
          deducible: true,
          porcentajeDeducible: 100,
          topeMensualDeducibleCents: 150_000,
        },
        {
          categoryId: 'papeleria',
          deducible: true,
          topeMensualDeducibleCents: 100_000,
        },
        {
          categoryId: 'telefonia',
          deducible: true,
          topeMensualDeducibleCents: 100_000,
        },
        {
          categoryId: 'viaticos-mixto',
          deducible: true,
          porcentajeDeducible: 50,
          topeMensualDeducibleCents: 80_000,
        },
        {
          categoryId: 'tope-cero',
          deducible: true,
          topeMensualDeducibleCents: 0,
        },
      ];

      const gastos: readonly GastoFiscalInput[] = [
        // Combustible: $2,500 base + $400 IVA ($2,900 bruto) -> tope 150_000 (60% de 250_000)
        { amountCents: 290_000, categoryId: 'combustible' },
        // Papelería: $1,000 base + $160 IVA -> igual exacto al tope
        { amountCents: 116_000, categoryId: 'papeleria' },
        // Telefonía: $600 base + $96 IVA -> por debajo del tope
        { amountCents: 69_600, categoryId: 'telefonia' },
        // Viáticos: $2,000 base + $320 IVA -> 50% = 100_000, topado a 80_000 (40% de base)
        { amountCents: 232_000, categoryId: 'viaticos-mixto' },
        // Tope cero: $500 base + $80 IVA -> todo el deducible queda truncado a 0
        { amountCents: 58_000, categoryId: 'tope-cero' },
      ];

      const resumen = evaluarResumenFiscalPeriodo({
        gastos,
        reglas,
        tasaIsrBps: 3_000,
      });

      const porId = new Map(
        resumen.desglosePorCategoria.map((c) => [c.categoryId, c]),
      );

      const combustible = porId.get('combustible')!;
      expect(combustible.topeAplicado).toBe(true);
      expect(combustible.deducibleAntesDeTopeCents).toBe(250_000);
      expect(combustible.deducibleCents).toBe(150_000);
      expect(combustible.excedenteTopeCents).toBe(100_000);
      expect(combustible.noDeducibleCents).toBe(100_000);
      expect(combustible.remanenteTopeCents).toBe(0);
      // 150_000 / 250_000 = 60% de 40_000 IVA = 24_000
      expect(combustible.ivaAcreditableCents).toBe(24_000);
      expect(combustible.ivaNoAcreditableCents).toBe(16_000);

      const papeleria = porId.get('papeleria')!;
      expect(papeleria.topeAplicado).toBe(false);
      expect(papeleria.excedenteTopeCents).toBe(0);
      expect(papeleria.remanenteTopeCents).toBe(0);
      expect(papeleria.deducibleCents).toBe(100_000);
      expect(papeleria.ivaAcreditableCents).toBe(16_000);

      const telefonia = porId.get('telefonia')!;
      expect(telefonia.topeAplicado).toBe(false);
      expect(telefonia.remanenteTopeCents).toBe(40_000);
      expect(telefonia.deducibleCents).toBe(60_000);

      const viaticos = porId.get('viaticos-mixto')!;
      expect(viaticos.topeAplicado).toBe(true);
      expect(viaticos.deducibleAntesDeTopeCents).toBe(100_000);
      expect(viaticos.deducibleCents).toBe(80_000);
      expect(viaticos.excedenteTopeCents).toBe(20_000);
      expect(viaticos.noDeducibleCents).toBe(120_000);
      // 80_000 / 200_000 = 40% de 32_000 IVA = 12_800
      expect(viaticos.ivaAcreditableCents).toBe(12_800);
      expect(viaticos.ivaNoAcreditableCents).toBe(19_200);

      const topeCero = porId.get('tope-cero')!;
      expect(topeCero.topeAplicado).toBe(true);
      expect(topeCero.deducibleCents).toBe(0);
      expect(topeCero.excedenteTopeCents).toBe(50_000);
      expect(topeCero.ivaAcreditableCents).toBe(0);
      expect(topeCero.ivaNoAcreditableCents).toBe(8_000);

      expect(resumen.categoriasConTopeAplicado).toEqual([
        'combustible',
        'viaticos-mixto',
        'tope-cero',
      ]);
      expect(resumen.totalExcedenteTopesCents).toBe(170_000);
      expect(
        sumCents(resumen.desglosePorCategoria.map((c) => c.deducibleCents)),
      ).toBe(resumen.totalDeducibleCents);
      expect(
        sumCents(resumen.desglosePorCategoria.map((c) => c.ivaAcreditableCents)),
      ).toBe(resumen.ivaAcreditableCents);
    });

    it('soporta tasas de IVA por categoría, por gasto, reglas en Map y orden invariante', () => {
      const gastos: readonly GastoFiscalInput[] = [
        // Usa tasa de la categoría: 8% frontera -> $1,000 base + $80 IVA
        { amountCents: 108_000, categoryId: 'frontera' },
        // Sobrescribe tasa del gasto a 0% exento dentro de categoría general
        {
          amountCents: 50_000,
          categoryId: '  educacion ',
          tasaIvaBps: TASA_IVA_EXENTO_BPS,
        },
        // Otro gasto en la misma categoría usando tasa default de la categoría (16%)
        { amountCents: 116_000, categoryId: 'educacion' },
        // Gasto en cero centavos
        { amountCents: 0, categoryId: 'frontera' },
      ];

      const reglasMap = new Map<string, ReglaDeducibilidadCategoria>([
        [
          'frontera',
          {
            categoryId: 'frontera',
            nombre: 'Insumos Frontera',
            deducible: true,
            tasaIvaBps: TASA_IVA_FRONTERA_BPS,
          },
        ],
        [
          'educacion',
          {
            categoryId: 'educacion',
            nombre: 'Capacitación',
            deducible: true,
            porcentajeDeducible: 100,
          },
        ],
      ]);

      const directo = evaluarResumenFiscalPeriodo({
        gastos,
        reglas: reglasMap,
      });
      const invertido = evaluarResumenFiscalPeriodo({
        gastos: [...gastos].reverse(),
        reglas: reglasMap,
      });

      expect(directo).toEqual(invertido);
      expect(directo.totalSubtotalCents).toBe(250_000);
      expect(directo.totalIvaCents).toBe(24_000);
      expect(directo.totalDeducibleCents).toBe(250_000);
      expect(directo.ivaAcreditableCents).toBe(24_000);
      // Sin tasaIsrBps explícita, escudo ISR es 0 y beneficio total = IVA acreditable
      expect(directo.tasaIsrBps).toBe(0);
      expect(directo.escudoFiscalIsrCents).toBe(0);
      expect(directo.beneficioFiscalTotalCents).toBe(24_000);
    });

    it('desempata categorías con monto bruto igual por categoryId y filtra por mes local (BUG-002)', () => {
      const gastos: readonly GastoFiscalInput[] = [
        // 23:50 del 30 de septiembre en Culiacán (-07:00) sigue siendo septiembre, aunque UTC sea octubre
        {
          amountCents: 116_000,
          categoryId: 'zeta',
          occurredAt: '2026-09-30T23:50:00-07:00',
        },
        {
          amountCents: 116_000,
          categoryId: 'alfa',
          occurredAt: '2026-09-01T08:00:00-07:00',
        },
        // Otro mes: debe excluirse
        {
          amountCents: 580_000,
          categoryId: 'alfa',
          occurredAt: '2026-10-01T00:10:00-07:00',
        },
        // Borrado lógico sin occurredAt: debe ignorarse antes de validar fecha
        {
          amountCents: 999_000,
          categoryId: 'alfa',
          deletedAt: '2026-09-15T10:00:00-07:00',
        },
      ];

      const resumen = evaluarResumenFiscalPeriodo({
        gastos,
        reglas: [
          { categoryId: 'alfa', deducible: true },
          { categoryId: 'zeta', deducible: true },
        ],
        mes: '2026-09',
      });

      expect(resumen.mes).toBe('2026-09');
      expect(resumen.cantidadGastosEvaluados).toBe(2);
      expect(resumen.totalGastoBrutoCents).toBe(232_000);
      expect(resumen.desglosePorCategoria.map((c) => c.categoryId)).toEqual([
        'alfa',
        'zeta',
      ]);
    });

    it('rechaza gastos, reglas o parámetros fiscales inválidos', () => {
      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [{ amountCents: -100, categoryId: 'oficina' }],
          reglas: [],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [{ amountCents: 100.5, categoryId: 'oficina' }],
          reglas: [],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [{ amountCents: 10_000, categoryId: 'oficina', tasaIvaBps: 12_000 }],
          reglas: [],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [{ amountCents: 10_000, categoryId: '   ' }],
          reglas: [],
        }),
      ).toThrow(Error);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [],
          tasaIsrBps: -1,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [],
          tasaIvaDefaultBps: 10_500,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [{ categoryId: 'x', deducible: true, porcentajeDeducible: 101 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [{ categoryId: 'x', deducible: true, porcentajeDeducible: 12.5 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [
            { categoryId: 'x', deducible: true, topeMensualDeducibleCents: -1 },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [{ categoryId: 'x', deducible: true, tasaIvaBps: -50 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [{ categoryId: '  ', deducible: true }],
        }),
      ).toThrow(Error);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [
            { categoryId: 'dup', deducible: true },
            { categoryId: 'dup', deducible: false },
          ],
        }),
      ).toThrow(Error);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: new Map([['a', { categoryId: 'b', deducible: true }]]),
        }),
      ).toThrow(Error);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [],
          reglas: [],
          mes: '2026-13',
        }),
      ).toThrow(DateError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [{ amountCents: 10_000, categoryId: 'oficina' }],
          reglas: [],
          mes: '2026-09',
        }),
      ).toThrow(DateError);

      expect(() =>
        evaluarResumenFiscalPeriodo({
          gastos: [
            {
              amountCents: 10_000,
              categoryId: 'oficina',
              occurredAt: '2026-09-10T10:00:00',
            },
          ],
          reglas: [],
          mes: '2026-09',
        }),
      ).toThrow(DateError);
    });
  });
});
