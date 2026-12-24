import { MoneyError } from '../../shared/lib/money';
import {
  BPS_TOTAL,
  auditarGrupoGastosCompartidos,
  calcularSaldosGrupo,
  dividirGastoCompartido,
  simplificarDeudasGrupo,
  type GastoCompartidoInput,
} from './splitExpenseEngine';

describe('SplitExpenseEngine · división exacta en centavos enteros', () => {
  it('divide equitativamente montos impares sin perder ni inventar centavos y conserva suma neta cero', () => {
    const res = dividirGastoCompartido({
      id: 'g-1',
      concepto: 'Cena equipo',
      montoTotalCents: 10_000, // $100.00 / 3 -> 3334, 3333, 3333
      pagadoPor: 'ana',
      modo: 'equitativo',
      participantes: [
        { participanteId: 'ana' },
        { participanteId: 'beto' },
        { participanteId: 'carla' },
      ],
    });

    expect(res.cuotas.map((c) => c.correspondeCents)).toEqual([3334, 3333, 3333]);
    expect(res.cuotas.reduce((acc, c) => acc + c.correspondeCents, 0)).toBe(10_000);
    expect(res.cuotas.reduce((acc, c) => acc + c.saldoNetoCents, 0)).toBe(0);
    expect(res.cuotas[0]!.saldoNetoCents).toBe(6666);
    expect(res.cuotas[1]!.saldoNetoCents).toBe(-3333);
    expect(res.cuotas[2]!.saldoNetoCents).toBe(-3333);
  });

  it('divide por porcentaje_bps (Hamilton) y pesos enteros sin deriva flotante', () => {
    const bpsRes = dividirGastoCompartido({
      id: 'g-2',
      concepto: 'Renta depa',
      montoTotalCents: 100_001,
      pagadoPor: 'ana',
      modo: 'porcentaje_bps',
      participantes: [
        { participanteId: 'ana', porcentajeBps: 5000 },
        { participanteId: 'beto', porcentajeBps: 3000 },
        { participanteId: 'carla', porcentajeBps: 2000 },
      ],
    });

    expect(bpsRes.cuotas.reduce((acc, c) => acc + c.correspondeCents, 0)).toBe(100_001);
    expect(bpsRes.cuotas.reduce((acc, c) => acc + c.saldoNetoCents, 0)).toBe(0);
    expect(bpsRes.cuotas.map((c) => c.correspondeCents)).toEqual([50_001, 30_000, 20_000]);

    const pesosRes = dividirGastoCompartido({
      id: 'g-3',
      concepto: 'Despensa por cuartos',
      montoTotalCents: 1000,
      pagadoPor: 'beto',
      modo: 'pesos',
      participantes: [
        { participanteId: 'ana', peso: 2 },
        { participanteId: 'beto', peso: 1 },
        { participanteId: 'carla', peso: 0 },
      ],
    });

    expect(pesosRes.cuotas.map((c) => c.correspondeCents)).toEqual([667, 333, 0]);
    expect(pesosRes.cuotas.reduce((acc, c) => acc + c.saldoNetoCents, 0)).toBe(0);
  });

  it('soporta montos_exactos y múltiples pagadores incluyendo pagador que no consume', () => {
    const res = dividirGastoCompartido({
      id: 'g-4',
      concepto: 'Regalo cumpleaños',
      montoTotalCents: 15_000,
      pagadores: [
        { participanteId: 'ana', montoCents: 10_000 },
        { participanteId: 'diego', montoCents: 5_000 },
      ],
      modo: 'montos_exactos',
      participantes: [
        { participanteId: 'ana', montoExactoCents: 5_000 },
        { participanteId: 'beto', montoExactoCents: 6_000 },
        { participanteId: 'carla', montoExactoCents: 4_000 },
      ],
    });

    const porId = new Map(res.cuotas.map((c) => [c.participanteId, c]));
    expect(porId.get('ana')?.saldoNetoCents).toBe(5_000);
    expect(porId.get('diego')?.correspondeCents).toBe(0);
    expect(porId.get('diego')?.saldoNetoCents).toBe(5_000);
    expect(porId.get('beto')?.saldoNetoCents).toBe(-6_000);
    expect(porId.get('carla')?.saldoNetoCents).toBe(-4_000);
    expect(res.cuotas.reduce((acc, c) => acc + c.saldoNetoCents, 0)).toBe(0);
  });

  it('rechaza entradas inválidas (bps != 10000, montos descuadrados, participantes duplicados, decimales)', () => {
    expect(() =>
      dividirGastoCompartido({
        id: 'bad-1',
        concepto: 'Error bps',
        montoTotalCents: 1000,
        pagadoPor: 'ana',
        modo: 'porcentaje_bps',
        participantes: [
          { participanteId: 'ana', porcentajeBps: BPS_TOTAL - 100 },
          { participanteId: 'beto', porcentajeBps: 50 },
        ],
      }),
    ).toThrow(MoneyError);

    expect(() =>
      dividirGastoCompartido({
        id: 'bad-2',
        concepto: 'Duplicado',
        montoTotalCents: 1000,
        pagadoPor: 'ana',
        modo: 'equitativo',
        participantes: [{ participanteId: 'ana' }, { participanteId: 'ana' }],
      }),
    ).toThrow(MoneyError);

    expect(() =>
      dividirGastoCompartido({
        id: 'bad-3',
        concepto: 'Flotante',
        montoTotalCents: 12.5,
        pagadoPor: 'ana',
        modo: 'equitativo',
        participantes: [{ participanteId: 'ana' }],
      }),
    ).toThrow(MoneyError);

    expect(() =>
      dividirGastoCompartido({
        id: 'bad-4',
        concepto: 'Pagadores descuadrados',
        montoTotalCents: 5000,
        pagadores: [{ participanteId: 'ana', montoCents: 4000 }],
        modo: 'equitativo',
        participantes: [{ participanteId: 'ana' }, { participanteId: 'beto' }],
      }),
    ).toThrow(MoneyError);
  });
});

