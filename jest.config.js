/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  collectCoverageFrom: [
    'src/shared/**/*.ts',
    'src/features/**/*.ts',
    '!**/*.test.ts',
    // tipografia.ts estuvo excluido por depender de PixelRatio. Desde BUG-017
    // se prueba simulando react-native entero: lo unico que se necesita de el
    // es la escala que reporta el sistema, y los topes de escalado son
    // decisiones de accesibilidad que merecen quedar fijadas.
    // Modulos que solo envuelven dependencias nativas (MMKV, supabase-js,
    // expo-sqlite) o hablan directo con la red: su comportamiento se verifica
    // en E2E o en dispositivo, no en unitarias.
    '!src/shared/storage/deviceStorage.ts',
    '!src/shared/lib/supabase.ts',
    '!src/features/gastos/store/expenseDb.ts',
    // index.ts de shared/lib/db abre expo-sqlite al importarse; la logica de
    // versionado que si se puede romper vive en migraciones.ts y esa si se prueba.
    '!src/shared/lib/db/index.ts',
    '!src/features/ingresos/store/ingresosDb.ts',
    '!src/features/presupuestos/store/presupuestosDb.ts',
    '!src/features/recurrentes/store/recurrentesDb.ts',
    '!src/features/cuentas/store/cuentasDb.ts',
    '!src/features/metas/store/metasDb.ts',
    // scheduler.ts solo entrega al sistema operativo lo que avisos.ts decidio.
    // No hay una sola decision de negocio dentro; la que si hay, se prueba.
    '!src/shared/lib/notifications/scheduler.ts',
    // compartir.ts escribe el archivo y lo entrega al sistema operativo. El
    // contenido lo arman csv.ts y pdf.ts, que son puros y si se prueban.
    '!src/shared/lib/exporters/compartir.ts',
    // ocr/index.ts solo llama al binding nativo; lo que puede fallar en
    // silencio vive en normalizar.ts, que si se prueba.
    '!src/shared/lib/ocr/index.ts',
    '!src/shared/lib/reanimatedShim.ts',
    '!src/shared/lib/svgShim.tsx',
    '!src/shared/lib/requireNativeModuleShim.ts',
    // El corpus es un arreglo de datos de prueba, no codigo.
    '!src/features/recibos/__fixtures__/**',
    '!src/features/gastos/store/syncQueueInstance.ts',
    '!src/features/gastos/api/sync.ts',
    '!src/features/gastos/api/expenses.remote.ts',
    '!src/features/categorias/api/categorias.remote.ts',
    // Barrels que solo reexportan: no tienen lógica propia que romper, y
    // Jest los marca en 0% porque las pruebas importan cada módulo interno
    // directo, no a través del barrel (y los tests de auth.remote.ts
    // mockean el barrel de gastos por completo).
    '!src/features/gastos/index.ts',
    '!src/features/auth/index.ts',
    '!src/features/categorias/index.ts',
    '!src/features/ingresos/index.ts',
    '!src/features/presupuestos/index.ts',
    '!src/features/recurrentes/index.ts',
    '!src/features/reportes/index.ts',
    '!src/features/cuentas/index.ts',
    '!src/features/metas/index.ts',
    '!src/features/recibos/index.ts',
    '!src/features/perfil/index.ts',
    '!src/shared/ui/index.ts',
    '!src/shared/theme/useTema.ts',
    // colores.ts es un objeto de datos sin lógica, y los componentes que lo
    // consumen (GTexto, GBoton, GCampo) no tienen prueba unitaria propia por
    // la misma razón que useSession.ts: dependen de un entorno de render que
    // este proyecto no monta en Node.
    '!src/shared/theme/colores.ts',
    // Mismo criterio para los types.ts de feature: son declaraciones mas, a
    // veces, una constante de datos (FUENTES). No hay logica que romper.
    '!src/features/*/types.ts',
    // Hooks de React: useQueries/useMutation/useState+useEffect necesitan un
    // entorno de render (React Testing Library con jest-expo o similar), que
    // este proyecto no tiene. Se verifican en los flujos de .maestro/.
    '!src/features/gastos/hooks/**',
    '!src/features/categorias/hooks/**',
    '!src/features/auth/hooks/**',
    '!src/features/ingresos/hooks/**',
    '!src/features/presupuestos/hooks/**',
    '!src/features/recurrentes/hooks/**',
    '!src/features/reportes/hooks/**',
    '!src/features/cuentas/hooks/**',
    '!src/features/metas/hooks/**',
  ],
  coverageThreshold: {
    global: { branches: 80, functions: 90, lines: 90, statements: 90 },
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: { strict: true, esModuleInterop: true, target: 'ES2022', lib: ['ES2022'], module: 'commonjs', baseUrl: '.', paths: { '@/*': ['./src/*'] } } }],
  },
};
