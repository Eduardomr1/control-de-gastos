/**
 * Pruebas unitarias y de integración para el motor de barrido base cero
 * (`SavingsSweepEngine`): redondeo de gastos, asignación determinista sin
 * deriva de centavos e integración con `SubscriptionAuditEngine`.
 */

jest.mock('@/features/recurrentes/screens/RecurrentesScreen', () => ({
  RecurrentesScreen: () => null,
}));
jest.mock('@/features/recurrentes/hooks/useRecurrentes', () => ({
  useRecurrentes: jest.fn(),
  useArranqueDeRecurrentes: jest.fn(),
}));
jest.mock('@/features/recurrentes/api/recurrentes.local', () => ({
  limpiarRecurrentes: jest.fn(),
}));

import {
  SubscriptionAuditEngine,
  type GastoAuditoriaInput,
  type Recurrente,
  type SenalUsoSuscripcion,
} from '@/features/recurrentes';
import { DateError } from '@/shared/lib/date';
import { MoneyError } from '@/shared/lib/money';

import {
  SavingsSweepEngine,
  anualizarFlujoBarridoCents,
  calcularAhorroPorRedondeo,
  construirPoolBarridoCero,
  ejecutarBarridoAhorro,
  extraerAhorroRedirigidoDeAuditoria,
  simularBarridoMultiPeriodo,
  type MetaBarridoInput,
} from './savingsSweepEngine';

function crearRecurrente(
  overrides: Partial<Recurrente> & {
    id: string;
    nombre: string;
    amountCents: number;
  },
): Recurrente {
  return {
    tipo: 'gasto',
    currency: 'MXN',
    frecuencia: 'mensual',
    inicio: '2026-01-05T10:00:00-07:00',
    activo: true,
    syncState: 'synced',
    updatedAt: '2026-12-01T10:00:00-07:00',
    ...overrides,
  };
}