describe('SplitExpenseEngine · consolidación, liquidaciones previas y simplificación de deudas', () => {
  it('cancela deudas circulares A->B->C->A reduciéndolas a 0 transferencias', () => {
    const gastos: GastoCompartidoInput[] = [
      {
        id: 'c-1',
        concepto: 'Vuelo',
        montoTotalCents: 10_000,
        pagadoPor: 'ana',
        modo: 'montos_exactos',
        participantes: [{ participanteId: 'beto', montoExactoCents: 10_000 }],
      },
      {
        id: 'c-2',
        concepto: 'Hotel',
        montoTotalCents: 10_000,
        pagadoPor: 'beto',
        modo: 'montos_exactos',
        participantes: [{ participanteId: 'carla', montoExactoCents: 10_000 }],
      },
      {
        id: 'c-3',
        concepto: 'Auto',
        montoTotalCents: 10_000,
        pagadoPor: 'carla',
        modo: 'montos_exactos',
        participantes: [{ participanteId: 'ana', montoExactoCents: 10_000 }],
      },
    ];

    const reporte = auditarGrupoGastosCompartidos(gastos);
    expect(reporte.estaSaldado).toBe(true);
    expect(reporte.transferencias).toEqual([]);
    expect(reporte.totalPendienteLiquidarCents).toBe(0);
    expect(reporte.transferenciasAhorradas).toBe(3);
  });

  it('minimiza transferencias en un viaje grupal y descuenta liquidaciones parciales previas', () => {
    const gastos: GastoCompartidoInput[] = [
      {
        id: 'v-1',
        concepto: 'Hospedaje',
        montoTotalCents: 120_000, // 30_000 c/u
        pagadoPor: 'ana',
        modo: 'equitativo',
        participantes: [
          { participanteId: 'ana' },
          { participanteId: 'beto' },
          { participanteId: 'carla' },
          { participanteId: 'diego' },
        ],
      },
      {
        id: 'v-2',
        concepto: 'Gasolina',
        montoTotalCents: 40_000, // 10_000 c/u
        pagadoPor: 'beto',
        modo: 'equitativo',
        participantes: [
          { participanteId: 'ana' },
          { participanteId: 'beto' },
          { participanteId: 'carla' },
          { participanteId: 'diego' },
        ],
      },
    ];

    // Saldos antes de pagos previos:
    // ana: +120k - 40k = +80k
    // beto: +40k - 40k = 0
    // carla: -40k
    // diego: -40k
    // Liquidación previa: carla ya pagó 15_000 a ana -> ana: +65k, carla: -25k, diego: -40k
    const reporte = auditarGrupoGastosCompartidos(gastos, [
      { deParticipanteId: 'carla', aParticipanteId: 'ana', montoCents: 15_000 },
    ]);

    expect(reporte.estaSaldado).toBe(false);
    expect(reporte.totalGastadoCents).toBe(160_000);
    expect(reporte.totalLiquidadoPrevioCents).toBe(15_000);
    expect(reporte.totalPendienteLiquidarCents).toBe(65_000);
    expect(reporte.saldos.reduce((acc, s) => acc + s.saldoNetoCents, 0)).toBe(0);
    expect(reporte.transferencias).toEqual([
      { deParticipanteId: 'diego', aParticipanteId: 'ana', montoCents: 40_000 },
      { deParticipanteId: 'carla', aParticipanteId: 'ana', montoCents: 25_000 },
    ]);
    expect(reporte.transferencias.length).toBeLessThanOrEqual(reporte.saldos.length - 1);
    expect(reporte.transferenciasAhorradas).toBeGreaterThan(0);

    // Aplicar las transferencias recomendadas deja el grupo exactamente en cero
    const saldosFinales = calcularSaldosGrupo(reporte.gastosDivididos, [
      { deParticipanteId: 'carla', aParticipanteId: 'ana', montoCents: 15_000 },
      ...reporte.transferencias,
    ]);
    expect(saldosFinales.every((s) => s.saldoNetoCents === 0)).toBe(true);
  });

  it('rechaza saldos desbalanceados en simplificarDeudasGrupo y auto-transferencias en liquidaciones previas', () => {
    expect(() =>
      simplificarDeudasGrupo([
        {
          participanteId: 'ana',
          totalPagadoCents: 1000,
          totalConsumidoCents: 0,
          totalLiquidadoEnviadoCents: 0,
          totalLiquidadoRecibidoCents: 0,
          saldoNetoCents: 1000,
        },
      ]),
    ).toThrow(MoneyError);

    expect(() =>
      calcularSaldosGrupo([], [
        { deParticipanteId: 'ana', aParticipanteId: 'ana', montoCents: 500 },
      ]),
    ).toThrow(MoneyError);
  });
});
