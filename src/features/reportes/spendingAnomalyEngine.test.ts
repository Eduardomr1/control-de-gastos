import { DateError } from '@/shared/lib/date';
import { MoneyError } from '@/shared/lib/money';
import {
  SpendingAnomalyEngine,
  SpendingAnomalyError,
  calcularDesviacionBps,
  calcularEstadisticaRobusta,
  calcularPuntajeZModificado,
  construirVentanaBase,
  desplazarMes,
  detectarAnomaliasGasto,
  dividirRedondeoSimetrico,
  medianaCents,
  type GastoAnomaliaInput,
} from './spendingAnomalyEngine';

const VENTANA_2026 = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];

let secuencia = 0;
function gasto(
  categoryId: string,
  mes: string,
  amountCents: number,
  dia = '15',
  extra: Partial<GastoAnomaliaInput> = {},
): GastoAnomaliaInput {
  secuencia += 1;
  return {
    id: `g-${secuencia}`,
    categoryId,
    amountCents,
    occurredAt: `${mes}-${dia}T12:00:00-07:00`,
    ...extra,
  };
}

function serie(categoryId: string, montos: readonly number[]): GastoAnomaliaInput[] {
  return montos.map((m, i) => gasto(categoryId, VENTANA_2026[i] as string, m));
}

const BASE_ESTABLE = [50_000, 52_000, 48_000, 51_000, 49_000, 50_000];

function escenarioCompleto(): GastoAnomaliaInput[] {
  return [
    ...serie('comida', [100_000, 105_000, 98_000, 102_000, 99_000, 101_000]),
    gasto('comida', '2026-07', 180_000),
    gasto('comida', '2026-07', 999_999, '20', {
      deletedAt: '2026-07-21T10:00:00-07:00',
    }),
    gasto('comida', '2025-12', 5_000_000),
    ...serie('transporte', BASE_ESTABLE),
    gasto('transporte', '2026-07', 51_500),
    ...serie('ocio', BASE_ESTABLE),
    gasto('ocio', '2026-07', 54_000),
    gasto('viajes', '2026-07', 300_000),
    ...serie('gimnasio', [60_000, 60_000, 60_000, 60_000, 60_000, 60_000]),
    gasto('mascotas', '2026-05', 20_000),
    gasto('mascotas', '2026-06', 20_000),
    gasto('mascotas', '2026-07', 25_000),
  ];
}

