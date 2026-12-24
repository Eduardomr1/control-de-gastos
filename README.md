# Gastos

App de control de gastos personales para iOS y Android, construida como caso de
estudio de **desarrollo móvil y aseguramiento de calidad**.

[![CI](https://github.com/Eduardomr1/control-de-gastos/actions/workflows/ci.yml/badge.svg)](https://github.com/Eduardomr1/control-de-gastos/actions/workflows/ci.yml)
[![Cobertura](https://img.shields.io/badge/cobertura-98%25-brightgreen)](./coverage)
[![Tests](https://img.shields.io/badge/tests-186%20passing-brightgreen)](./src)
[![Expo](https://img.shields.io/badge/Expo-SDK%2057-000020)](https://expo.dev)

> **El repositorio es el producto.** La app es pequeña a propósito; lo que se
> demuestra aquí es cómo se decide, se prueba y se documenta un producto móvil.

---

## Demo

<!-- Reemplazar por el GIF real: 10 segundos, registro de un gasto y resumen -->
`assets/demo.gif`

| iOS | Android | Fuente al 310% |
|---|---|---|
| `assets/ios.png` | `assets/android.png` | `assets/a11y/lista-310.png` |

---

## Qué hace

Registrar gastos, clasificarlos, borrarlos, verlos agrupados por mes y sumar el
total del periodo. Funciona sin conexión y sincroniza al recuperar red.

**Deliberadamente fuera de alcance:** edición de gastos —se registra de nuevo y
se borra el anterior—, presupuestos, gastos recurrentes, multi-usuario,
integración bancaria, escaneo de tickets. El alcance cerrado es una decisión de
producto, no una limitación.

---

## Stack

| Capa | Elección | Motivo |
|---|---|---|
| Framework | Expo SDK 57 + React Native 0.81 | Un solo código para iOS y Android; EAS compila iOS sin necesidad de una Mac |
| Lenguaje | TypeScript en modo `strict` | Con `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes` |
| Navegación | Expo Router | Rutas por archivos, tipadas |
| Datos | TanStack Query | Cache, reintentos con backoff y estados de carga agregados |
| Estilos | StyleSheet de React Native | Cinco pantallas no justifican una capa de utilidades encima |
| Persistencia | MMKV | Escritura síncrona: la cola de sync sobrevive a un cierre forzado |
| Sincronización | RPC idempotente + cola local | Convergencia entre dispositivos con la misma lógica en cliente y servidor |
| Backend | Supabase | Auth y Postgres gestionados; el foco del proyecto es el cliente |
| E2E | Maestro | Flujos en YAML que corren en CI sin configuración frágil |

### Por qué Maestro y no Detox

Detox exige configuración nativa por plataforma y se rompe en cada actualización
de RN. Maestro describe cada flujo en unas líneas de YAML, corre contra el
binario ya compilado y graba video de la ejecución. Para un proyecto de este
tamaño, el costo de mantenimiento de Detox no se justifica.

---

## Las tres decisiones que sostienen el proyecto

### 1. El dinero se guarda en centavos enteros

`0.1 + 0.2 !== 0.3` en IEEE-754. Cualquier app de dinero que use `float` en su
dominio tiene totales incorrectos esperando a manifestarse.

Todo monto vive como entero de centavos y la conversión a texto ocurre solo en
los bordes (`parseAmount` / `formatMoney`). `assertCents` rechaza cualquier valor
no entero que intente entrar al dominio.

→ [`src/shared/lib/money.ts`](./src/shared/lib/money.ts) · [BUG-001](./docs/bug-log.md)

### 2. El periodo se calcula en hora local, no en UTC

Un gasto de las 23:50 del 31 de enero en Culiacán (UTC-7) es, en UTC, el 1 de
febrero. Agrupar por UTC lo saca del corte de enero.

`monthKeyOf` extrae año y mes de los componentes literales del ISO string sin
construir un `Date`. El offset explícito en `occurredAt` es obligatorio: una
fecha sin zona lanza error en vez de adivinar.

→ [`src/shared/lib/date.ts`](./src/shared/lib/date.ts) · [BUG-002](./docs/bug-log.md)

### 3. El id se genera en el cliente

Permite crear gastos sin conexión y hace idempotente cualquier reenvío. El doble
tap en "Guardar", el reintento tras un fallo de red y la reanudación de la cola
producen todos el mismo id, así que colapsan en un solo registro.

Deshabilitar el botón durante el envío atacaba el síntoma; el id de cliente
ataca la causa.

→ [`src/shared/lib/sync-engine.ts`](./src/shared/lib/sync-engine.ts) · [BUG-003](./docs/bug-log.md)

### 4. Sobres de Presupuesto, Detección de Duplicados y Exportador CSV Seguro

- **Sobres y Reparto Exacto (`allocateCents`):** Aritmética de centavos mediante el método de mayor resto (Hamilton-Hare), garantizando que ningún centavo se pierda ni se cree al repartir presupuestos o dividir gastos.
- **Proyección de Ritmo y Detección de Recurrentes:** Identificación automática de cadencias semanales y mensuales en gastos fijos y alertas tempranas de sobregiro proyectado a fin de mes.
- **Detección Heurística de Duplicados:** Protección contra doble-tap accidental o reintentos de red comparando montos en centavos y proximidad temporal.
- **Exportación CSV Sanitizada (RFC 4180):** Neutralización de inyección de fórmulas de hoja de cálculo (`=`, `+`, `@`, `-`) y preservación de codificación UTF-8 con BOM.

### 5. Simulador Estocástico Monte Carlo de Flujo de Caja y Fondo de Emergencia

Modelado probabilístico para proyectar la solvencia y resiliencia financiera ante choques inesperados:

- **Simulación Monte Carlo de Runway (`simularRunwayMonteCarlo`):**
  - Proyección estocástica de $N$ escenarios (1,000 iteraciones) sobre un horizonte de meses ($1 \dots 120$).
  - Choques gaussianos (Box-Muller) con generador pseudoaleatorio determinista `Mulberry32`, permitiendo reproducibilidad exacta de pruebas.
  - Métricas percentiles de solvencia: P10 (peor caso 10%), P50 (mediana) y P90 (escenario optimista) tanto para runway restante como para saldo acumulado final.
  - Detección precisa de la probabilidad porcentual de insolvencia y mes promedio de quiebre.
- **Reserva Recomendada para Fondo de Contingencia (`calcularFondoEmergenciaRecomendado`):**
  - Ponderación de gastos esenciales (fijos + variables críticos en centavos enteros).
  - Factores multiplicadores según perfil de ingresos (asalariado fijo +0 meses, comisiones +2 meses, freelance independiente +3 meses) y dependientes económicos directos (+2 meses).
  - Cálculo de brecha financiera en centavos y porcentaje de cobertura actual.

→ [`src/features/presupuestos/cashflowSimulator.ts`](./src/features/presupuestos/cashflowSimulator.ts) · [`src/features/presupuestos/cashflowSimulator.test.ts`](./src/features/presupuestos/cashflowSimulator.test.ts)

### 6. Motor de Planificación de Metas de Ahorro y Optimización de Excedentes

Motor de matemática financiera para proyectar y acelerar el cumplimiento de metas patrimoniales:

- **Cuota Mensual Requerida con Interés Compuesto e Inflación (`calcularAporteMensualRequerido`):**
  - Proyección del valor futuro con ajuste de pérdida de poder adquisitivo por inflación acumulada: $FV = PV \cdot (1 + r_{inf})^{n/12}$.
  - Cálculo de anualidad ordinaria con capitalización mensual para deducir intereses ganados y reducir la carga mensual del ahorrador:
    $$PMT = \frac{FV_{faltante} \cdot i}{(1 + i)^n - 1}$$
  - Aritmética estricta en centavos enteros y redondeo hacia arriba ante fracciones indivisibles.
- **Cronograma de Hitos Clave (`calcularHitosAhorro`):**
  - Desglose de metas intermedias (25%, 50%, 75% y 100%) con simulación mensual para predecir el mes exacto de llegada.
- **Análisis de Velocidad de Recuperación (`calcularVelocidadRecuperacion`):**
  - Detección de desviaciones contra la trayectoria programada y propuesta dual: recálculo del aporte mensual acelerado o prórroga de meses requeridos manteniendo el aporte histórico.
- **Optimizador Multivariable de Excedentes (`optimizarDistribucionExcedente`):**
  - Distribución inteligente de superávit mensual entre múltiples metas concurrentes (`alta`, `media`, `baja`).
  - Prioriza la cobertura de cuotas mínimas sugeridas en metas críticas.
  - Asigna remanentes mediante el método de mayor resto (Hamilton) vía `allocateCents`, con topes de satisfacción que evitan sobre-financiamiento y preservan el saldo no asignado con exactitud absoluta al centavo.

→ [`src/features/metas/savingsGoalEngine.ts`](./src/features/metas/savingsGoalEngine.ts) · [`src/features/metas/savingsGoalEngine.test.ts`](./src/features/metas/savingsGoalEngine.test.ts)

### 7. Motor de Amortización y Optimización de Liquidación de Deudas

Motor determinista de matemática crediticia para cuentas de crédito y préstamos, implementado al 100% con aritmética entera en centavos y puntos básicos (`bps`, `10_000 bps = 100.00%`) mediante `BigInt`, sin punto flotante ni `Math.round`:

- **Cálculo de Cuota Fija Óptima y Tabla de Amortización (`calcularPagoMensualFijo`, `generarTablaAmortizacion`):**
  - Interés mensual exacto con redondeo *half-up* sobre `BigInt`: $\text{interés} = \text{halfUp}\left(\frac{\text{saldo} \cdot \text{APR}_{\text{bps}}}{120{,}000}\right)$.
  - Búsqueda binaria entera sobre el simulador de centavos para determinar la cuota mínima exacta que liquida un crédito dentro del plazo sin sobrepagos ni residuos de punto flotante.
  - Detección temprana de amortización negativa o estancada (`pago_insuficiente_para_intereses`) y control de horizonte máximo (`excede_horizonte_maximo`).
- **Simulación Multi-Deuda con Efecto Cascada (`simularPlanLiquidacion`, `compararEstrategiasLiquidacion`):**
  - Modelado de estrategias **Avalancha** (mayor tasa primero, menor costo financiero) y **Bola de Nieve** (menor saldo primero, victorias tempranas) con *rollover* automático de los pagos mínimos liberados conforme se salda cada cuenta.
  - Comparación cuantitativa lado a lado: ahorro exacto en intereses, diferencia de meses hasta libertad financiera y mes de cierre de la primera deuda bajo cada estrategia.
- **Diagnóstico de Salud Crediticia (`analizarSaludCrediticia`):**
  - Utilización individual y global en `bps` con niveles (`saludable`, `moderado`, `alto`, `critico`), monto exacto de abono requerido para regresar al umbral saludable ($\le 30\%$), tasa anual ponderada por saldo y relación servicio de deuda / ingreso (DTI).

→ [`src/features/cuentas/debtPayoffEngine.ts`](./src/features/cuentas/debtPayoffEngine.ts) · [`src/features/cuentas/debtPayoffEngine.test.ts`](./src/features/cuentas/debtPayoffEngine.test.ts)

### 8. Motor de Resumen Fiscal, Desglose de IVA y Topes de Deducibilidad

Motor determinista para evaluación fiscal mensual e impacto neto después de impuestos, implementado al 100% con aritmética entera en centavos y puntos básicos (`bps`, `10_000 bps = 100.00%`) mediante `BigInt`, sin punto flotante ni `Math.round`:

- **Desglose Exacto de IVA en Centavos (`desglosarImpuestosEnCentavos`):**
  - Extracción de base gravable (`subtotalCents`) e impuesto (`ivaCents`) a partir del total bruto usando `bps` (`TASA_IVA_GENERAL_BPS = 1_600`, `TASA_IVA_FRONTERA_BPS = 800`, `TASA_IVA_EXENTO_BPS = 0`).
  - Redondeo *half-up* sobre `BigInt`: $\text{subtotal} = \text{halfUp}\left(\frac{\text{bruto} \cdot 10{,}000}{10{,}000 + \text{tasa}_{\text{bps}}}\right)$ e $\text{iva} = \text{bruto} - \text{subtotal}$, garantizando la conservación exacta `subtotalCents + ivaCents === totalBrutoCents`.
- **Evaluación Fiscal del Periodo y Topes de Deducibilidad (`evaluarResumenFiscalPeriodo`):**
  - Agregación por categoría con filtrado opcional por mes local (`monthKeyOf`, BUG-002) y descarte de borrados lógicos (`deletedAt`).
  - Reglas configurables por categoría: deducibilidad booleana (`deducible`), porcentajes parciales (`porcentajeDeducible`), topes mensuales en centavos (`topeMensualDeducibleCents`) y tasas de IVA por categoría o gasto individual.
  - Cálculo de `totalDeducibleCents`, `totalNoDeducibleCents`, excedentes/remanentes de topes, `ivaAcreditableCents` proporcional a la fracción efectivamente deducible, escudo fiscal estimado de ISR (`tasaIsrBps`), beneficio fiscal total y costo neto post-fiscal.

→ [`src/features/reportes/fiscalSummaryEngine.ts`](./src/features/reportes/fiscalSummaryEngine.ts) · [`src/features/reportes/fiscalSummaryEngine.test.ts`](./src/features/reportes/fiscalSummaryEngine.test.ts)

### 9. Motor de Volatilidad de Ingresos, Media Móvil Ponderada y Colchón Freelance

Motor determinista de analítica de ingresos personales para distinguir estabilidad salarial frente a flujos irregulares o freelance, operando al 100% en centavos enteros (`assertCents`, `MoneyError`), puntos básicos (`bps`, `10_000 bps = 100.00%`) y aritmética entera `BigInt` — incluyendo raíz cuadrada entera exacta por método de Newton sin punto flotante ni `Math.round` (BUG-001) — con agrupación estricta por mes local (`monthKeyOf`, BUG-002):

- **Media Móvil Ponderada (`calcularMediaMovilPonderadaCents`):**
  - Serie cronológica contigua (rellenando meses intermedios sin movimiento en `$0` para no ocultar baches de flujo) con esquemas de ponderación `lineal`, `exponencial` y `uniforme`.
- **Coeficiente de Variación y Estabilidad (`calcularCoeficienteVariacionBps`):**
  - Cálculo exacto en `BigInt` de desviación estándar poblacional, coeficiente de variación (`cvBps`) e índice de estabilidad (`coeficienteEstabilidadBps` en `0..10_000 bps`), clasificando el perfil en `estable`, `moderado`, `volatil` o `muy_volatil`.
- **Desglose Recurrente vs Variable y Colchón Recomendado (`analizarVolatilidadIngresos`):**
  - Separación configurable de fuentes fijas (`Sueldo`, `Nómina`, etc.) frente a variables (`Freelance`, `Venta`, overrides puntuales), tendencia interperiodo y participación por fuente en `bps`.
  - Dimensionamiento de reserva de seguridad en meses y centavos según volatilidad, proporción variable y dependientes económicos, junto con presupuesto mensual conservador (`baseline - 1σ`) y aporte suavizador sugerido.

→ [`src/features/ingresos/incomeVolatilityEngine.ts`](./src/features/ingresos/incomeVolatilityEngine.ts) · [`src/features/ingresos/incomeVolatilityEngine.test.ts`](./src/features/ingresos/incomeVolatilityEngine.test.ts)

### 10. Motor de Proyección Patrimonial Anual, Poder Adquisitivo Real y DTI

Motor determinista de planeación patrimonial a 12 meses (configurable hasta 60 meses) y deflación inflacionaria, implementado al 100% con aritmética entera en centavos y puntos básicos (`bps`, `10_000 bps = 100.00%`) mediante `BigInt`, sin punto flotante, `Math.pow` ni `Math.round` (BUG-001):

- **Curva de Poder Adquisitivo Real (`construirCurvaPoderAdquisitivo`, `calcularFactorMensualDesdeAnualEscala`):**
  - Búsqueda binaria entera sobre `BigInt` escalado a $10^{12}$ para obtener la raíz 12-ésima exacta equivalente a tasas anuales de inflación o rendimiento.
  - Deflación mes a mes a pesos constantes del periodo base, cálculo de erosión inflacionaria (`nominalCents - realCents`), razón servicio de deuda / ingreso (`calcularRatioDtiBps`, `clasificarSaludDti`) y velocidad de ahorro (`calcularVelocidadAhorro`).
- **Proyección Patrimonial Multi-Deuda y Conservación Contable (`proyectarPatrimonioAnual`):**
  - Simulación conjunta de activos líquidos, inversiones con rendimiento compuesto mensual y amortización de pasivos con *rollover* automático bajo estrategias **Avalancha** y **Bola de Nieve**.
  - Conservación exacta de la identidad contable mes a mes ($\Delta\text{Patrimonio} = \text{Ingresos} - \text{Gastos} + \text{Rendimientos} - \text{Intereses}$), detección de mes de libertad financiera y cruce a patrimonio positivo, e integración con el beneficio fiscal de `fiscalSummaryEngine` y el ingreso conservador de `incomeVolatilityEngine`.

→ [`src/features/reportes/annualProjectionEngine.ts`](./src/features/reportes/annualProjectionEngine.ts) · [`src/features/reportes/purchasingPowerCurve.ts`](./src/features/reportes/purchasingPowerCurve.ts) · [`src/features/reportes/annualProjectionEngine.test.ts`](./src/features/reportes/annualProjectionEngine.test.ts)

### 11. Motor de Auditoría de Suscripciones, Price Creep y Micro-Fugas (`SubscriptionAuditEngine`)

Motor determinista para identificar fugas recurrentes y calcular su ROI anual en centavos enteros y puntos básicos (`bps`) mediante aritmética `BigInt`, sin punto flotante ni `Math.round` (BUG-001) y con agrupamiento por hora local (BUG-002):

- **Detección de Suscripciones Zombis y Duplicadas (`detectarSuscripcionesZombi`, `detectarSuscripcionesDuplicadas`):**
  - Identifica servicios sin uso reciente (`>= 45 días`), cero usos en los últimos 30 días, pruebas gratuitas convertidas o bajas pendientes, calculando el costo por uso en centavos.
  - Normaliza comercios (`normalizarNombreComercio`) para detectar cobros paralelos de la misma marca (`mismo_servicio`) o solapamiento dentro de familias funcionales (`streaming_video`, `streaming_musica`, `almacenamiento_nube`, `ia_productividad`, `fitness_gimnasio`, `membresia_entregas` y grupos personalizados).
- **Detección de *Price Creep*, Micro-Fugas y ROI Anual (`detectarPriceCreep`, `detectarMicroFugas`, `calcularRoiAnualAhorro`, `auditarSuscripcionesYFugas`):**
  - Detecta incrementos graduales de tarifa en el historial cronológico (`comparaInstantes`) y discrepancias frente al monto declarado en `Recurrente`.
  - Agrupa gastos hormiga recurrentes por comercio y por categoría sin contaminar suscripciones formales ni borrados lógicos (`deletedAt`), y consolida hallazgos evitando doble contabilidad entre zombis, duplicados y *price creep*.
  - Proyecta el ahorro anual directo más el rendimiento compuesto de oportunidad a 12 y 36 meses mediante búsqueda binaria entera sobre `BigInt`.

→ [`src/features/recurrentes/subscriptionAuditEngine.ts`](./src/features/recurrentes/subscriptionAuditEngine.ts) · [`src/features/recurrentes/subscriptionAuditEngine.test.ts`](./src/features/recurrentes/subscriptionAuditEngine.test.ts)

### 12. Motor de Barrido Base Cero de Excedentes y Ahorro Redirigido (`SavingsSweepEngine`)

Motor determinista de asignación base cero hacia metas de ahorro activas que integra excedentes presupuestarios, micro-ahorro por redondeo y flujo recuperado de `SubscriptionAuditEngine`, manteniendo conservación exacta al centavo (`allocateCents`, `assertCents`, `BigInt`):

- **Redondeo de Gastos y Pool Base Cero (`calcularAhorroPorRedondeo`, `construirPoolBarridoCero`, `extraerAhorroRedirigidoDeAuditoria`):**
  - Calcula el cambio automático al siguiente múltiplo entero (`$10`, `$50`, `$100` MXN) con multiplicador, filtro local por `monthKeyOf` (BUG-002) y topes por transacción o periodo.
  - Extrae de forma deduplicada el ahorro mensual y anual de los hallazgos seleccionados de `SubscriptionAuditEngine` y retiene la reserva mínima de liquidez antes del barrido.
- **Estrategias de Barrido y Rollover Multi-Periodo (`ejecutarBarridoAhorro`, `simularBarridoMultiPeriodo`):**
  - Soporta asignación determinista e invariante ante permutaciones en tres modos: `cascada_urgencia` (prioridad + fecha límite + id), `proporcional_ponderado` (Hamilton vía `allocateCents` / `optimizarDistribucionExcedente`) y `porcentaje_fijo_bps` (`10_000 bps` con redistribución automática por saturación).
  - Calcula el avance en `bps`, los meses acelerados en cada meta gracias al ahorro recurrente redirigido y simula trayectorias multi-periodo (hasta 60 meses) con *rollover* automático al completarse las metas prioritarias.

→ [`src/features/metas/savingsSweepEngine.ts`](./src/features/metas/savingsSweepEngine.ts) · [`src/features/metas/savingsSweepEngine.test.ts`](./src/features/metas/savingsSweepEngine.test.ts)

### 13. Simulador de Estrés Financiero y Brecha de Fondo de Emergencia (`EmergencyStressEngine`)

Motor determinista para evaluar la resiliencia patrimonial ante choques de ingreso o liquidez, operando al 100% en centavos enteros (`assertCents`, `sumCents`) y puntos básicos (`bps`, `10_000 bps = 100.00%`) mediante aritmética entera `BigInt`, sin punto flotante ni `Math.round` (BUG-001):

- **Clasificación Esencial vs Recortable y Runway Exacto (`clasificarGastosEstres`, `calcularRunwayExacto`):**
  - Separa gastos mensuales en `esencial` (incluyendo servicio mínimo obligatorio de deudas) y `recortable` con porcentaje máximo configurable (`recorteMaxBps`), calculando el ahorro potencial en modo austeridad y ordenando los recortes prioritarios.
  - Calcula la supervivencia exacta en días (convención comercial de 30 días/mes), meses enteros y meses en `bps` mediante división entera en `BigInt`, detectando escenarios autosuficientes (`burn === 0`) y quiebras inmediatas en el día 0.
- **Simulación de Choques, Austeridad y Brecha del Fondo (`generarEscenariosEstresEstandar`, `simularEscenarioEstres`, `simularEstresFinanciero`):**
  - Evalúa la batería estándar de cuatro escenarios (`despido_total_3m`, `despido_prolongado_6m`, `caida_ingresos_40` y `choque_imprevisto_combinado`) o escenarios personalizados con choque único inicial, gasto médico/temporal adicional, liquidación inicial y seguro de desempleo temporal.
  - Compara cada trayectoria `sinAusteridad` frente a `conAusteridad` para cuantificar los días de runway ganados (`diasGanadosContinuo`, `diasGanadosSimulado`) y si el recorte evita el agotamiento.
  - Dimensiona el fondo de emergencia recomendado según perfil de estabilidad (`fijo_asalariado`, `variable_comisiones`, `freelance_independiente`) y dependientes económicos, entregando la brecha exacta al centavo (`brechaFondoEsencialCents`, `brechaFondoTotalCents`, `brechaPeorEscenarioSinAusteridadCents`), plazo de cierre e índice de resiliencia (`indiceResilienciaBps`, `nivelResiliencia`).

→ [`src/features/metas/emergencyStressEngine.ts`](./src/features/metas/emergencyStressEngine.ts) · [`src/features/metas/emergencyStressEngine.test.ts`](./src/features/metas/emergencyStressEngine.test.ts)

### 14. Sincronizador de Facturas con el Ciclo de Nómina (`PaycheckAlignerEngine`)

Motor determinista para eliminar valles negativos intra-mes causados por desfase entre fechas de vencimiento y días de cobro, construido con aritmética en centavos enteros (`assertCents`, `splitCents`, `allocateCents`, `BigInt`) y calendario local real (`diasDelMes`, BUG-002):

- **Calendario de Nómina y Libro Diario de Liquidez (`generarCalendarioPagos`, `construirLineaTiempoLiquidez`):**
  - Genera ocurrencias exactas para esquemas `semanal`, `catorcenal`, `quincenal` y `mensual` respetando los días reales de cada mes (incluyendo febrero normal y bisiesto).
  - Modela el saldo diario acreditando ingresos antes de los cargos del mismo día y cuantificando la profundidad del valle negativo (`deficitIntraMesCents`), día crítico (`diaSaldoMinimo`) y días en rojo (`diasEnNegativo`).
- **Alineación, Planificador de Parcialidades y Puntaje de Liquidez (`alinearFacturasConNomina`, `planificarParcialidades`, `calcularPuntajeLiquidez`):**
  - Reprograma facturas dentro de su ventana de flexibilidad (`diasFlexAntes`, `diasFlexDespues`) por prioridad (`critica`, `normal`, `flexible`) para eliminar o minimizar el valle negativo intra-mes y alinearlas con los días de pago.
  - Cuando mover vencimientos no basta, fracciona facturas elegibles (`maxParcialidades`) mediante reparto equitativo (`splitCents`) o ponderado por holgura de cada ventana de nómina sin perder ni inventar centavos.
  - Califica la liquidez del excedente (`puntajeBps` y nivel `critica` / `ajustada` / `estable` / `holgada`) ponderando cobertura del valle mínimo (50%), tasa de excedente (30%) y días holgados (20%), integrándose directamente con `EmergencyStressEngine` para acelerar el cierre de la brecha del fondo de emergencia.

→ [`src/features/presupuestos/paycheckAlignerEngine.ts`](./src/features/presupuestos/paycheckAlignerEngine.ts) · [`src/features/presupuestos/paycheckAlignerEngine.test.ts`](./src/features/presupuestos/paycheckAlignerEngine.test.ts)

### 15. Detector de Anomalías de Gasto con Estadística Robusta (`SpendingAnomalyEngine`)

Compara el gasto del mes contra una ventana móvil de meses previos (`mesesBase`, por defecto 6) usando **mediana y MAD** en lugar de media y desviación estándar: un solo mes extraordinario no mueve la línea base, así que no esconde la siguiente anomalía real.

- **Puntaje z modificado entero (`calcularPuntajeZModificado`):** `0.6745 · (x − mediana) / MAD` calculado en milésimas con `BigInt` y redondeo half-up simétrico; si la MAD es cero recurre a la desviación absoluta media (`0.7979`), y si tampoco hay dispersión usa una desviación relativa mínima de 10% (`DESVIACION_MINIMA_SIN_DISPERSION_BPS`).
- **Clasificación por categoría (`detectarAnomaliasGasto`):** `atipico_alza`, `elevado`, `nuevo`, `caida`, `historial_insuficiente` o `normal`, con umbrales configurables (`umbralElevadoMilesimas`, `umbralAtipicoMilesimas`) y un `montoMinimoAlertaCents` que evita alertar por alzas estadísticas pero insignificantes. Los meses sin gasto cuentan como cero solo después de la primera aparición de la categoría.
- **Tickets atípicos y nivel de alerta:** audita cada transacción del mes contra la mediana histórica de tickets de su categoría (aunque el total mensual sea normal) y resume el reporte en `sin_alertas` / `vigilancia` / `critica`, con exceso alertado en centavos exactos. El mes se deriva de la hora local del ISO (BUG-002).

→ [`src/features/reportes/spendingAnomalyEngine.ts`](./src/features/reportes/spendingAnomalyEngine.ts) · [`src/features/reportes/spendingAnomalyEngine.test.ts`](./src/features/reportes/spendingAnomalyEngine.test.ts)

### 16. Motor de Gastos Compartidos y Liquidación de Grupos (`SplitExpenseEngine`)

Motor puro para dividir cuentas grupales (viajes, renta, cenas) y minimizar transferencias de liquidación sin deriva de centavos (`assertCents`, `sumCents`, `splitCents`, `allocateCents` con método de Hamilton):

- **Cuatro modos de reparto exacto (`dividirGastoCompartido`):** `equitativo`, `porcentaje_bps` (suma estricta `10_000` bps), `pesos` y `montos_exactos`, con soporte para cuentas pagadas por múltiples pagadores simultáneamente (`pagadores`) garantizando siempre `Σ correspondeCents === montoTotalCents` y `Σ saldoNetoCents === 0`.
- **Consolidación multi-gasto y liquidaciones parciales (`calcularSaldosGrupo`):** agrega consumos, pagos y transferencias parciales ya liquidadas entre participantes sin perder ni inventar centavos.
- **Simplificación de deudas (`simplificarDeudasGrupo`, `auditarGrupoGastosCompartidos`):** cancela ciclos de deuda (`A → B → C → A` en `0` pagos) y empareja de forma determinista el mayor acreedor con el mayor deudor en a lo sumo `N − 1` transferencias exactas.

→ [`src/features/gastos/splitExpenseEngine.ts`](./src/features/gastos/splitExpenseEngine.ts) · [`src/features/gastos/splitExpenseEngine.test.ts`](./src/features/gastos/splitExpenseEngine.test.ts)

---

## Cómo funciona la sincronización

Es la parte con más superficie de error del proyecto, así que está construida
para que cada pieza sea verificable por separado.

> 📖 **Diagrama detallado de ingeniería:** Consulta [docs/arquitectura/README.md](../docs/arquitectura/README.md) y [docs/arquitectura/control-de-gastos-offline-first.md](../docs/arquitectura/control-de-gastos-offline-first.md) para el análisis exhaustivo de tolerancia a fallos.

```mermaid
flowchart TD
    subgraph UI_Layer["Capa de Presentación (React Native / Expo)"]
        User["👤 Usuario"] --> Form["Formulario de Gastos"]
        Form --> Valid["Validación de Dominio<br/>assertCents() + Generación UUID"]
        Valid --> RQ["TanStack Query<br/>(Cache en Memoria)"]
    end

    subgraph Storage_Layer["Almacenamiento Local en Dispositivo"]
        Valid -->|"Escritura Síncrona"| MMKV["Cola de Sincronización MMKV<br/>(Persistente / Sobrevive App Kill)"]
        Valid -->|"Escritura Síncrona"| SQLite["Réplica Local SQLite (gastos.db)<br/>(Consultas y Lectura Offline)"]
    end

    subgraph Engine_Layer["Motor de Sincronización (Sync Engine)"]
        NetMon{"Detector de Red<br/>(NetInfo)"}
        QueueWorker["Queue Worker<br/>(Procesamiento FIFO)"]
        ConflictResolver["Reconciliador de Conflictos<br/>resolveConflict() (Last-Write-Wins)"]
        
        MMKV -.->|"Leer pendientes"| QueueWorker
        NetMon -->|"Online"| QueueWorker
        QueueWorker --> ConflictResolver
    end

    subgraph Cloud_Layer["Nube Supabase (PostgreSQL)"]
        RPC["RPC Postgres<br/>sync_expense(UUID, ...)"]
        PullRPC["RPC Postgres<br/>pull_changes(cursor)"]
        RLS["Políticas Row Level Security (RLS)"]
        Tables[("Tabla Gastos<br/>PostgreSQL")]
        
        RPC --> RLS --> Tables
        Tables --> PullRPC
    end

    QueueWorker ==>|"HTTP POST (Idempotente)"| RPC
    PullRPC ==>|"Delta de cambios remotos"| ConflictResolver
    ConflictResolver -->|"Actualizar réplica"| SQLite
    ConflictResolver -->|"Eliminar confirmado"| MMKV
    ConflictResolver -->|"Invalidar consultas"| RQ
    RQ -->|"Reactividad UI"| Form
```

**Escribir.** Un gasto nuevo recibe su UUID en el cliente y entra a dos sitios en
disco: la **cola** en MMKV (lo que falta enviar) y la **copia local** en SQLite
(lo que se lee). La escritura es síncrona, así que ambas están en disco antes de
que la pantalla se cierre: matar la app no pierde el gasto.

Son estructuras distintas a propósito. La cola se vacía cuando el servidor
confirma; usarla como fuente de lectura deja la lista vacía justo cuando la
sincronización funciona (BUG-012).

La copia local es una tabla `gastos` con una fila por gasto, no un blob JSON:
`gastos.db` se abre con cualquier cliente SQL y se consulta como una tabla
normal. El esquema se versiona con `user_version` y las migraciones se aplican
al abrir la app, cada una con su bump de versión en la misma transacción.

**Empujar.** Cada elemento de la cola viaja por `sync_expense`, una función de
Postgres que hace upsert con last-write-wins. Reenviar el mismo id no duplica y
una versión vieja no pisa una edición nueva. Un gasto que falla no bloquea la
cola: se reporta y los demás continúan.

**Traer.** `pull_changes` devuelve solo lo modificado desde el último cursor, no
la tabla completa.

**Reconciliar.** `reconcile()` fusiona local y remoto resolviendo cada colisión
con `resolveConflict()` — la **misma función** que usa la cola local. Cliente y
servidor implementan el mismo criterio, así que convergen al mismo resultado sin
importar el orden de llegada. Hay pruebas explícitas de idempotencia y de
independencia del orden.

**Elegir backend.** `features/gastos/api/index.ts` decide en tiempo de
ejecución: con credenciales de Supabase usa el remoto, sin ellas el de
memoria. La app abre y la suite corre sin backend, y las pantallas nunca
saben dónde viven los datos.

**Cerrar sesión.** Se intenta enviar lo pendiente, se limpia la copia local y
después se invalida el token. Row Level Security protege el servidor, pero la
copia local se lee antes de consultarlo: sin limpiarla, la siguiente cuenta en
ese dispositivo vería datos ajenos (BUG-013).

**Dónde vive cada cosa.** `store/syncQueue.ts` no importa MMKV y
`shared/lib/sync-engine.ts` no importa Supabase: ambos son lógica pura y se
prueban en Node sin mocks. Las dependencias nativas viven aisladas en
`shared/storage/deviceStorage.ts` y `shared/lib/supabase.ts`, y son de las
pocas piezas excluidas de la cobertura, verificadas en E2E — ver
[`docs/arquitectura/estructura-archivos.md`](./docs/arquitectura/estructura-archivos.md)
para el resto del criterio.

---

## Estrategia de QA

| Nivel | Herramienta | Alcance |
|---|---|---|
| Unitario | Jest + ts-jest | 186 pruebas, 98% de cobertura en `src/shared` y `src/features` |
| Integración | RNTL + MSW | Flujos de componente ↔ estado ↔ red |
| E2E | Maestro | 6 flujos en dispositivo, ejecutados en CI |
| Metacalidad | [Vigía](https://github.com/Eduardomr1/vigia) | Verifica que las pruebas verifiquen algo, en cada PR |
| Accesibilidad | Manual + auditoría | Dynamic Type, contraste, VoiceOver / TalkBack |

La lógica de dominio se prueba de forma exhaustiva porque es donde vive el
riesgo. La UI se prueba a nivel de flujo, no de píxel.

**Documentación completa**

- [Plan de pruebas](./docs/test-plan.md) — estrategia, riesgos, criterios de entrada y salida
- [Casos de prueba](./docs/test-cases.md) — casos detallados con su automatización correspondiente
- [Bitácora de defectos](./docs/bug-log.md) — 14 defectos con causa raíz y prueba de regresión
- [Auditoría de accesibilidad](./docs/accessibility-audit.md) — evidencia de Dynamic Type y contraste
- [Backend](./supabase/README.md) — schema, Row Level Security y sync idempotente

---

## Defectos destacados

Catorce defectos encontrados, analizados y cerrados durante el desarrollo. Los
más ilustrativos:

| ID | Defecto | Causa raíz | Prueba de regresión |
|---|---|---|---|
| [BUG-002](./docs/bug-log.md) | El gasto de fin de mes cae en el periodo siguiente | Agrupación por mes UTC en vez de mes local | `date.test.ts` |
| [BUG-003](./docs/bug-log.md) | El doble tap crea dos gastos idénticos | Id asignado en el servidor: dos envíos, dos registros | `sync-engine.test.ts` + `.maestro/02-double-tap.yaml` |
| [BUG-004](./docs/bug-log.md) | Divergencia permanente con timestamps idénticos | Comparación estricta sin criterio de desempate | `sync-engine.test.ts` |
| [BUG-007](./docs/bug-log.md) | Botón flotante con dimensión fija | Corrección de BUG-005 no aplicada a controles | Regla de ESLint |
| [BUG-011](./docs/bug-log.md) | Prueba E2E que pasaba sin verificar nada | `assertNotVisible` sobre un elemento inexistente | Aserción sobre el total, no sobre el elemento |
| [BUG-012](./docs/bug-log.md) | La lista se vacía tras sincronizar | La cola de salida usada como almacén de lectura | `expenseCache.test.ts` |
| [BUG-013](./docs/bug-log.md) | Los gastos de un usuario visibles para el siguiente | La copia local sobrevivía al cierre de sesión | TC-027 |
| [BUG-014](./docs/bug-log.md) | La lista reporta un error genérico ante cualquier fallo | El repositorio propagaba el mensaje crudo de Postgres | `traducir.test.ts` |

BUG-002 es el más representativo: solo se manifiesta en la última hora del mes,
pasa desapercibido en pruebas casuales y corrompe todos los reportes mensuales.

[BUG-011](./docs/bug-log.md) es el más incómodo de todos: una prueba E2E que
estaba en verde sin comprobar nada, porque hacía `assertNotVisible` sobre un
identificador que la app nunca genera. Una aserción negativa sobre algo que no
puede existir pasa siempre. Daba confianza falsa justo sobre el defecto más
importante del proyecto — la duplicación por doble tap. Ahora la verificación se
hace sobre el total del mes: si el gasto se duplicara, el total sería `$199.98`
en lugar de `$99.99`.

Ese defecto dio origen a **[Vigía](https://github.com/Eduardomr1/vigia)**, una
herramienta que detecta la clase completa de error en lugar de ese caso: cruza
los identificadores que el código puede producir contra los que esperan las
pruebas. Corre sobre este repositorio en cada Pull Request.

[BUG-007](./docs/bug-log.md) merece mención aparte porque no lo encontró una
persona: lo encontró la regla de ESLint escrita al cerrar BUG-005. El lint de
este proyecto no revisa formato —de eso se encarga Prettier— sino que convierte
cada decisión de dominio en un error de compilación: prohíbe `height` literal
(BUG-005), prohíbe `getUTCMonth` (BUG-002) y prohíbe `Math.round` fuera del
módulo de dinero (BUG-001). Arreglar un bug lo cierra una vez; convertirlo en
regla elimina la clase completa.

---

## Accesibilidad

Dos reglas aplicadas desde el primer commit, no añadidas al final:

**Dynamic Type.** Ningún contenedor de texto usa `height` fija; todos usan
`minHeight`, y una regla de lint impide lo contrario. La tipografía deriva de
`PixelRatio.getFontScale()`. El texto corrido escala sin límite; los montos y
las formas decorativas escalan con tope, porque sin él un total de 34pt ocupa
la pantalla entera al 300%. Las filas reflúyen con `flexWrap`: al ampliar la
fuente el monto baja a su propio renglón en vez de recortarse.

**Carga Verdadera.** Ninguna pantalla renderiza contenido parcial. Las consultas
de una pantalla se evalúan en conjunto con `GAsyncGate`, que muestra un único
estado de carga hasta que todas las promesas están cumplidas. Sin spinners en
cascada ni saltos de layout.

---

## Ejecutar el proyecto

```bash
npm install
cp .env.example .env   # agregar credenciales de Supabase
npm start              # abrir en Expo Go o en un development build
```

La bandera `--legacy-peer-deps` está fijada en `.npmrc`: Expo y las librerías
del ecosistema declaran rangos de React distintos entre sí, y la resolución
estricta bloquea la instalación sin que haya un problema real.

**Calidad**

```bash
npm run lint          # ESLint, cero advertencias permitidas
npm run typecheck     # tsc --noEmit
npm test              # suite unitaria
npm run test:coverage # con reporte de cobertura
npm run e2e           # Maestro (requiere emulador o dispositivo)
```

El CI corre lint, typecheck y cobertura en cada push. Los E2E se ejecutan a
mano desde la pestaña Actions: compilar la app y levantar un emulador toma
unos 30 minutos, y un job que falla en cada PR no informa nada.

---

## Arquitectura: Feature-First

El proyecto empezó como una bolsa plana de 14 módulos en `src/lib/` y se migró
a Feature-First en 5 fases, cada una mergeada por separado, sin romper los
141 tests originales en ningún punto intermedio. El plan completo, con
línea base medible y la comparación antes/después, está en
[`docs/arquitectura/`](./docs/arquitectura/).

Cinco reglas, con lint que las hace cumplir — no solo convención:

1. **Dependencia en un solo sentido.** `app/ → features/ → shared/ → types/`.
2. **Features aislados.** Un feature nunca importa la ruta interna de otro,
   solo su barrel.
3. **Un archivo, una responsabilidad.**
4. **Barrel por feature.** `api/` y `store/` nunca se filtran fuera.
5. **Los errores se traducen en la capa de datos.** La UI nunca ve un string
   crudo del backend — ver `Failure` en [Estrategia de QA](#estrategia-de-qa)
   y [BUG-014](./docs/bug-log.md).

El hallazgo más caro de la migración no fue arquitectónico: mover `money.ts` y
compañía fuera de `src/lib/` dejó `collectCoverageFrom` apuntando a una
carpeta casi vacía, y el umbral de cobertura (90%) se sostuvo dos fases
enteras por pura coincidencia aritmética sobre un solo archivo. `npm test`
nunca lo mostró porque no corre con `--coverage`; solo `npm run test:coverage`
—el que corre en CI— lo hace. El detalle completo está en el commit de la
Fase 3.

---

## Estructura

Feature-First: cada dominio vive bajo `src/features/`, con una única puerta de
salida (`index.ts`) y sin fugas de rutas internas entre features — el lint lo
hace cumplir, no la convención. El estándar completo, con las cinco reglas no
negociables, está en
[`docs/arquitectura/estructura-archivos.md`](./docs/arquitectura/estructura-archivos.md).

```
app/                          Rutas de Expo Router — cada una reexporta su feature
  _layout.tsx                 Providers, Query y AuthGate
  index.tsx / add.tsx         1 línea: reexport de gastos
  login.tsx                   1 línea: reexport de auth
src/
  features/
    gastos/
      api/                    Backend local/remoto + sincronización con Supabase
      components/             FilaGasto, TotalDelMes, ListaVacia, EsqueletoLista
      hooks/                  useGastos (Carga Verdadera), useCrearGasto
      screens/                ListaScreen, AgregarScreen
      store/                  Cola de sync (MMKV) + copia local (SQLite)
      index.ts                Barrel — única puerta de salida
    auth/
      api/                    signIn, signOut
      hooks/                  useSession
      screens/                LoginScreen
    categorias/
      api/                    Mismo patrón de despachador local/remoto que gastos
      hooks/                  useCategorias
  shared/
    ui/                       Design system: GTexto, GBoton, GCampo, GAsyncGate
    lib/                      money, date, mappers, sync-engine, supabase, environment
    errors/                   Failure tipado + traducción del error crudo del backend
    storage/                  Único punto de contacto con MMKV
    theme/                    Colores y tipografía escalable
  types/
    expense.ts                Modelo de dominio, compartido entre features y shared
    database.ts               Tipos de las tablas y funciones de Supabase
supabase/
  migrations/                 Schema, RLS y funciones de sincronización
docs/
  arquitectura/                Plan de la migración, norma de estructura, línea base
  test-plan.md, test-cases.md, bug-log.md, accessibility-audit.md
.maestro/                      Flujos E2E
.github/workflows/              Pipeline de CI
```

---

## Autor

**Eduardo Maytorena** — Product Owner y QA Manager
Culiacán, Sinaloa, México

## Licencia

MIT — ver [LICENSE](./LICENSE).