describe('SavingsSweepEngine', () => {
  describe('barrido por redondeo de transacciones', () => {
    it('redondea gastos al siguiente múltiplo con multiplicador, filtro local y topes exactos', () => {
      const resultado = calcularAhorroPorRedondeo({
        multiploRedondeoCents: 1_000, // $10.00 MXN
        multiplicador: 2,
        mesFiltro: '2026-11',
        topePorTransaccionCents: 1_500,
        gastos: [
          // $63.40 -> sube a $70.00 (delta 660 * 2 = 1_320)
          {
            id: 'g1',
            amountCents: 6_340,
            occurredAt: '2026-11-30T23:50:00-07:00', // BUG-002: sigue siendo noviembre local
          },
          // $41.00 -> sube a $50.00 (delta 900 * 2 = 1_800 -> tope 1_500)
          {
            id: 'g2',
            amountCents: 4_100,
            occurredAt: '2026-11-12T14:00:00-07:00',
          },
          // Múltiplo exacto $100.00 -> 0 aporte
          {
            id: 'g3',
            amountCents: 10_000,
            occurredAt: '2026-11-15T14:00:00-07:00',
          },
          // Otro mes (diciembre) -> excluido por mesFiltro
          {
            id: 'g4',
            amountCents: 5_200,
            occurredAt: '2026-12-01T10:00:00-07:00',
          },
          // Borrado lógico -> ignorado
          {
            id: 'g5',
            amountCents: 3_100,
            occurredAt: '2026-11-05T10:00:00-07:00',
            deletedAt: '2026-11-06T10:00:00-07:00',
          },
        ],
      });

      expect(resultado.transaccionesEvaluadasCount).toBe(3);
      expect(resultado.transaccionesConRedondeoCount).toBe(2);
      expect(resultado.totalGastoOriginalCents).toBe(6_340 + 4_100 + 10_000);
      expect(resultado.totalRedondeadoCents).toBe(7_000 + 5_000 + 10_000);
      expect(resultado.totalRedondeoCents).toBe(1_320 + 1_500);
      expect(resultado.topeAplicado).toBe(true);
    });

    it('soporta incluirMultiplosExactos y topeTotalPeriodoCents', () => {
      const res = SavingsSweepEngine.calcularRedondeo({
        multiploRedondeoCents: 5_000, // $50.00 MXN
        incluirMultiplosExactos: true,
        topeTotalPeriodoCents: 6_000,
        gastos: [
          { id: '1', amountCents: 10_000 }, // exacto -> aporta 5_000
          { id: '2', amountCents: 12_000 }, // faltan 3_000 -> cap a 1_000 restantes
        ],
      });

      expect(res.totalRedondeoCents).toBe(6_000);
      expect(res.topeAplicado).toBe(true);
    });

    it('rechaza parámetros inválidos en redondeo', () => {
      expect(() =>
        calcularAhorroPorRedondeo({ gastos: [], multiploRedondeoCents: 50 }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularAhorroPorRedondeo({ gastos: [], multiplicador: 0 }),
      ).toThrow(MoneyError);
      expect(() =>
        calcularAhorroPorRedondeo({ gastos: [], mesFiltro: '2026-13' }),
      ).toThrow(DateError);
      expect(() =>
        calcularAhorroPorRedondeo({
          gastos: [{ id: 'sin-fecha', amountCents: 1_200 }],
          mesFiltro: '2026-11',
        }),
      ).toThrow(DateError);
    });
  });

  describe('construcción de pool y estrategias deterministas sin deriva de centavos', () => {
    it('construye pool desde flujoLibre, redondeo y reserva de seguridad conservando cada centavo', () => {
      const pool = construirPoolBarridoCero({
        flujoLibre: {
          ingresoNetoCents: 3_000_000,
          gastoTotalCents: 2_200_000,
          servicioDeudaCents: 300_000,
        },
        configRedondeo: {
          gastos: [
            { id: 'r1', amountCents: 14_350 }, // +650
            { id: 'r2', amountCents: 8_120 }, // +880
          ],
          multiploRedondeoCents: 1_000,
        },
        ahorroRedirigidoManualCents: 25_000,
        reservaSeguridadCents: 100_000,
      });

      // Excedente: 500_000, redondeo: 1_530, redirigido: 25_000 -> bruto: 526_530
      expect(pool.excedentePresupuestarioCents).toBe(500_000);
      expect(pool.ahorroPorRedondeoCents).toBe(1_530);
      expect(pool.ahorroRedirigidoRecurrentesCents).toBe(25_000);
      expect(pool.poolBrutoCents).toBe(526_530);
      expect(pool.reservaRetenidaCents).toBe(100_000);
      expect(pool.poolDisponibleParaBarridoCents).toBe(426_530);
      expect(
        pool.poolDisponibleParaBarridoCents + pool.reservaRetenidaCents,
      ).toBe(pool.poolBrutoCents);
    });

    it('ejecuta cascada_urgencia respetando prioridad, fecha límite, tope temporal y base cero', () => {
      const metas: MetaBarridoInput[] = [
        {
          id: 'm-baja',
          nombre: 'Viaje',
          prioridad: 'baja',
          objetivoCents: 500_000,
          actualCents: 0,
          fechaLimite: '2027-01-01',
          cuotaMaximaPeriodoCents: 10_000,
        },
        {
          id: 'm-alta-tarde',
          nombre: 'Laptop',
          prioridad: 'alta',
          objetivoCents: 300_000,
          actualCents: 100_000,
          fechaLimite: '2027-06-01',
        },
        {
          id: 'm-alta-pronto',
          nombre: 'Fondo Emergencia',
          prioridad: 'alta',
          objetivoCents: 200_000,
          actualCents: 50_000,
          fechaLimite: '2027-02-01',
          cuotaMaximaPeriodoCents: 100_000,
        },
      ];

      // Pool 360_000:
      // Pasada 1: m-alta-pronto toma 100_000 (tope), m-alta-tarde toma 200_000 (completa!), m-baja toma 10_000 (tope)
      // Pasada 2 (base cero): los 50_000 restantes regresan a m-alta-pronto -> completa 200_000 (0 residuos)
      const res = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: 360_000 },
        metas,
        estrategia: 'cascada_urgencia',
      });

      expect(res.invarianteCeroResiduosValido).toBe(true);
      expect(res.totalDistribuidoCents).toBe(360_000);
      expect(res.excedenteNoAsignadoCents).toBe(0);
      expect(res.nuevasMetasCompletadasCount).toBe(2);

      const mapa = new Map(res.asignaciones.map((a) => [a.id, a]));
      expect(mapa.get('m-alta-pronto')?.aporteAsignadoCents).toBe(150_000);
      expect(mapa.get('m-alta-pronto')?.metaCompletada).toBe(true);
      expect(mapa.get('m-alta-tarde')?.aporteAsignadoCents).toBe(200_000);
      expect(mapa.get('m-baja')?.aporteAsignadoCents).toBe(10_000);
    });

    it('es invariante ante permutaciones y distribuye centavos primos indivisibles sin deriva', () => {
      const metasA: MetaBarridoInput[] = [
        { id: 'z-meta', nombre: 'Z', prioridad: 'alta', objetivoCents: 1_000_000, actualCents: 0 },
        { id: 'a-meta', nombre: 'A', prioridad: 'alta', objetivoCents: 1_000_000, actualCents: 0 },
        { id: 'm-meta', nombre: 'M', prioridad: 'media', objetivoCents: 1_000_000, actualCents: 0 },
      ];
      const metasB = [metasA[2]!, metasA[0]!, metasA[1]!];

      const poolIndivisible = 100_007; // primo indivisible
      const resA = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: poolIndivisible },
        metas: metasA,
        estrategia: 'proporcional_ponderado',
      });
      const resB = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: poolIndivisible },
        metas: metasB,
        estrategia: 'proporcional_ponderado',
      });

      expect(resA.invarianteCeroResiduosValido).toBe(true);
      expect(resA.totalDistribuidoCents).toBe(poolIndivisible);
      expect(resA.excedenteNoAsignadoCents).toBe(0);

      for (const a of resA.asignaciones) {
        const b = resB.asignaciones.find((item) => item.id === a.id)!;
        expect(a.aporteAsignadoCents).toBe(b.aporteAsignadoCents);
      }
    });

    it('redistribuye sobrantes en porcentaje_fijo_bps y pesoAsignacion cuando una meta se satura', () => {
      const metasPorc: MetaBarridoInput[] = [
        {
          id: 'g1',
          nombre: 'Meta Corta',
          prioridad: 'alta',
          objetivoCents: 50_000,
          actualCents: 30_000, // falta solo 20_000
          porcentajeObjetivoBps: 5_000,
        },
        {
          id: 'g2',
          nombre: 'Meta Mediana',
          prioridad: 'media',
          objetivoCents: 500_000,
          actualCents: 0,
          porcentajeObjetivoBps: 3_000,
        },
        {
          id: 'g3',
          nombre: 'Meta Larga',
          prioridad: 'baja',
          objetivoCents: 500_000,
          actualCents: 0,
          porcentajeObjetivoBps: 2_000,
        },
      ];

      // Pool 100_003: g1 recibiría 50_001 pero satura en 20_000; los 80_003 restantes se reparten 3:2 entre g2 y g3
      const resPorc = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: 100_003 },
        metas: metasPorc,
        estrategia: 'porcentaje_fijo_bps',
      });

      expect(resPorc.invarianteCeroResiduosValido).toBe(true);
      expect(resPorc.totalDistribuidoCents).toBe(100_003);
      expect(resPorc.excedenteNoAsignadoCents).toBe(0);
      const g1 = resPorc.asignaciones.find((a) => a.id === 'g1')!;
      const g2 = resPorc.asignaciones.find((a) => a.id === 'g2')!;
      const g3 = resPorc.asignaciones.find((a) => a.id === 'g3')!;
      expect(g1.aporteAsignadoCents).toBe(20_000);
      expect(g1.metaCompletada).toBe(true);
      // 80_003 * 3/5 = 48_001.8 -> 48_002; 80_003 * 2/5 = 32_001.2 -> 32_001
      expect(g2.aporteAsignadoCents).toBe(48_002);
      expect(g3.aporteAsignadoCents).toBe(32_001);

      // Con pesoAsignacion personalizado
      const resPesos = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: 10_001 },
        metas: [
          {
            id: 'p1',
            nombre: 'P1',
            prioridad: 'alta',
            objetivoCents: 100_000,
            actualCents: 0,
            pesoAsignacion: 3,
          },
          {
            id: 'p2',
            nombre: 'P2',
            prioridad: 'baja',
            objetivoCents: 100_000,
            actualCents: 0,
            pesoAsignacion: 1,
          },
        ],
        estrategia: 'proporcional_ponderado',
      });
      expect(resPesos.totalDistribuidoCents).toBe(10_001);
      expect(resPesos.asignaciones[0]?.aporteAsignadoCents).toBe(7_501);
      expect(resPesos.asignaciones[1]?.aporteAsignadoCents).toBe(2_500);
    });

    it('retorna excedente por saturación cuando todas las metas llegan al 100% y valida errores', () => {
      const resSaturado = ejecutarBarridoAhorro({
        pool: { excedentePresupuestarioCents: 50_000 },
        metas: [
          {
            id: 'unica',
            nombre: 'Meta Casi Completa',
            prioridad: 'alta',
            objetivoCents: 100_000,
            actualCents: 85_000,
          },
        ],
      });

      expect(resSaturado.totalDistribuidoCents).toBe(15_000);
      expect(resSaturado.excedenteNoAsignadoCents).toBe(35_000);
      expect(resSaturado.invarianteCeroResiduosValido).toBe(true);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            {
              id: 'a',
              nombre: 'A',
              prioridad: 'alta',
              objetivoCents: 100_000,
              actualCents: 0,
              porcentajeObjetivoBps: 6_000,
            },
          ],
          estrategia: 'porcentaje_fijo_bps',
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            {
              id: 'bad-date',
              nombre: 'Fecha mala',
              prioridad: 'alta',
              objetivoCents: 100_000,
              actualCents: 0,
              fechaLimite: '2026-02-30',
            },
          ],
        }),
      ).toThrow(DateError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            { id: 'dup', nombre: '1', prioridad: 'alta', objetivoCents: 10_000, actualCents: 0 },
            { id: 'dup', nombre: '2', prioridad: 'media', objetivoCents: 10_000, actualCents: 0 },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirPoolBarridoCero({
          excedentePresupuestarioCents: 1_000,
          flujoLibre: { ingresoNetoCents: 5_000, gastoTotalCents: 4_000 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        construirPoolBarridoCero({
          ahorroRedondeoCents: 500,
          configRedondeo: { gastos: [] },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [{ id: 'x', nombre: 'X', prioridad: 'alta', objetivoCents: 0, actualCents: 0 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [{ id: 'x', nombre: 'X', prioridad: 'alta', objetivoCents: 10_000, actualCents: -1 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            {
              id: 'x',
              nombre: 'X',
              prioridad: 'alta',
              objetivoCents: 10_000,
              actualCents: 0,
              pesoAsignacion: -1,
            },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            {
              id: 'x',
              nombre: 'X',
              prioridad: 'alta',
              objetivoCents: 10_000,
              actualCents: 0,
              porcentajeObjetivoBps: 10_001,
            },
          ],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        ejecutarBarridoAhorro({
          pool: { excedentePresupuestarioCents: 10_000 },
          metas: [
            {
              id: 'x',
              nombre: 'X',
              prioridad: 'alta',
              objetivoCents: 10_000,
              actualCents: 0,
              porcentajeObjetivoBps: 0,
            },
          ],
          estrategia: 'porcentaje_fijo_bps',
          exigirSuma100Porc: false,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        anualizarFlujoBarridoCents(Number.MAX_SAFE_INTEGER),
      ).toThrow(MoneyError);
    });
  });

  describe('integración con SubscriptionAuditEngine (recurrentes) y simulación multi-periodo', () => {
    it('redirige ahorros de zombis, duplicados, price creep y micro-fugas acelerando metas activas', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({ id: 'gym-zombi', nombre: 'Smart Fit', amountCents: 59_900 }),
        crearRecurrente({ id: 'music-1', nombre: 'Spotify', amountCents: 12_900 }),
        crearRecurrente({ id: 'music-2', nombre: 'Apple Music', amountCents: 12_900 }),
        crearRecurrente({ id: 'stream', nombre: 'Netflix', amountCents: 19_900 }),
      ];

      const gastosAuditoria: GastoAuditoriaInput[] = [
        {
          id: 'nf-1',
          nombre: 'Netflix',
          amountCents: 19_900,
          occurredAt: '2026-10-05T10:00:00-07:00',
        },
        {
          id: 'nf-2',
          nombre: 'Netflix',
          amountCents: 24_900, // +5_000 price creep
          occurredAt: '2026-11-05T10:00:00-07:00',
        },
        // 4 cafés de $80 con cadencia irregular en 1 mes -> 32_000 -> 50% recorte = 16_000/mes
        { id: 'cf-1', nombre: 'Café Local', amountCents: 8_000, occurredAt: '2026-11-02T09:00:00-07:00' },
        { id: 'cf-2', nombre: 'Café Local', amountCents: 8_000, occurredAt: '2026-11-04T09:00:00-07:00' },
        { id: 'cf-3', nombre: 'Café Local', amountCents: 8_000, occurredAt: '2026-11-14T09:00:00-07:00' },
        { id: 'cf-4', nombre: 'Café Local', amountCents: 8_000, occurredAt: '2026-11-26T09:00:00-07:00' },
      ];

      const senalesUso: SenalUsoSuscripcion[] = [
        { suscripcionId: 'gym-zombi', usosUltimos30Dias: 0, diasSinUso: 75 },
        { suscripcionId: 'music-1', usosUltimos30Dias: 28 },
        { suscripcionId: 'music-2', usosUltimos30Dias: 2 },
      ];

      const reporteAuditoria = SubscriptionAuditEngine.auditar({
        recurrentes,
        gastos: gastosAuditoria,
        senalesUso,
        mesesVentanaMicroFugas: 1,
        umbrales: { factorReduccionMicroFugasBps: 5_000 },
      });

      // Zombi (59_900) + Duplicada (12_900) + Price creep (5_000) + Micro-fuga (16_000) = 93_800/mes
      expect(reporteAuditoria.roiAnual.ahorroMensualRecuperableCents).toBe(93_800);

      // Filtrado parcial sin micro-fugas: 59_900 + 12_900 + 5_000 = 77_800
      const soloSuscripciones = extraerAhorroRedirigidoDeAuditoria(reporteAuditoria, {
        incluirMicroFugas: false,
      });
      expect(soloSuscripciones.ahorroMensualRedirigidoCents).toBe(77_800);

      // Selección explícita por tipos e ids evitando doble conteo de suscripción
      const soloZombiYCreep = extraerAhorroRedirigidoDeAuditoria(reporteAuditoria, {
        tiposIncluidos: ['zombi', 'price_creep'],
      });
      expect(soloZombiYCreep.ahorroMensualRedirigidoCents).toBe(59_900 + 5_000);
      expect(soloZombiYCreep.desgloseMensualPorTipo.zombiCents).toBe(59_900);
      expect(soloZombiYCreep.desgloseMensualPorTipo.priceCreepCents).toBe(5_000);

      const metas: MetaBarridoInput[] = [
        {
          id: 'emergencia',
          nombre: 'Fondo de Emergencia',
          prioridad: 'alta',
          objetivoCents: 1_200_000,
          actualCents: 200_000, // falta 1_000_000
          aporteMensualBaseCents: 50_000, // sin barrido: 20 meses
          cuotaMinimaSugeridaCents: 60_000,
        },
        {
          id: 'vacaciones',
          nombre: 'Vacaciones',
          prioridad: 'baja',
          objetivoCents: 400_000,
          actualCents: 100_000,
          aporteMensualBaseCents: 25_000, // sin barrido: 12 meses
        },
      ];

      const barrido = SavingsSweepEngine.ejecutarBarrido({
        estrategia: 'proporcional_ponderado',
        metas,
        pool: {
          excedentePresupuestarioCents: 40_000,
          auditoriaSuscripciones: reporteAuditoria,
          configRedondeo: {
            gastos: [
              { id: 't1', amountCents: 14_300 }, // +700
              { id: 't2', amountCents: 9_500 }, // +500
            ],
            multiploRedondeoCents: 1_000,
          },
        },
      });

      // Pool total = 40_000 + 1_200 + 93_800 = 135_000
      expect(barrido.pool.poolDisponibleParaBarridoCents).toBe(135_000);
      expect(barrido.pool.ahorroRedirigidoAnualProyectadoCents).toBe(
        anualizarFlujoBarridoCents(93_800),
      );
      expect(barrido.invarianteCeroResiduosValido).toBe(true);
      expect(barrido.totalDistribuidoCents).toBe(135_000);
      expect(barrido.maximoMesesAcelerados).toBeGreaterThan(0);

      const asigEmergencia = barrido.asignaciones.find((a) => a.id === 'emergencia')!;
      expect(asigEmergencia.mesesRestantesSinBarrido).toBe(20);
      expect(asigEmergencia.mesesRestantesConBarrido).toBeLessThan(10);
      expect(asigEmergencia.mesesAcelerados).toBeGreaterThanOrEqual(10);
    });

    it('simula cascada multi-periodo con rollover automático al completar la primera meta', () => {
      const sim = simularBarridoMultiPeriodo({
        meses: 6,
        estrategia: 'cascada_urgencia',
        excedenteMensualCents: 50_000,
        ahorroRedondeoMensualCents: 10_000,
        metas: [
          {
            id: 'corta',
            nombre: 'Meta Rápida',
            prioridad: 'alta',
            objetivoCents: 120_000,
            actualCents: 20_000, // falta 100_000
            aporteMensualBaseCents: 10_000,
          },
          {
            id: 'larga',
            nombre: 'Meta Grande',
            prioridad: 'media',
            objetivoCents: 300_000,
            actualCents: 0,
            aporteMensualBaseCents: 10_000,
          },
        ],
      });

      expect(sim.mesesSimulados).toBe(6);
      // Mes 1: corta +10k base +60k barrido -> 90k. Mes 2: corta +10k base (100k), +20k barrido -> 120k (completa!), rollover +40k a larga!
      expect(sim.trayectoriaMensual[1]?.asignacionesPorMetaId['corta']).toBe(20_000);
      expect(sim.trayectoriaMensual[1]?.asignacionesPorMetaId['larga']).toBe(40_000);
      expect(sim.mesesHastaTodasCompletas).toBe(6);
      expect(sim.totalExcedenteSaturacionCents).toBe(40_000);

      const yaCompleta = simularBarridoMultiPeriodo({
        meses: 2,
        excedenteMensualCents: 10_000,
        metas: [
          {
            id: 'done',
            nombre: 'Lista',
            prioridad: 'alta',
            objetivoCents: 50_000,
            actualCents: 50_000,
          },
        ],
      });
      expect(yaCompleta.mesesHastaTodasCompletas).toBe(0);
      expect(yaCompleta.totalExcedenteSaturacionCents).toBe(20_000);

      expect(() =>
        simularBarridoMultiPeriodo({ metas: [], meses: 0 }),
      ).toThrow(MoneyError);
    });
  });
});