describe('spendingAnomalyEngine · aritmética entera', () => {
  it('redondea half-up de forma simétrica y rechaza división entre cero', () => {
    expect(dividirRedondeoSimetrico(5n, 2n)).toBe(3n);
    expect(dividirRedondeoSimetrico(-5n, 2n)).toBe(-3n);
    expect(dividirRedondeoSimetrico(5n, -2n)).toBe(-3n);
    expect(dividirRedondeoSimetrico(4n, 3n)).toBe(1n);
    expect(dividirRedondeoSimetrico(0n, 7n)).toBe(0n);
    expect(() => dividirRedondeoSimetrico(1n, 0n)).toThrow(SpendingAnomalyError);
  });

  it('calcula la mediana sin mutar la entrada y promedia half-up en listas pares', () => {
    const entrada = [3, 1, 2];
    expect(medianaCents(entrada)).toBe(2);
    expect(entrada).toEqual([3, 1, 2]);
    expect(medianaCents([1, 2, 3, 4])).toBe(3);
    expect(medianaCents([10, 20])).toBe(15);
    expect(() => medianaCents([])).toThrow(SpendingAnomalyError);
  });

  it('obtiene mediana, MAD y desviación absoluta media', () => {
    expect(calcularEstadisticaRobusta([100, 200, 300, 400, 1_000])).toEqual({
      medianaCents: 300,
      madCents: 100,
      desviacionMediaCents: 220,
      muestras: 5,
    });
  });

  it('rechaza montos no enteros en la estadística', () => {
    expect(() => calcularEstadisticaRobusta([100, 10.5])).toThrow(MoneyError);
  });

  it('calcula el puntaje z modificado con MAD en milésimas', () => {
    const est = calcularEstadisticaRobusta([100, 200, 300, 400, 1_000]);
    // 0.6745 · 700 / 100 = 4.7215 → 4722 milésimas (half-up)
    expect(calcularPuntajeZModificado(1_000, est)).toBe(4_722);
    expect(calcularPuntajeZModificado(300, est)).toBe(0);
    expect(calcularPuntajeZModificado(200, est)).toBe(-675);
  });

  it('recurre a la desviación absoluta media cuando la MAD es cero', () => {
    const est = calcularEstadisticaRobusta([100, 100, 100, 400]);
    expect(est.madCents).toBe(0);
    expect(est.desviacionMediaCents).toBe(75);
    // 0.7979 · 300 / 75 = 3.1916 → 3192
    expect(calcularPuntajeZModificado(400, est)).toBe(3_192);
  });

  it('devuelve null cuando no hay ninguna dispersión', () => {
    const est = calcularEstadisticaRobusta([500, 500, 500]);
    expect(calcularPuntajeZModificado(900, est)).toBeNull();
  });

  it('expresa la desviación relativa en bps y null con base cero', () => {
    expect(calcularDesviacionBps(150, 100)).toBe(5_000);
    expect(calcularDesviacionBps(50, 100)).toBe(-5_000);
    expect(calcularDesviacionBps(100_001, 300_000)).toBe(-6_667);
    expect(calcularDesviacionBps(10, 0)).toBeNull();
  });
});

