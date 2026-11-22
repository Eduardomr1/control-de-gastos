/**
 * Paleta de la app con soporte de Modo Claro uniforme y Modo Oscuro completo.
 *
 * `colores` mantiene la referencia del objeto activo y se actualiza en sitio
 * al cambiar de tema con `setTemaActual`, de modo que todos los componentes
 * que leen `colores.*` durante su renderizado reflejan el tema elegido.
 */

export type ModoTema = 'claro' | 'oscuro';

export interface SombraTarjeta {
  readonly shadowColor: string;
  readonly shadowOffset: { readonly width: number; readonly height: number };
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  readonly elevation: number;
}

export interface PaletaColores {
  fondo: string;
  superficie: string;
  texto: string;
  textoSecundario: string;
  acento: string;
  acentoDeshabilitado: string;
  sobreAcento: string;
  error: string;
  positivo: string;
  borde: string;
  tarjetaHero: string;
  tarjetaHeroBorde: string;
  tarjetaHeroTexto: string;
  tarjetaHeroSubtexto: string;
  tarjetaHeroCaja: string;
  tarjetaHeroCajaBorde: string;
  fondoPildora: string;
  acentoSuave: string;
  positivoSuave: string;
  errorSuave: string;
  sombraTarjeta: SombraTarjeta;
}

export const paletaClara: PaletaColores = {
  fondo: '#FBFBFD',
  superficie: '#FFFFFF',
  texto: '#1D1D1F',
  textoSecundario: '#86868B',
  acento: '#5D3FD3',
  acentoDeshabilitado: '#B9A9EC',
  sobreAcento: '#FFFFFF',
  error: '#DC2626',
  positivo: '#15803D',
  borde: '#E5E5EA',
  tarjetaHero: '#FFFFFF',
  tarjetaHeroBorde: '#E5E5EA',
  tarjetaHeroTexto: '#1D1D1F',
  tarjetaHeroSubtexto: '#6E6E73',
  tarjetaHeroCaja: '#F8FAFC',
  tarjetaHeroCajaBorde: '#E5E5EA',
  fondoPildora: '#F1F5F9',
  acentoSuave: '#EEF2FF',
  positivoSuave: '#DCFCE7',
  errorSuave: '#FEE2E2',
  sombraTarjeta: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.06,
    shadowRadius: 16,
    elevation: 3,
  },
};

export const paletaOscura: PaletaColores = {
  fondo: '#0B0F17',
  superficie: '#161C28',
  texto: '#F8FAFC',
  textoSecundario: '#94A3B8',
  acento: '#818CF8',
  acentoDeshabilitado: '#4338CA',
  sobreAcento: '#FFFFFF',
  error: '#F87171',
  positivo: '#34D399',
  borde: '#1E293B',
  tarjetaHero: '#161C28',
  tarjetaHeroBorde: '#1E293B',
  tarjetaHeroTexto: '#F8FAFC',
  tarjetaHeroSubtexto: '#94A3B8',
  tarjetaHeroCaja: '#0F172A',
  tarjetaHeroCajaBorde: '#1E293B',
  fondoPildora: '#1E293B',
  acentoSuave: '#1E1B4B',
  positivoSuave: '#064E3B',
  errorSuave: '#450A0A',
  sombraTarjeta: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 16,
    elevation: 4,
  },
};

export const colores: PaletaColores = { ...paletaClara };

let temaActual: ModoTema = 'claro';
const listeners = new Set<(modo: ModoTema) => void>();

export function getTemaActual(): ModoTema {
  return temaActual;
}

export function setTemaActual(modo: ModoTema): void {
  temaActual = modo;
  Object.assign(colores, modo === 'oscuro' ? paletaOscura : paletaClara);
  for (const listener of listeners) {
    listener(modo);
  }
}

export function suscribirTema(listener: (modo: ModoTema) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
