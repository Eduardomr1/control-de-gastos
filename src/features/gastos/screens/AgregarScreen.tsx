import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colores } from '@/shared/theme/colores';
import { scaledSize, typography } from '@/shared/theme/tipografia';
import { GAnimatedPressable, GBoton, GCampo, GTexto } from '@/shared/ui';
import { useCategorias } from '@/features/categorias';
import { SelectorDeCuenta, useCuentas } from '@/features/cuentas';
import { draftOccurredAt } from '../api';
import { useCrearGasto, useEditarGasto } from '../hooks/useCrearGasto';
import { validarEntradaGasto } from '../validacion';

export function AgregarScreen() {
  const params = useLocalSearchParams<{
    id?: string;
    amount?: string;
    categoryId?: string;
    note?: string;
    cuentaId?: string;
    occurredAt?: string;
    fecha?: string;
    reciboUri?: string;
  }>();

  const esEdicion = Boolean(params.id);

  const [amount, setAmount] = useState(params.amount ?? '');
  const [categoryId, setCategoryId] = useState<string>(params.categoryId || 'comida');
  const [note, setNote] = useState(params.note ?? '');
  const [fecha, setFecha] = useState(params.fecha ?? '');
  const [reciboUri, setReciboUri] = useState(params.reciboUri ?? '');
  const [cuentaId, setCuentaId] = useState<string | undefined>(
    params.cuentaId ? params.cuentaId : undefined,
  );
  const { data: categories = [] } = useCategorias();
  const { cuentas } = useCuentas();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (params.amount !== undefined) setAmount(params.amount);
    if (params.categoryId) setCategoryId(params.categoryId);
    if (params.note !== undefined) setNote(params.note);
    if (params.cuentaId) setCuentaId(params.cuentaId);
    if (params.fecha !== undefined) setFecha(params.fecha);
    if (params.reciboUri !== undefined) setReciboUri(params.reciboUri);
  }, [
    params.amount,
    params.categoryId,
    params.note,
    params.cuentaId,
    params.fecha,
    params.reciboUri,
  ]);

  const resolverNombreCategoria = (id: string) =>
    categories.find((c) => c.id === id)?.name ?? id;

  // El aviso de presupuesto nombra la categoria, y el nombre lo tiene esta
  // pantalla, no el hook. Pasarselo evita que gastos tenga que ir a pedir las
  // categorias por su cuenta para armar una cadena.
  const crearMutation = useCrearGasto(resolverNombreCategoria);
  const editarMutation = useEditarGasto(resolverNombreCategoria);
  const estaGuardando = crearMutation.isPending || editarMutation.isPending;

  // La primera cuenta manda mientras el usuario no elija otra. Con una sola
  // cuenta el selector ni se dibuja, y aun asi el movimiento queda asignado:
  // la columna nunca nace vacia.
  const cuentaElegida = cuentaId ?? cuentas[0]?.id;

  function onSave() {
    const validacion = validarEntradaGasto({
      amountText: amount,
      categoryId,
      ...(note ? { noteText: note } : {}),
      ...(cuentaElegida ? { cuentaId: cuentaElegida } : {}),
      ...(reciboUri ? { reciboUri } : {}),
    });

    if (!validacion.esValido) {
      setError(validacion.error);
      return;
    }

    setError(null);
    const occurredAtFinal = fecha
      ? draftOccurredAt(fecha)
      : params.occurredAt || draftOccurredAt();

    const payload = {
      ...validacion.payload,
      occurredAt: occurredAtFinal,
    };

    if (esEdicion && params.id) {
      editarMutation.mutate({ id: params.id, input: payload });
    } else {
      crearMutation.mutate(payload);
    }
  }

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colores.fondo }}
      testID="screen-nuevo-gasto"
    >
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
          testID="btn-cancelar"
          accessibilityRole="button"
          accessibilityLabel="Cancelar"
          onPress={() => router.back()}
          scaleTarget={0.92}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <GTexto variante="body" color={colores.acento} style={{ fontWeight: '600' }}>
            Cancelar
          </GTexto>
        </GAnimatedPressable>

        <GTexto variante="label" style={{ fontWeight: '600' }}>
          {esEdicion ? 'Editar gasto' : 'Nuevo gasto'}
        </GTexto>

        {/* Contrapeso del botón Cancelar: mantiene el título centrado. */}
        <View style={{ width: scaledSize(58) }} />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <Animated.View
          entering={FadeInDown.duration(350)}
          style={{
            alignItems: 'center',
            gap: 10,
            paddingVertical: 18,
            paddingHorizontal: 16,
            borderRadius: 16,
            backgroundColor: colores.superficie,
            borderWidth: 1,
            borderColor: colores.borde,
            ...colores.sombraTarjeta,
          }}
        >
          <GTexto variante="eyebrow" color={colores.textoSecundario}>
            Monto
          </GTexto>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'baseline',
              justifyContent: 'center',
              flexWrap: 'wrap',
              alignSelf: 'stretch',
              gap: 6,
            }}
          >
            <GTexto
              color={colores.textoSecundario}
              style={{ fontSize: scaledSize(28), fontWeight: '600' }}
            >
              $
            </GTexto>
            <TextInput
              // El tamaño ya viene escalado por typography. Ver BUG-017.
              allowFontScaling={false}
              testID="input-monto"
              value={amount}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
              placeholder="0.00"
              placeholderTextColor={colores.textoSecundario}
              accessibilityLabel="Monto del gasto"
              style={{
                flex: 1,
                minWidth: 120,
                textAlign: 'center',
                color: colores.acento,
                ...typography.montoGrande(),
              }}
            />
            <GTexto variante="caption" color={colores.textoSecundario}>
              MXN
            </GTexto>
          </View>
          {error ? (
            <GTexto variante="caption" color={colores.error} testID="error-monto">
              {error}
            </GTexto>
          ) : null}

          <GAnimatedPressable
            testID="btn-abrir-escanear"
            accessibilityRole="button"
            accessibilityLabel="Escanear ticket o recibo con la cámara"
            onPress={() => router.push('/escanear')}
            scaleTarget={0.94}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingVertical: 7,
              paddingHorizontal: 14,
              borderRadius: 999,
              backgroundColor: colores.fondo,
              borderWidth: 1,
              borderColor: colores.borde,
              marginTop: 4,
            }}
          >
            <GTexto style={{ fontSize: scaledSize(13) }}>📷</GTexto>
            <GTexto variante="caption" color={colores.acento} style={{ fontWeight: '600' }}>
              Escanear recibo
            </GTexto>
          </GAnimatedPressable>

          {fecha ? (
            <GTexto
              variante="caption"
              color={colores.textoSecundario}
              testID="aviso-fecha-recibo"
            >
              {`Fecha del recibo: ${fecha}`}
            </GTexto>
          ) : null}
        </Animated.View>

        <Animated.View
          entering={FadeInDown.duration(350).delay(80)}
          style={{ gap: 12 }}
        >
          <GTexto variante="eyebrow" color={colores.textoSecundario}>
            Categoría
          </GTexto>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {categories.map((category) => {
              const activa = categoryId === category.id;
              return (
                <GAnimatedPressable
                  key={category.id}
                  testID={`categoria-${category.id}`}
                  accessibilityRole="radio"
                  accessibilityLabel={category.name}
                  accessibilityState={{ selected: activa }}
                  onPress={() => setCategoryId(category.id)}
                  scaleTarget={0.93}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    minHeight: 48,
                    paddingHorizontal: 16,
                    paddingVertical: 11,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: activa ? colores.acento : colores.borde,
                    backgroundColor: activa ? colores.acento : colores.superficie,
                  }}
                >
                  <View
                    style={{
                      width: scaledSize(14, 1.5),
                      height: scaledSize(14, 1.5),
                      borderRadius: 999,
                      backgroundColor: activa ? colores.sobreAcento : category.color,
                      borderWidth: activa ? 1.5 : 0,
                      borderColor: activa ? colores.sobreAcento : 'transparent',
                    }}
                  />
                  <GTexto
                    color={activa ? colores.sobreAcento : colores.texto}
                    style={{ fontWeight: '600' }}
                  >
                    {category.name}
                  </GTexto>
                </GAnimatedPressable>
              );
            })}
          </View>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(350).delay(140)}>
          <SelectorDeCuenta
            cuentas={cuentas}
            seleccionada={cuentaElegida}
            onSeleccionar={setCuentaId}
          />
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(350).delay(180)}>
          <GCampo
            testID="input-nota"
            etiqueta="Nota (opcional)"
            value={note}
            onChangeText={setNote}
            placeholder="Cena con Marta"
            accessibilityLabel="Nota del gasto"
            multiline
            textAlignVertical="top"
            style={{ minHeight: scaledSize(76) }}
          />
        </Animated.View>
      </ScrollView>

      {/* Un solo botón para una sola acción. El guardado es idempotente por id
          de cliente, así que el doble tap es inofensivo aunque el usuario
          alcance a presionarlo dos veces. Ver BUG-003. */}
      <Animated.View
        entering={FadeInUp.duration(350).delay(220)}
        style={{
          paddingHorizontal: 20,
          paddingTop: 14,
          paddingBottom: 24,
          borderTopWidth: 1,
          borderTopColor: colores.borde,
        }}
      >
        <GBoton
          testID="btn-guardar"
          label={
            estaGuardando
              ? 'Guardando…'
              : esEdicion
                ? 'Guardar cambios'
                : 'Registrar gasto'
          }
          busy={estaGuardando}
          onPress={onSave}
          accessibilityLabel={esEdicion ? 'Guardar cambios del gasto' : 'Guardar gasto'}
        />
      </Animated.View>
    </SafeAreaView>
  );
}
