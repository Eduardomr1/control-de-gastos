# Control de Gastos

Aplicación personal de finanzas offline-first en centavos enteros para registro de gastos e ingresos, presupuestos, deudas, metas de ahorro y diagnóstico financiero determinista.

## Language

### Movimientos y Cuentas

**Gasto**:
Una salida de dinero registrada en centavos enteros, asociada a una **Categoría**, una **Cuenta** y un **Periodo** en hora local del dispositivo.
_Avoid_: Egreso, transacción, cargo

**Ingreso**:
Una entrada de dinero registrada en centavos enteros — fija o variable — utilizada para calcular balance neto, provisión fiscal y liquidez intra-mes.
_Avoid_: Abono, depósito, entrada

**Cuenta**:
Un contenedor de saldo (efectivo, débito, crédito o ahorro) sobre el que impactan **Gastos**, **Ingresos** y transferencias.
_Avoid_: Cartera, banco, billetera

**Categoría**:
La clasificación temática de un **Gasto** usada para asignar **Sobres de Presupuesto**, detectar **Anomalías de Gasto** y agrupar reportes.
_Avoid_: Rubro, etiqueta, tipo

**Periodo**:
El mes calendario derivado estrictamente de la hora local del registro (nunca UTC) que delimita saldos, **Sobres de Presupuesto** y comparativos.
_Avoid_: Mes contable, ciclo, rango

### Planeación y Control

**Sobre de Presupuesto**:
Un límite mensual de gasto en centavos asignado a una **Categoría**, con avisos progresivos al aproximarse o rebasar el tope.
_Avoid_: Límite, cuota, bucket

**Recurrente**:
Un cargo o suscripción periódica programada que permite anticipar compromisos fijos y detectar cobros duplicados, zombis o incrementos progresivos de precio (*price creep*).
_Avoid_: Suscripción, pago fijo, domiciliación

**Meta de Ahorro**:
Un objetivo financiero con monto meta y horizonte que recibe aportaciones periódicas o excedentes canalizados mediante un **Barrido de Ahorro**.
_Avoid_: Objetivo, alcancía, fondo

**Barrido de Ahorro**:
La asignación determinista base cero de excedentes mensuales o ahorro liberado entre múltiples **Metas de Ahorro** sin deriva de centavos.
_Avoid_: Reparto de sobrante, sweep

**Fondo de Emergencia**:
La reserva líquida dedicada a cubrir gastos esenciales durante estrés financiero (despido o caída de ingresos), medida en días de cobertura (*runway*).
_Avoid_: Colchón, ahorro de respaldo

### Inteligencia Financiera

**Anomalía de Gasto**:
Una desviación estadísticamente significativa de un mes o ticket individual frente a la mediana histórica robusta de su **Categoría**.
_Avoid_: Pico, alerta de gasto, outlier

**Provisión Fiscal**:
La reserva estimada de impuestos (ISR / RESICO y retenciones de IVA) apartada de los **Ingresos** en subcuentas fiscales para evitar descapitalización al declarar.
_Avoid_: Apartado de impuestos, cálculo SAT

**Liquidación de Grupo**:
El plan mínimo de transferencias en centavos enteros que salda las deudas netas de un conjunto de **Gastos** compartidos entre varios participantes manteniendo suma cero.
_Avoid_: Reparto de cuentas, división grupal