describe('spendingAnomalyEngine · calendario', () => {
  it('desplaza meses cruzando años en ambos sentidos', () => {
    expect(desplazarMes('2026-01', -1)).toBe('2025-12');
    expect(desplazarMes('2026-12', 1)).toBe('2027-01');
    expect(desplazarMes('2026-03', -14)).toBe('2025-01');
    expect(desplazarMes('2026-03', 0)).toBe('2026-03');
  });

  it('rechaza claves de mes mal formadas', () => {
    expect(() => desplazarMes('2026-13', 1)).toThrow(SpendingAnomalyError);
    expect(() => desplazarMes('2026-1', 1)).toThrow(SpendingAnomalyError);
  });

  it('construye la ventana base del más antiguo al más reciente', () => {
    expect(construirVentanaBase('2026-03', 3)).toEqual([
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    expect(construirVentanaBase('2026-07', 6)).toEqual(VENTANA_2026);
  });
});

describe('detectarAnomaliasGasto · escenario completo', () => {
  const reporte = detectarAnomaliasGasto({
    gastos: escenarioCompleto(),
    mesObjetivo: '2026-07',
    nombresCategorias: { comida: 'Comida', viajes: 'Viajes' },
  });
  const porId = new Map(reporte.categorias.map((c) => [c.categoryId, c]));

  it('expone la ventana usada', () => {
    expect(reporte.mesObjetivo).toBe('2026-07');
    expect(reporte.mesesVentana).toEqual(VENTANA_2026);
  });

  it('ordena por severidad: atípico, elevado, nuevo, caída, insuficiente, normal', () => {
    expect(reporte.categorias.map((c) => c.categoryId)).toEqual([
      'comida',
      'ocio',
      'viajes',
      'gimnasio',
      'mascotas',
      'transporte',
    ]);
  });

  it('marca como atípica la categoría que se dispara contra su mediana', () => {
    expect(porId.get('comida')).toEqual({
      categoryId: 'comida',
      nombre: 'Comida',
      clasificacion: 'atipico_alza',
      actualCents: 180_000,
      medianaBaseCents: 100_500,
      madBaseCents: 1_500,
      mesesHistorial: 6,
      puntajeZMilesimas: 35_749,
      desviacionBps: 7_910,
      excesoCents: 79_500,
      dispersionCero: false,
      serieBaseCents: [100_000, 105_000, 98_000, 102_000, 99_000, 101_000],
    });
  });

  it('ignora gastos borrados y los que caen fuera de la ventana', () => {
    const comida = porId.get('comida');
    expect(comida?.actualCents).toBe(180_000);
    expect(comida?.serieBaseCents).not.toContain(5_000_000);
  });

  it('distingue elevado de normal según el umbral', () => {
    expect(porId.get('ocio')).toMatchObject({
      clasificacion: 'elevado',
      puntajeZMilesimas: 2_698,
      excesoCents: 4_000,
      nombre: 'ocio',
    });
    expect(porId.get('transporte')).toMatchObject({
      clasificacion: 'normal',
      puntajeZMilesimas: 1_012,
      medianaBaseCents: 50_000,
      madBaseCents: 1_000,
    });
  });

  it('marca como nueva una categoría sin historial', () => {
    expect(porId.get('viajes')).toMatchObject({
      clasificacion: 'nuevo',
      nombre: 'Viajes',
      mesesHistorial: 0,
      medianaBaseCents: 0,
      puntajeZMilesimas: null,
      desviacionBps: null,
      excesoCents: 300_000,
      serieBaseCents: [0, 0, 0, 0, 0, 0],
    });
  });

  it('reporta como caída una categoría fija que desaparece este mes', () => {
    expect(porId.get('gimnasio')).toMatchObject({
      clasificacion: 'caida',
      actualCents: 0,
      dispersionCero: true,
      desviacionBps: -10_000,
      excesoCents: 0,
    });
  });

  it('no emite veredicto con historial insuficiente', () => {
    expect(porId.get('mascotas')).toMatchObject({
      clasificacion: 'historial_insuficiente',
      mesesHistorial: 2,
      medianaBaseCents: 20_000,
      puntajeZMilesimas: null,
      excesoCents: 5_000,
    });
  });

  it('agrega totales, exceso alertado, conteos y nivel crítico', () => {
    expect(reporte.totalActualCents).toBe(610_500);
    expect(reporte.totalBaseCents).toBe(280_500);
    expect(reporte.excesoAlertadoCents).toBe(383_500);
    expect(reporte.nivelAlerta).toBe('critica');
    expect(reporte.conteoPorClasificacion).toEqual({
      atipico_alza: 1,
      elevado: 1,
      nuevo: 1,
      normal: 1,
      caida: 1,
      historial_insuficiente: 1,
    });
  });

  it('detecta la transacción individual atípica', () => {
    expect(reporte.transaccionesAtipicas).toHaveLength(1);
    expect(reporte.transaccionesAtipicas[0]).toMatchObject({
      categoryId: 'comida',
      amountCents: 180_000,
      medianaTransaccionCents: 100_500,
      puntajeZMilesimas: 35_749,
      multiploMedianaBps: 17_910,
    });
  });
});

describe('detectarAnomaliasGasto · reglas de calendario y ceros', () => {
  it('asigna el mes con la hora local del ISO, no con UTC (BUG-002)', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [
        gasto('viajes', '2026-07', 10_000, '31', {
          occurredAt: '2026-07-31T23:50:00-07:00',
        }),
      ],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]?.actualCents).toBe(10_000);
  });

  it('rellena con cero solo los meses posteriores a la primera aparición', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [
        gasto('cafe', '2026-04', 10_000),
        gasto('cafe', '2026-06', 10_000),
        gasto('cafe', '2026-07', 10_000),
      ],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]).toMatchObject({
      serieBaseCents: [0, 0, 0, 10_000, 0, 10_000],
      mesesHistorial: 3,
      medianaBaseCents: 10_000,
      clasificacion: 'normal',
    });
  });

  it('suma varias transacciones del mismo mes en la serie', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [
        gasto('super', '2026-06', 1_000, '01'),
        gasto('super', '2026-06', 2_500, '20'),
      ],
      mesObjetivo: '2026-07',
      mesesBase: 2,
      minimoMesesHistorial: 1,
    });
    expect(reporte.categorias[0]?.serieBaseCents).toEqual([0, 3_500]);
  });

  it('trata montos en cero como ausencia de historial', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [gasto('regalos', '2026-05', 0), gasto('regalos', '2026-07', 8_000)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]).toMatchObject({
      clasificacion: 'nuevo',
      mesesHistorial: 0,
    });
  });

  it('una categoría nueva sin gasto real queda como normal', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [gasto('regalos', '2026-07', 0)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('normal');
    expect(reporte.nivelAlerta).toBe('sin_alertas');
  });

  it('devuelve un reporte vacío sin gastos', () => {
    const reporte = detectarAnomaliasGasto({ gastos: [], mesObjetivo: '2026-07' });
    expect(reporte.categorias).toEqual([]);
    expect(reporte.transaccionesAtipicas).toEqual([]);
    expect(reporte.totalActualCents).toBe(0);
    expect(reporte.nivelAlerta).toBe('sin_alertas');
  });
});

