/**
 * Pruebas unitarias para el motor de auditoría de suscripciones, detección de
 * zombis, duplicados, price creep, micro-fugas y ROI anual en centavos.
 */

import { DateError } from '@/shared/lib/date';
import { MoneyError } from '@/shared/lib/money';

import {
  SubscriptionAuditEngine,
  UMBRALES_AUDITORIA_DEFAULT,
  anualizarMontoSuscripcionCents,
  auditarSuscripcionesYFugas,
  calcularRoiAnualAhorro,
  detectarMicroFugas,
  detectarPriceCreep,
  detectarSuscripcionesDuplicadas,
  detectarSuscripcionesZombi,
  normalizarNombreComercio,
  type GastoAuditoriaInput,
  type SenalUsoSuscripcion,
} from './subscriptionAuditEngine';
import type { Recurrente } from './types';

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

function crearGasto(
  overrides: Partial<GastoAuditoriaInput> & {
    id: string;
    nombre: string;
    amountCents: number;
    occurredAt: string;
  },
): GastoAuditoriaInput {
  return {
    ...overrides,
  };
}

describe('SubscriptionAuditEngine', () => {
  describe('normalización y anualización en centavos', () => {
    it('normaliza variantes comerciales, acentos y códigos de referencia', () => {
      expect(normalizarNombreComercio('  NETFLIX.COM *AB12  ')).toBe('netflix');
      expect(normalizarNombreComercio('Café Punta del Cielo #441 MX')).toBe(
        'cafe punta del cielo',
      );
      expect(normalizarNombreComercio('Spotify S.A. de C.V.')).toBe('spotify');
    });

    it('anualiza montos semanales, mensuales y anuales con redondeo half-up BigInt', () => {
      // Semanal: $100.00 (10_000) -> 52 semanas = 520_000 anual; 520_000 / 12 = 43_333.33 -> 43_333 mensual
      expect(anualizarMontoSuscripcionCents(10_000, 'semanal')).toEqual({
        mensualEquivalenteCents: 43_333,
        anualCents: 520_000,
      });

      expect(anualizarMontoSuscripcionCents(21_900, 'mensual')).toEqual({
        mensualEquivalenteCents: 21_900,
        anualCents: 262_800,
      });

      // Anual: $1,000.00 (100_000) -> 100_000 / 12 = 8_333.33 -> 8_333 mensual
      expect(anualizarMontoSuscripcionCents(100_000, 'anual')).toEqual({
        mensualEquivalenteCents: 8_333,
        anualCents: 100_000,
      });

      // Redondeo >= 0.5 sube: $100.02 anual -> 10_002 / 12 = 833.5 -> 834
      expect(anualizarMontoSuscripcionCents(10_002, 'anual')).toEqual({
        mensualEquivalenteCents: 834,
        anualCents: 10_002,
      });
    });

    it('rechaza montos negativos, decimales o desbordamiento con MoneyError', () => {
      expect(() => anualizarMontoSuscripcionCents(-100, 'mensual')).toThrow(
        MoneyError,
      );
      expect(() => anualizarMontoSuscripcionCents(10.5, 'mensual')).toThrow(
        MoneyError,
      );
      expect(() =>
        anualizarMontoSuscripcionCents(Number.MAX_SAFE_INTEGER, 'semanal'),
      ).toThrow(MoneyError);
      expect(() =>
        anualizarMontoSuscripcionCents(Number.MAX_SAFE_INTEGER, 'mensual'),
      ).toThrow(MoneyError);
    });
  });

  describe('detección de suscripciones zombis', () => {
    it('identifica zombis por cero usos, inactividad >= 45 días, prueba convertida y baja marcada', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({ id: 'gym', nombre: 'Smart Fit', amountCents: 59_900 }),
        crearRecurrente({ id: 'cloud', nombre: 'Dropbox', amountCents: 22_000 }),
        crearRecurrente({ id: 'trial', nombre: 'Canva Pro', amountCents: 14_900 }),
        crearRecurrente({ id: 'cancel', nombre: 'Paramount+', amountCents: 10_900 }),
        crearRecurrente({ id: 'healthy', nombre: 'Spotify', amountCents: 12_900 }),
      ];

      const senalesUso: SenalUsoSuscripcion[] = [
        { suscripcionId: 'gym', usosUltimos30Dias: 0, diasSinUso: 62 },
        {
          nombre: 'Dropbox',
          ultimoUsoAt: '2026-09-15T12:00:00-07:00', // 86 días antes de 2026-12-10
          usosUltimos30Dias: 1,
        },
        {
          suscripcionId: 'trial',
          pruebaGratuitaConvertida: true,
          diasSinUso: 14,
        },
        { suscripcionId: 'cancel', marcadaParaCancelar: true, costoCancelacionCents: 5_000 },
        {
          suscripcionId: 'healthy',
          ultimoUsoAt: '2026-12-08T19:00:00-07:00',
          usosUltimos30Dias: 24,
        },
      ];

      const reporte = auditarSuscripcionesYFugas({
        recurrentes,
        senalesUso,
        fechaReferenciaIso: '2026-12-10T12:00:00-07:00',
      });

      expect(reporte.zombis).toHaveLength(4);
      const razones = new Map(reporte.zombis.map((z) => [z.suscripcionId, z]));

      expect(razones.get('gym')?.razon).toBe('cero_usos_en_periodo');
      expect(razones.get('gym')?.costoPorUsoMensualCents).toBeNull();
      expect(razones.get('gym')?.ahorroAnualCents).toBe(718_800);
      expect(razones.get('gym')?.severidad).toBe('critica');

      expect(razones.get('cloud')?.razon).toBe('sin_uso_reciente');
      expect(razones.get('cloud')?.diasSinUso).toBe(86);
      expect(razones.get('cloud')?.costoPorUsoMensualCents).toBe(22_000);

      expect(razones.get('trial')?.razon).toBe('prueba_gratuita_convertida');
      expect(razones.get('cancel')?.razon).toBe('marcada_para_baja');
      expect(razones.has('healthy')).toBe(false);
      expect(reporte.roiAnual.costoCancelacionTotalCents).toBe(5_000);
    });

    it('rechaza fechas sin offset explícito y días negativos', () => {
      expect(() =>
        detectarSuscripcionesZombi(
          [],
          [],
          '2026-12-10',
          UMBRALES_AUDITORIA_DEFAULT,
        ),
      ).toThrow(DateError);

      expect(() =>
        auditarSuscripcionesYFugas({
          recurrentes: [
            crearRecurrente({ id: 'r1', nombre: 'Gym', amountCents: 50_000 }),
          ],
          senalesUso: [{ suscripcionId: 'r1', diasSinUso: -1 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          recurrentes: [
            crearRecurrente({ id: 'r1', nombre: 'Gym', amountCents: 50_000 }),
          ],
          senalesUso: [{ suscripcionId: 'r1', usosUltimos30Dias: -2 }],
        }),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          recurrentes: [
            crearRecurrente({ id: 'r1', nombre: 'Gym', amountCents: 50_000 }),
          ],
          senalesUso: [{ suscripcionId: 'r1', costoCancelacionCents: -100 }],
        }),
      ).toThrow(MoneyError);
    });
  });

  describe('detección de suscripciones duplicadas y solapamiento funcional', () => {
    it('detecta duplicados del mismo servicio en recurrentes y cobros paralelos en gastos', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({
          id: 'nf-1',
          nombre: 'Netflix Estándar',
          amountCents: 21_900,
        }),
        crearRecurrente({
          id: 'nf-2',
          nombre: 'NETFLIX.COM *9012',
          amountCents: 29_900,
        }),
      ];

      const gastos: GastoAuditoriaInput[] = [
        // Dos flujos separados de Spotify en los mismos meses (no registrados en recurrentes)
        crearGasto({
          id: 'sp-a1',
          nombre: 'Spotify Individual',
          amountCents: 12_900,
          occurredAt: '2026-10-03T10:00:00-07:00',
        }),
        crearGasto({
          id: 'sp-a2',
          nombre: 'Spotify Individual',
          amountCents: 12_900,
          occurredAt: '2026-11-03T10:00:00-07:00',
        }),
        crearGasto({
          id: 'sp-b1',
          nombre: 'Spotify',
          amountCents: 16_900,
          occurredAt: '2026-10-18T10:00:00-07:00',
        }),
        crearGasto({
          id: 'sp-b2',
          nombre: 'Spotify',
          amountCents: 16_900,
          occurredAt: '2026-11-18T10:00:00-07:00',
        }),
      ];

      const reporte = SubscriptionAuditEngine.auditar({
        recurrentes,
        gastos,
        senalesUso: [
          { suscripcionId: 'nf-1', usosUltimos30Dias: 14 },
          { suscripcionId: 'nf-2', usosUltimos30Dias: 2 },
        ],
      });

      const dupNetflix = reporte.duplicadas.find(
        (d) => d.etiquetaGrupo === 'netflix',
      );
      expect(dupNetflix).toBeDefined();
      expect(dupNetflix?.tipoDuplicado).toBe('mismo_servicio');
      expect(dupNetflix?.suscripcionConservadaId).toBe('nf-1');
      expect(dupNetflix?.suscripcionesRedundantes.map((r) => r.id)).toEqual([
        'nf-2',
      ]);
      expect(dupNetflix?.ahorroMensualConsolidacionCents).toBe(29_900);

      const dupSpotify = reporte.duplicadas.find(
        (d) => d.etiquetaGrupo === 'spotify',
      );
      expect(dupSpotify).toBeDefined();
      expect(dupSpotify?.tipoDuplicado).toBe('mismo_servicio');
      expect(dupSpotify?.ahorroMensualConsolidacionCents).toBe(16_900);
    });

    it('detecta solapamiento en familias funcionales y grupos personalizados sin falsos positivos', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({ id: 'v1', nombre: 'Netflix', amountCents: 21_900 }),
        crearRecurrente({ id: 'v2', nombre: 'Disney+', amountCents: 17_900 }),
        crearRecurrente({ id: 'v3', nombre: 'HBO Max', amountCents: 14_900 }),
        crearRecurrente({ id: 'm1', nombre: 'Spotify', amountCents: 12_900 }),
        crearRecurrente({ id: 'n1', nombre: 'Reforma Digital', amountCents: 9_900 }),
        crearRecurrente({ id: 'n2', nombre: 'El Norte', amountCents: 11_900 }),
      ];

      const reporte = auditarSuscripcionesYFugas({
        recurrentes,
        senalesUso: [
          { suscripcionId: 'v1', usosUltimos30Dias: 20 },
          { suscripcionId: 'v2', usosUltimos30Dias: 8 },
          { suscripcionId: 'v3', usosUltimos30Dias: 1 },
        ],
        gruposEquivalencia: {
          prensa: ['reforma digital', 'el norte'],
        },
      });

      const solapeVideo = reporte.duplicadas.find(
        (d) => d.etiquetaGrupo === 'streaming_video',
      );
      expect(solapeVideo).toBeDefined();
      expect(solapeVideo?.tipoDuplicado).toBe('solapamiento_familia');
      expect(solapeVideo?.suscripcionConservadaId).toBe('v1');
      expect(solapeVideo?.suscripcionesRedundantes).toHaveLength(2);
      expect(solapeVideo?.ahorroMensualConsolidacionCents).toBe(17_900 + 14_900);

      const solapePrensa = reporte.duplicadas.find(
        (d) => d.etiquetaGrupo === 'prensa',
      );
      expect(solapePrensa).toBeDefined();
      expect(solapePrensa?.ahorroMensualConsolidacionCents).toBe(11_900);

      // Spotify es único en streaming_musica y no debe generar duplicado
      expect(
        reporte.duplicadas.some((d) => d.etiquetaGrupo === 'streaming_musica'),
      ).toBe(false);
    });

    it('respeta maxSuscripcionesPorFamilia configurable y desempata de forma determinista por id', () => {
      const reporte = auditarSuscripcionesYFugas({
        recurrentes: [
          crearRecurrente({ id: 'c1', nombre: 'iCloud', amountCents: 4_900 }),
          crearRecurrente({ id: 'c2', nombre: 'Google One', amountCents: 3_900 }),
        ],
        umbrales: { maxSuscripcionesPorFamilia: 2 },
      });

      expect(reporte.duplicadas).toHaveLength(0);

      // Dos cobros con el mismo nombre exacto en los mismos meses (flujos paralelos)
      const reporteParalelo = auditarSuscripcionesYFugas({
        gastos: [
          crearGasto({
            id: 'p1',
            nombre: 'Dropbox',
            amountCents: 20_000,
            occurredAt: '2026-10-02T10:00:00-07:00',
            esSuscripcion: true,
          }),
          crearGasto({
            id: 'p2',
            nombre: 'Dropbox',
            amountCents: 20_000,
            occurredAt: '2026-10-16T10:00:00-07:00',
            esSuscripcion: true,
          }),
          crearGasto({
            id: 'p3',
            nombre: 'Dropbox',
            amountCents: 20_000,
            occurredAt: '2026-11-02T10:00:00-07:00',
            esSuscripcion: true,
          }),
          crearGasto({
            id: 'p4',
            nombre: 'Dropbox',
            amountCents: 20_000,
            occurredAt: '2026-11-16T10:00:00-07:00',
            esSuscripcion: true,
          }),
        ],
      });

      expect(reporteParalelo.duplicadas).toHaveLength(1);
      expect(reporteParalelo.duplicadas[0]?.tipoDuplicado).toBe('mismo_servicio');
      expect(reporteParalelo.duplicadas[0]?.ahorroMensualConsolidacionCents).toBe(20_000);

      // Desempate por id cuando uso y monto son idénticos
      const dupEmpate = detectarSuscripcionesDuplicadas([
        {
          id: 'b-sub',
          nombreOriginal: 'iCloud',
          claveNormalizada: 'icloud',
          marcaBase: 'icloud',
          familiaServicio: 'almacenamiento_nube',
          frecuencia: 'mensual',
          amountCents: 4_900,
          mensualEquivalenteCents: 4_900,
          anualCents: 58_800,
          origen: 'recurrente_declarado',
          costoCancelacionCents: 0,
        },
        {
          id: 'a-sub',
          nombreOriginal: 'Google One',
          claveNormalizada: 'google one',
          marcaBase: 'google one',
          familiaServicio: 'almacenamiento_nube',
          frecuencia: 'mensual',
          amountCents: 4_900,
          mensualEquivalenteCents: 4_900,
          anualCents: 58_800,
          origen: 'recurrente_declarado',
          costoCancelacionCents: 0,
        },
        {
          id: 'b-same',
          nombreOriginal: 'iCloud',
          claveNormalizada: 'icloud',
          marcaBase: 'icloud',
          familiaServicio: 'almacenamiento_nube',
          frecuencia: 'mensual',
          amountCents: 4_900,
          mensualEquivalenteCents: 4_900,
          anualCents: 58_800,
          origen: 'recurrente_declarado',
          costoCancelacionCents: 0,
        },
      ]);

      const dupMarca = dupEmpate.find((d) => d.tipoDuplicado === 'mismo_servicio');
      expect(dupMarca?.suscripcionConservadaId).toBe('b-same');
      const dupFam = dupEmpate.find((d) => d.tipoDuplicado === 'solapamiento_familia');
      expect(dupFam?.suscripcionConservadaId).toBe('a-sub');
    });
  });

  describe('detección de price creep', () => {
    it('detecta alzas graduales ordenando instantes locales sin importar el orden de entrada', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({
          id: 'nf',
          nombre: 'Netflix',
          amountCents: 19_900,
        }),
      ];

      // Desordenado y con distintos offsets horarios
      const gastos: GastoAuditoriaInput[] = [
        crearGasto({
          id: 'g3',
          nombre: 'Netflix',
          amountCents: 24_900,
          occurredAt: '2026-11-05T10:00:00-07:00',
        }),
        crearGasto({
          id: 'g1',
          nombre: 'NETFLIX.COM *01',
          amountCents: 19_900,
          occurredAt: '2026-09-05T23:30:00-07:00',
        }),
        crearGasto({
          id: 'g2',
          nombre: 'Netflix',
          amountCents: 21_900,
          occurredAt: '2026-10-06T03:00:00Z', // 2026-10-05T20:00-07:00
        }),
      ];

      const reporte = auditarSuscripcionesYFugas({ recurrentes, gastos });

      expect(reporte.priceCreeps).toHaveLength(1);
      const creep = reporte.priceCreeps[0]!;
      expect(creep.suscripcionId).toBe('nf');
      expect(creep.montoInicialCents).toBe(19_900);
      expect(creep.montoActualCents).toBe(24_900);
      expect(creep.incrementoPorPeriodoCents).toBe(5_000);
      expect(creep.incrementoMensualEquivalenteCents).toBe(5_000);
      expect(creep.incrementoAnualCents).toBe(60_000);
      // 5000 / 19900 * 10000 = 2512.56 -> 2513 bps (25.13%)
      expect(creep.incrementoBps).toBe(2_513);
      expect(creep.cantidadAumentos).toBe(2);
      expect(creep.discrepanciaContraDeclarado).toBe(true);
      expect(creep.historialPreciosCents).toEqual([19_900, 21_900, 24_900]);
    });

    it('detecta price creep semanal y filtra aumentos por debajo del umbral', () => {
      const gastos: GastoAuditoriaInput[] = [
        // Suscripción semanal no declarada que sube de $100 a $120 (+20%)
        crearGasto({
          id: 'w1',
          nombre: 'Box Agua Purificada',
          amountCents: 10_000,
          occurredAt: '2026-11-01T10:00:00-07:00',
        }),
        crearGasto({
          id: 'w2',
          nombre: 'Box Agua Purificada',
          amountCents: 10_000,
          occurredAt: '2026-11-08T10:00:00-07:00',
        }),
        crearGasto({
          id: 'w3',
          nombre: 'Box Agua Purificada',
          amountCents: 12_000,
          occurredAt: '2026-11-15T10:00:00-07:00',
        }),
        // Variación mínima < 3% (10_000 -> 10_100 = 100 bps) no debe alertar
        crearGasto({
          id: 'm1',
          nombre: 'iCloud',
          amountCents: 10_000,
          occurredAt: '2026-10-10T10:00:00-07:00',
        }),
        crearGasto({
          id: 'm2',
          nombre: 'iCloud',
          amountCents: 10_100,
          occurredAt: '2026-11-10T10:00:00-07:00',
        }),
      ];

      const reporte = auditarSuscripcionesYFugas({ gastos });

      expect(reporte.priceCreeps).toHaveLength(1);
      expect(reporte.priceCreeps[0]?.frecuencia).toBe('semanal');
      expect(reporte.priceCreeps[0]?.incrementoAnualCents).toBe(2_000 * 52);
    });

    it('detecta price creep anual y discrepancia con un único cobro reciente mayor al declarado', () => {
      const reporte = auditarSuscripcionesYFugas({
        recurrentes: [
          crearRecurrente({
            id: 'ms',
            nombre: 'Microsoft 365',
            amountCents: 120_000,
            frecuencia: 'anual',
          }),
        ],
        gastos: [
          crearGasto({
            id: 'ms-1',
            nombre: 'Microsoft 365',
            amountCents: 144_000,
            occurredAt: '2026-11-15T10:00:00-07:00',
            esSuscripcion: true,
          }),
          crearGasto({
            id: 'ant-1',
            nombre: 'Dominio Web',
            amountCents: 30_000,
            occurredAt: '2025-11-01T10:00:00-07:00',
          }),
          crearGasto({
            id: 'ant-2',
            nombre: 'Dominio Web',
            amountCents: 36_000,
            occurredAt: '2026-11-05T10:00:00-07:00',
          }),
          // Gasto borrado o puntual de compra única no debe alertar
          crearGasto({
            id: 'puntual',
            nombre: 'Laptop',
            amountCents: 2_000_000,
            occurredAt: '2026-11-12T10:00:00-07:00',
          }),
          crearGasto({
            id: 'vacio',
            nombre: '***',
            amountCents: 5_000,
            occurredAt: '2026-11-12T10:00:00-07:00',
          }),
        ],
      });

      const msCreep = reporte.priceCreeps.find(
        (p) => p.suscripcionId === 'ms',
      );
      expect(msCreep?.discrepanciaContraDeclarado).toBe(true);
      expect(msCreep?.cantidadAumentos).toBe(1);
      expect(msCreep?.historialPreciosCents).toEqual([120_000, 144_000]);
      expect(msCreep?.incrementoAnualCents).toBe(24_000);
      expect(msCreep?.severidad).toBe('baja');

      const domCreep = reporte.priceCreeps.find(
        (p) => p.claveNormalizada === 'dominio web',
      );
      expect(domCreep?.frecuencia).toBe('anual');
      expect(domCreep?.incrementoAnualCents).toBe(6_000);

      expect(
        detectarPriceCreep([
          crearGasto({
            id: 'del',
            nombre: 'Algo',
            amountCents: 10_000,
            occurredAt: '2026-11-01T10:00:00-07:00',
            deletedAt: '2026-11-02T10:00:00-07:00',
          }),
        ]),
      ).toHaveLength(0);
    });
  });

  describe('detección de micro-fugas (gastos hormiga)', () => {
    it('agrupa por comercio y categoría sin duplicar items ni incluir suscripciones ni borrados', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({ id: 'ic', nombre: 'iCloud+', amountCents: 4_900 }),
      ];

      // Ventana de 2 meses locales (2026-10 y 2026-11); notar gasto del 31 oct 23:50-07:00 (BUG-002)
      const gastos: GastoAuditoriaInput[] = [
        // Suscripción formal de $49 (no debe caer en micro-fuga)
        crearGasto({
          id: 's1',
          nombre: 'iCloud+',
          amountCents: 4_900,
          occurredAt: '2026-10-15T10:00:00-07:00',
        }),
        // Borrado lógico ignorado
        crearGasto({
          id: 'del',
          nombre: 'Oxxo',
          amountCents: 9_000,
          occurredAt: '2026-11-02T10:00:00-07:00',
          deletedAt: '2026-11-03T10:00:00-07:00',
        }),
        // 4 visitas a Oxxo en 2 meses -> 8_500 * 4 = 34_000 / 2 = 17_000/mes
        crearGasto({
          id: 'ox1',
          nombre: 'Oxxo #120',
          amountCents: 8_500,
          occurredAt: '2026-10-31T23:50:00-07:00',
          categoryId: 'snacks',
        }),
        crearGasto({
          id: 'ox2',
          nombre: 'OXXO',
          amountCents: 8_500,
          occurredAt: '2026-11-04T12:00:00-07:00',
          categoryId: 'snacks',
        }),
        crearGasto({
          id: 'ox3',
          nombre: 'Oxxo',
          amountCents: 8_500,
          occurredAt: '2026-11-12T12:00:00-07:00',
          categoryId: 'snacks',
        }),
        crearGasto({
          id: 'ox4',
          nombre: 'Oxxo',
          amountCents: 8_500,
          occurredAt: '2026-11-22T12:00:00-07:00',
          categoryId: 'snacks',
        }),
        // Cafés dispersos distintos en misma categoría 'cafeteria' (3 visitas = 30_000 / 2 = 15_000/mes)
        crearGasto({
          id: 'cf1',
          nombre: 'Café Tostado',
          amountCents: 10_000,
          occurredAt: '2026-10-12T08:30:00-07:00',
          categoryId: 'cafeteria',
        }),
        crearGasto({
          id: 'cf2',
          nombre: 'Barra Espresso',
          amountCents: 10_000,
          occurredAt: '2026-11-05T08:30:00-07:00',
          categoryId: 'cafeteria',
        }),
        crearGasto({
          id: 'cf3',
          nombre: 'Latte Artesanal',
          amountCents: 10_000,
          occurredAt: '2026-11-19T08:30:00-07:00',
          categoryId: 'cafeteria',
        }),
      ];

      const reporte = auditarSuscripcionesYFugas({
        recurrentes,
        gastos,
        umbrales: { factorReduccionMicroFugasBps: 5_000 },
      });

      expect(reporte.mesesVentanaMicroFugas).toBe(2);
      expect(reporte.microFugas).toHaveLength(2);

      const oxxo = reporte.microFugas.find((m) => m.tipoAgrupacion === 'comercio');
      expect(oxxo?.cantidadTransacciones).toBe(4);
      expect(oxxo?.ticketPromedioCents).toBe(8_500);
      expect(oxxo?.gastoTotalVentanaCents).toBe(34_000);
      expect(oxxo?.gastoMensualEquivalenteCents).toBe(17_000);
      expect(oxxo?.gastoAnualProyectadoCents).toBe(204_000);
      expect(oxxo?.ahorroRecuperableMensualCents).toBe(8_500);
      expect(oxxo?.ahorroRecuperableAnualCents).toBe(102_000);

      const cafe = reporte.microFugas.find((m) => m.tipoAgrupacion === 'categoria');
      expect(cafe?.categoryId).toBe('cafeteria');
      expect(cafe?.gastoMensualEquivalenteCents).toBe(15_000);
      expect(cafe?.ahorroRecuperableAnualCents).toBe(90_000);
    });
  });

  describe('conservación de ahorro sin solapes y ROI anual compuesto en centavos', () => {
    it('evita doble contabilidad cuando una suscripción zombi también es duplicada y tuvo price creep', () => {
      const recurrentes: Recurrente[] = [
        crearRecurrente({ id: 's1', nombre: 'Netflix', amountCents: 21_900 }),
        crearRecurrente({ id: 's2', nombre: 'Netflix Backup', amountCents: 19_900 }),
      ];

      const gastos: GastoAuditoriaInput[] = [
        crearGasto({
          id: 'g1',
          nombre: 'Netflix Backup',
          amountCents: 19_900,
          occurredAt: '2026-10-05T10:00:00-07:00',
        }),
        crearGasto({
          id: 'g2',
          nombre: 'Netflix Backup',
          amountCents: 24_900,
          occurredAt: '2026-11-05T10:00:00-07:00',
        }),
      ];

      const senalesUso: SenalUsoSuscripcion[] = [
        { suscripcionId: 's1', usosUltimos30Dias: 15 },
        { suscripcionId: 's2', usosUltimos30Dias: 0, diasSinUso: 70 },
      ];

      const reporte = auditarSuscripcionesYFugas({
        recurrentes,
        gastos,
        senalesUso,
      });

      // s2 es zombi (19_900) y además duplicada de s1 (19_900) y con price creep (+5_000).
      // El ahorro neto total NO puede duplicarse ni exceder el gasto mensual de s2 (19_900).
      expect(reporte.roiAnual.ahorroMensualRecuperableCents).toBe(19_900);
      expect(reporte.roiAnual.ahorroAnualDirectoCents).toBe(19_900 * 12);
      expect(reporte.roiAnual.ahorroMensualRecuperableCents).toBeLessThanOrEqual(
        reporte.gastoMensualAuditableTotalCents,
      );

      const dupHallazgo = reporte.hallazgos.find((h) => h.tipo === 'duplicada');
      expect(dupHallazgo?.ahorroMensualBrutoCents).toBe(19_900);
      expect(dupHallazgo?.ahorroMensualNetoCents).toBe(0);
      expect(dupHallazgo?.solapadoConHallazgoId).toBe('zombi:s2');
    });

    it('proyecta ROI anual compuesto en BigInt al 10.00% anual e impacto sobre ingreso', () => {
      const roiSinRendimiento = calcularRoiAnualAhorro({
        ahorroMensualRecuperableCents: 50_000,
        ahorroAnualDirectoCents: 600_000,
        gastoMensualAuditableTotalCents: 100_000,
        tasaRendimientoAnualBps: 0,
        ingresoMensualReferenciaCents: 2_500_000,
      });

      expect(roiSinRendimiento.rendimientoAnualOportunidadCents).toBe(0);
      expect(roiSinRendimiento.valorFuturo12MesesCents).toBe(600_000);
      expect(roiSinRendimiento.porcentajeReduccionSobreAuditableBps).toBe(5_000);
      expect(roiSinRendimiento.porcentajeAhorroSobreIngresoBps).toBe(200);

      const roiConCetes = calcularRoiAnualAhorro({
        ahorroMensualRecuperableCents: 50_000,
        ahorroAnualDirectoCents: 600_000,
        gastoMensualAuditableTotalCents: 100_000,
        tasaRendimientoAnualBps: 1_000, // 10.00%
        costoCancelacionTotalCents: 10_000,
        ingresoMensualReferenciaCents: 2_500_000,
      });

      expect(roiConCetes.rendimientoAnualOportunidadCents).toBeGreaterThan(25_000);
      expect(roiConCetes.rendimientoAnualOportunidadCents).toBeLessThan(35_000);
      expect(roiConCetes.valorFuturo12MesesCents).toBe(
        600_000 + roiConCetes.rendimientoAnualOportunidadCents,
      );
      expect(roiConCetes.roiAnualNetoCents).toBe(
        roiConCetes.valorFuturo12MesesCents - 10_000,
      );
      expect(roiConCetes.valorFuturo36MesesCents).toBeGreaterThan(1_800_000);
    });

    it('ignora recurrentes inactivos, ingresos y valida umbrales inválidos', () => {
      const reporte = auditarSuscripcionesYFugas({
        recurrentes: [
          crearRecurrente({
            id: 'inc',
            tipo: 'ingreso',
            nombre: 'Sueldo',
            amountCents: 2_000_000,
          }),
          crearRecurrente({
            id: 'off',
            nombre: 'Gym Pausado',
            amountCents: 60_000,
            activo: false,
          }),
          crearRecurrente({
            id: 'del',
            nombre: 'Revista',
            amountCents: 10_000,
            deletedAt: '2026-11-01T10:00:00-07:00',
          }),
        ],
      });

      expect(reporte.totalSuscripcionesActivasEvaluadas).toBe(0);
      expect(reporte.gastoMensualAuditableTotalCents).toBe(0);
      expect(reporte.roiAnual.ahorroAnualDirectoCents).toBe(0);

      const roiCero = calcularRoiAnualAhorro({
        ahorroMensualRecuperableCents: 0,
        ahorroAnualDirectoCents: 0,
        gastoMensualAuditableTotalCents: 0,
        tasaRendimientoAnualBps: 1_000,
      });
      expect(roiCero.valorFuturo12MesesCents).toBe(0);
      expect(roiCero.porcentajeReduccionSobreAuditableBps).toBe(0);
      expect(roiCero.porcentajeAhorroSobreIngresoBps).toBeNull();

      expect(() =>
        auditarSuscripcionesYFugas({
          umbrales: { umbralDiasInactividadZombi: 0 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          umbrales: { umbralMinimoOcurrenciasMicroFuga: 1 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          umbrales: { maxSuscripcionesPorFamilia: 0 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          mesesVentanaMicroFugas: 0,
        }),
      ).toThrow(MoneyError);

      expect(() =>
        detectarMicroFugas([], new Set(), 0),
      ).toThrow(MoneyError);

      expect(() =>
        auditarSuscripcionesYFugas({
          umbrales: { factorReduccionMicroFugasBps: 15_000 },
        }),
      ).toThrow(MoneyError);

      expect(() =>
        detectarSuscripcionesDuplicadas([], [], 0),
      ).toThrow(MoneyError);
    });
  });
});
