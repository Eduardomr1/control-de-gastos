import { router } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { signOut, useSession } from '@/features/auth';
import { useGastos } from '@/features/gastos';
import { isRemote } from '@/shared/lib/environment';
import { formatMoney } from '@/shared/lib/money';
import { colores, type ModoTema } from '@/shared/theme/colores';
import { scaledSize } from '@/shared/theme/tipografia';
import { useTema } from '@/shared/theme/useTema';
import { GAnimatedPressable, GBoton, GTexto } from '@/shared/ui';

export function PerfilScreen() {
  const { tema, cambiarTema } = useTema();
  const { userId } = useSession();
  const { gastos, total, ingresosDelMes, saldos } = useGastos();

  const patrimonioTotal = saldos.reduce((acc, s) => acc + s.saldoCents, 0);

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colores.fondo }}
      testID="screen-perfil"
    >
      {/* Barra superior */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingHorizontal: 20,
          paddingBottom: 14,
          borderBottomWidth: 1,
          borderBottomColor: colores.borde,
        }}
      >
        <GAnimatedPressable
          testID="btn-cerrar-perfil"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={() => router.back()}
          scaleTarget={0.92}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <GTexto variante="body" color={colores.acento} style={{ fontWeight: '600' }}>
            Volver
          </GTexto>
        </GAnimatedPressable>

        <GTexto variante="label" style={{ fontWeight: '600' }}>
          Perfil
        </GTexto>

        <View style={{ width: scaledSize(52) }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 20, gap: 20 }}>
        {/* Tarjeta de Usuario */}
        <View
          style={{
            padding: 20,
            borderRadius: 24,
            backgroundColor: colores.superficie,
            borderWidth: 1,
            borderColor: colores.borde,
            ...colores.sombraTarjeta,
            gap: 16,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View
              style={{
                width: scaledSize(56, 1.3),
                minHeight: scaledSize(56, 1.3),
                borderRadius: 999,
                backgroundColor: colores.acentoSuave,
                borderWidth: 1,
                borderColor: `${colores.acento}40`,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <GTexto
                variante="titulo"
                color={colores.acento}
                style={{ fontWeight: '800' }}
              >
                EM
              </GTexto>
            </View>

            <View style={{ flex: 1, gap: 4 }}>
              <GTexto variante="label" style={{ fontWeight: '700' }}>
                Eduardo Maytorena
              </GTexto>
              <GTexto variante="caption" color={colores.textoSecundario}>
                {isRemote && userId
                  ? `Cuenta sincronizada · ${userId.slice(0, 8)}`
                  : 'Almacenamiento local · SQLite en dispositivo'}
              </GTexto>
            </View>
          </View>

          {/* Resumen rápido en Perfil */}
          <View
            style={{
              flexDirection: 'row',
              gap: 10,
              paddingTop: 4,
            }}
          >
            <View
              style={{
                flex: 1,
                padding: 12,
                borderRadius: 16,
                backgroundColor: colores.tarjetaHeroCaja,
                borderWidth: 1,
                borderColor: colores.tarjetaHeroCajaBorde,
                gap: 2,
              }}
            >
              <GTexto variante="caption" color={colores.textoSecundario}>
                Movimientos del mes
              </GTexto>
              <GTexto variante="label" style={{ fontWeight: '700' }}>
                {`${gastos.length} gastos`}
              </GTexto>
            </View>

            <View
              style={{
                flex: 1,
                padding: 12,
                borderRadius: 16,
                backgroundColor: colores.tarjetaHeroCaja,
                borderWidth: 1,
                borderColor: colores.tarjetaHeroCajaBorde,
                gap: 2,
              }}
            >
              <GTexto variante="caption" color={colores.textoSecundario}>
                Saldo en cuentas
              </GTexto>
              <GTexto
                variante="label"
                color={patrimonioTotal >= 0 ? colores.positivo : colores.error}
                style={{ fontWeight: '700' }}
              >
                {formatMoney(patrimonioTotal || ingresosDelMes - total)}
              </GTexto>
            </View>
          </View>
        </View>

        {/* Selector de Tema: Modo Claro / Modo Oscuro */}
        <View
          style={{
            padding: 20,
            borderRadius: 24,
            backgroundColor: colores.superficie,
            borderWidth: 1,
            borderColor: colores.borde,
            ...colores.sombraTarjeta,
            gap: 14,
          }}
        >
          <View style={{ gap: 4 }}>
            <GTexto variante="eyebrow" color={colores.textoSecundario}>
              Apariencia
            </GTexto>
            <GTexto variante="label" style={{ fontWeight: '700' }}>
              Tema de la aplicación
            </GTexto>
            <GTexto variante="caption" color={colores.textoSecundario}>
              Elige una paleta uniforme clara u oscura para todas las pantallas.
            </GTexto>
          </View>

          <View style={{ flexDirection: 'row', gap: 12 }}>
            <OpcionTema
              modo="claro"
              activo={tema === 'claro'}
              icono="☀️"
              titulo="Modo Claro"
              subtitulo="Fondo limpio y uniforme"
              testID="btn-tema-claro"
              onPress={() => cambiarTema('claro')}
            />
            <OpcionTema
              modo="oscuro"
              activo={tema === 'oscuro'}
              icono="🌙"
              titulo="Modo Oscuro"
              subtitulo="Descanso visual nocturno"
              testID="btn-tema-oscuro"
              onPress={() => cambiarTema('oscuro')}
            />
          </View>
        </View>

        {/* Accesos rápidos de configuración financiera */}
        <View
          style={{
            padding: 20,
            borderRadius: 24,
            backgroundColor: colores.superficie,
            borderWidth: 1,
            borderColor: colores.borde,
            ...colores.sombraTarjeta,
            gap: 10,
          }}
        >
          <GTexto variante="eyebrow" color={colores.textoSecundario}>
            Gestión Financiera
          </GTexto>

          <FilaAccesoPerfil
            titulo="Administrar cuentas y saldos"
            testID="perfil-ir-cuentas"
            onPress={() => router.push('/cuentas')}
          />
          <FilaAccesoPerfil
            titulo="Presupuestos y límites mensuales"
            testID="perfil-ir-presupuestos"
            onPress={() => router.push('/presupuestos')}
          />
          <FilaAccesoPerfil
            titulo="Metas de ahorro"
            testID="perfil-ir-metas"
            onPress={() => router.push('/metas')}
          />
          <FilaAccesoPerfil
            titulo="Reportes y exportación CSV / PDF"
            testID="perfil-ir-reportes"
            onPress={() => router.push('/reportes')}
          />
        </View>

        {isRemote ? (
          <GBoton
            testID="btn-perfil-salir"
            label="Cerrar sesión"
            onPress={() => {
              void signOut();
            }}
            accessibilityLabel="Cerrar sesión"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function OpcionTema({
  activo,
  icono,
  titulo,
  subtitulo,
  testID,
  onPress,
}: {
  modo: ModoTema;
  activo: boolean;
  icono: string;
  titulo: string;
  subtitulo: string;
  testID: string;
  onPress: () => void;
}) {
  return (
    <GAnimatedPressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityLabel={titulo}
      accessibilityState={{ selected: activo }}
      onPress={onPress}
      scaleTarget={0.95}
      style={{
        flex: 1,
        padding: 16,
        borderRadius: 18,
        backgroundColor: activo ? colores.acentoSuave : colores.tarjetaHeroCaja,
        borderWidth: 2,
        borderColor: activo ? colores.acento : colores.borde,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <GTexto style={{ fontSize: scaledSize(20) }}>{icono}</GTexto>
        {activo ? (
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: colores.acento,
            }}
          >
            <GTexto
              variante="caption"
              color={colores.sobreAcento}
              style={{ fontWeight: '700', fontSize: scaledSize(10) }}
            >
              Activo
            </GTexto>
          </View>
        ) : null}
      </View>
      <GTexto
        variante="label"
        color={activo ? colores.acento : colores.texto}
        style={{ fontWeight: '700' }}
      >
        {titulo}
      </GTexto>
      <GTexto variante="caption" color={colores.textoSecundario}>
        {subtitulo}
      </GTexto>
    </GAnimatedPressable>
  );
}

function FilaAccesoPerfil({
  titulo,
  testID,
  onPress,
}: {
  titulo: string;
  testID: string;
  onPress: () => void;
}) {
  return (
    <GAnimatedPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={titulo}
      onPress={onPress}
      scaleTarget={0.97}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        minHeight: 46,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 14,
        backgroundColor: colores.tarjetaHeroCaja,
        borderWidth: 1,
        borderColor: colores.tarjetaHeroCajaBorde,
      }}
    >
      <GTexto variante="body" style={{ fontWeight: '600' }}>
        {titulo}
      </GTexto>
      <GTexto variante="body" color={colores.acento} style={{ fontWeight: '700' }}>
        ›
      </GTexto>
    </GAnimatedPressable>
  );
}