describe('detectarAnomaliasGasto · dispersión cero y umbrales', () => {
  const fijo = serie('renta', [60_000, 60_000, 60_000, 60_000, 60_000, 60_000]);

  it('con dispersión cero, un alza de al menos 10% es atípica', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...fijo, gasto('renta', '2026-07', 70_000)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]).toMatchObject({
      clasificacion: 'atipico_alza',
      dispersionCero: true,
      desviacionBps: 1_667,
      puntajeZMilesimas: null,
    });
  });

  it('con dispersión cero, un alza menor al 10% es normal', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...fijo, gasto('renta', '2026-07', 63_000)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('normal');
  });

  it('con dispersión cero respeta el monto mínimo de alerta', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...fijo, gasto('renta', '2026-07', 70_000)],
      mesObjetivo: '2026-07',
      montoMinimoAlertaCents: 20_000,
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('normal');
  });

  it('el monto mínimo silencia alzas estadísticamente atípicas pero pequeñas', () => {
    const gastos = [
      ...serie('cafe', [400, 420, 380, 410, 390, 400]),
      gasto('cafe', '2026-07', 900),
    ];
    const sinMinimo = detectarAnomaliasGasto({ gastos, mesObjetivo: '2026-07' });
    expect(sinMinimo.categorias[0]).toMatchObject({
      clasificacion: 'atipico_alza',
      puntajeZMilesimas: 33_725,
    });
    const conMinimo = detectarAnomaliasGasto({
      gastos,
      mesObjetivo: '2026-07',
      montoMinimoAlertaCents: 5_000,
    });
    expect(conMinimo.categorias[0]?.clasificacion).toBe('normal');
    expect(conMinimo.transaccionesAtipicas).toEqual([]);
    expect(conMinimo.nivelAlerta).toBe('sin_alertas');
  });

  it('umbrales personalizados reclasifican la misma serie', () => {
    const gastos = [
      ...serie('transporte', BASE_ESTABLE),
      gasto('transporte', '2026-07', 51_500),
    ];
    const reporte = detectarAnomaliasGasto({
      gastos,
      mesObjetivo: '2026-07',
      umbralElevadoMilesimas: 1_000,
      umbralAtipicoMilesimas: 5_000,
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('elevado');
    expect(reporte.nivelAlerta).toBe('vigilancia');
  });

  it('una caída estadística fuerte se reporta como caída', () => {
    const gastos = [...serie('ocio', BASE_ESTABLE), gasto('ocio', '2026-07', 40_000)];
    const reporte = detectarAnomaliasGasto({ gastos, mesObjetivo: '2026-07' });
    expect(reporte.categorias[0]).toMatchObject({
      clasificacion: 'caida',
      puntajeZMilesimas: -6_745,
      excesoCents: 0,
    });
    expect(reporte.nivelAlerta).toBe('sin_alertas');
  });
});

