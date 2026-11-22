import { useCallback, useEffect, useState } from 'react';

import { deviceStorage } from '@/shared/storage/deviceStorage';
import {
  getTemaActual,
  setTemaActual,
  suscribirTema,
  type ModoTema,
} from './colores';

const STORAGE_KEY_TEMA = 'gastos_tema_preferido';
let inicializado = false;

function inicializarTemaDesdeDisco(): void {
  if (inicializado) return;
  inicializado = true;
  try {
    const guardado = deviceStorage.getString(STORAGE_KEY_TEMA);
    if (guardado === 'oscuro' || guardado === 'claro') {
      setTemaActual(guardado);
    }
  } catch {
    // En entorno sin MMKV se conserva el modo claro por defecto.
  }
}

export function useTema(): {
  tema: ModoTema;
  esOscuro: boolean;
  cambiarTema: (nuevo: ModoTema) => void;
  alternarTema: () => void;
} {
  inicializarTemaDesdeDisco();
  const [tema, setTema] = useState<ModoTema>(getTemaActual());

  useEffect(() => {
    return suscribirTema((nuevo) => {
      setTema(nuevo);
    });
  }, []);

  const cambiarTema = useCallback((nuevo: ModoTema) => {
    try {
      deviceStorage.set(STORAGE_KEY_TEMA, nuevo);
    } catch {
      // Ignorar si MMKV no está disponible
    }
    setTemaActual(nuevo);
  }, []);

  const alternarTema = useCallback(() => {
    cambiarTema(getTemaActual() === 'oscuro' ? 'claro' : 'oscuro');
  }, [cambiarTema]);

  return {
    tema,
    esOscuro: tema === 'oscuro',
    cambiarTema,
    alternarTema,
  };
}