describe('detectarAnomaliasGasto · transacciones atípicas', () => {
  function tresPorMes(): GastoAnomaliaInput[] {
    return VENTANA_2026.flatMap((mes) => [
      gasto('super', mes, 10_000, '05'),
      gasto('super', mes, 10_000, '12'),
      gasto('super', mes, 10_000, '25'),
    ]);
  }

  it('detecta un ticket atípico aunque el total mensual sea normal', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...tresPorMes(), gasto('super', '2026-07', 30_000, '10')],
      mesObjetivo: '2026-07',
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('normal');
    expect(reporte.transaccionesAtipicas).toEqual([
      expect.objectContaining({
        categoryId: 'super',
        amountCents: 30_000,
        medianaTransaccionCents: 10_000,
        puntajeZMilesimas: null,
        multiploMedianaBps: 30_000,
      }),
    ]);
    expect(reporte.nivelAlerta).toBe('vigilancia');
  });

  it('sin dispersión, un ticket por debajo de 1.1× la mediana no es atípico', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...tresPorMes(), gasto('super', '2026-07', 10_500)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.transaccionesAtipicas).toEqual([]);
  });

  it('con mediana histórica cero, cualquier ticket positivo es atípico', () => {
    const ceros = VENTANA_2026.map((mes) => gasto('propinas', mes, 0));
    const reporte = detectarAnomaliasGasto({
      gastos: [...ceros, gasto('propinas', '2026-07', 2_000)],
      mesObjetivo: '2026-07',
    });
    expect(reporte.transaccionesAtipicas[0]).toMatchObject({
      multiploMedianaBps: null,
      puntajeZMilesimas: null,
    });
  });

  it('exige un mínimo de transacciones históricas', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [...tresPorMes(), gasto('super', '2026-07', 30_000)],
      mesObjetivo: '2026-07',
      minimoTransaccionesHistorial: 50,
    });
    expect(reporte.transaccionesAtipicas).toEqual([]);
  });

  it('ordena por exceso descendente y luego por categoría y fecha', () => {
    const gastos = [
      ...tresPorMes(),
      ...VENTANA_2026.flatMap((mes) => [
        gasto('farmacia', mes, 10_000, '03'),
        gasto('farmacia', mes, 10_000, '09'),
      ]),
      gasto('super', '2026-07', 50_000, '02'),
      gasto('farmacia', '2026-07', 50_000, '08'),
      gasto('farmacia', '2026-07', 50_000, '01'),
      gasto('super', '2026-07', 90_000, '15'),
    ];
    const reporte = detectarAnomaliasGasto({ gastos, mesObjetivo: '2026-07' });
    expect(
      reporte.transaccionesAtipicas.map((t) => [
        t.categoryId,
        t.amountCents,
        t.occurredAt.slice(8, 10),
      ]),
    ).toEqual([
      ['super', 90_000, '15'],
      ['farmacia', 50_000, '01'],
      ['farmacia', 50_000, '08'],
      ['super', 50_000, '02'],
    ]);
  });
});

describe('detectarAnomaliasGasto · validación', () => {
  const base = { gastos: [] as GastoAnomaliaInput[], mesObjetivo: '2026-07' };

  it.each([
    [{ ...base, mesObjetivo: '2026-13' }, /mesObjetivo/],
    [{ ...base, mesObjetivo: '26-07' }, /mesObjetivo/],
    [{ ...base, mesesBase: 1 }, /mesesBase/],
    [{ ...base, mesesBase: 25 }, /mesesBase/],
    [{ ...base, mesesBase: 3.5 }, /mesesBase/],
    [{ ...base, umbralElevadoMilesimas: 0 }, /umbralElevadoMilesimas/],
    [
      { ...base, umbralElevadoMilesimas: 4_000, umbralAtipicoMilesimas: 3_000 },
      /no puede ser menor/,
    ],
    [{ ...base, mesesBase: 3, minimoMesesHistorial: 4 }, /minimoMesesHistorial/],
    [{ ...base, minimoTransaccionesHistorial: 1 }, /minimoTransaccionesHistorial/],
    [{ ...base, montoMinimoAlertaCents: -1 }, /negativo/],
  ])('rechaza parámetros inválidos (%#)', (parametros, mensaje) => {
    expect(() => detectarAnomaliasGasto(parametros)).toThrow(SpendingAnomalyError);
    expect(() => detectarAnomaliasGasto(parametros)).toThrow(mensaje);
  });

  it('rechaza montos de alerta no enteros', () => {
    expect(() =>
      detectarAnomaliasGasto({ ...base, montoMinimoAlertaCents: 1.5 }),
    ).toThrow(MoneyError);
  });

  it('ajusta el mínimo de historial por defecto a ventanas cortas', () => {
    const reporte = detectarAnomaliasGasto({
      gastos: [
        gasto('x', '2026-05', 100),
        gasto('x', '2026-06', 100),
        gasto('x', '2026-07', 100),
      ],
      mesObjetivo: '2026-07',
      mesesBase: 2,
    });
    expect(reporte.categorias[0]?.clasificacion).toBe('normal');
  });

  it('rechaza gastos negativos, sin categoría, no enteros o con fecha sin offset', () => {
    expect(() =>
      detectarAnomaliasGasto({ ...base, gastos: [gasto('a', '2026-07', -100)] }),
    ).toThrow(/negativo/);
    expect(() =>
      detectarAnomaliasGasto({
        ...base,
        gastos: [
          { amountCents: -1, categoryId: 'a', occurredAt: '2026-07-01T00:00:00Z' },
        ],
      }),
    ).toThrow(/sin id/);
    expect(() =>
      detectarAnomaliasGasto({ ...base, gastos: [gasto('', '2026-07', 100)] }),
    ).toThrow(/categoryId/);
    expect(() =>
      detectarAnomaliasGasto({
        ...base,
        gastos: [
          { amountCents: 1, categoryId: '', occurredAt: '2026-07-01T00:00:00Z' },
        ],
      }),
    ).toThrow(/sin id/);
    expect(() =>
      detectarAnomaliasGasto({ ...base, gastos: [gasto('a', '2026-07', 1.25)] }),
    ).toThrow(MoneyError);
    expect(() =>
      detectarAnomaliasGasto({
        ...base,
        gastos: [
          { amountCents: 100, categoryId: 'a', occurredAt: '2026-07-01T12:00:00' },
        ],
      }),
    ).toThrow(DateError);
  });
});

describe('SpendingAnomalyEngine', () => {
  it('valida la configuración al construirse', () => {
    expect(() => new SpendingAnomalyEngine({ mesesBase: 0 })).toThrow(
      SpendingAnomalyError,
    );
    expect(() => new SpendingAnomalyEngine()).not.toThrow();
  });

  it('produce el mismo reporte que la función pura', () => {
    const motor = new SpendingAnomalyEngine({
      nombresCategorias: { comida: 'Comida' },
    });
    const gastos = escenarioCompleto();
    expect(motor.detectar(gastos, '2026-07')).toEqual(
      detectarAnomaliasGasto({
        gastos,
        mesObjetivo: '2026-07',
        nombresCategorias: { comida: 'Comida' },
      }),
    );
  });

  it('filtra solo las categorías que requieren atención', () => {
    const motor = new SpendingAnomalyEngine();
    expect(
      motor.alertas(escenarioCompleto(), '2026-07').map((c) => c.categoryId),
    ).toEqual(['comida', 'ocio', 'viajes']);
  });

  it('es determinista ante el orden de los gastos', () => {
    const motor = new SpendingAnomalyEngine();
    const gastos = escenarioCompleto();
    expect(motor.detectar([...gastos].reverse(), '2026-07')).toEqual(
      motor.detectar(gastos, '2026-07'),
    );
  });
});
