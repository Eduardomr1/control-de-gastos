import React, { forwardRef, useRef } from 'react';
import {
  FlatList,
  ScrollView,
  Text,
  View,
  type FlatListProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type TextProps,
  type ViewProps,
} from 'react-native';

export interface SharedValue<T = number> {
  value: T;
}

export interface LayoutAnimationChain {
  duration: (ms: number) => LayoutAnimationChain;
  delay: (ms: number) => LayoutAnimationChain;
  springify: () => LayoutAnimationChain;
  damping: (val: number) => LayoutAnimationChain;
  stiffness: (val: number) => LayoutAnimationChain;
}

function createLayoutAnimation(): LayoutAnimationChain {
  const chain: LayoutAnimationChain = {
    duration: () => chain,
    delay: () => chain,
    springify: () => chain,
    damping: () => chain,
    stiffness: () => chain,
  };
  return chain;
}

export const FadeIn = createLayoutAnimation();
export const FadeInDown = createLayoutAnimation();
export const FadeInUp = createLayoutAnimation();
export const FadeInRight = createLayoutAnimation();

export const Extrapolation = {
  EXTEND: 'extend',
  CLAMP: 'clamp',
  IDENTITY: 'identity',
} as const;

export type ExtrapolationType =
  | (typeof Extrapolation)[keyof typeof Extrapolation]
  | 'extend'
  | 'clamp'
  | 'identity';

export function useSharedValue<T>(initialValue: T): SharedValue<T> {
  const ref = useRef<SharedValue<T>>({ value: initialValue });
  return ref.current;
}

export function useAnimatedStyle<T extends object>(
  updater: () => T,
  _deps?: readonly unknown[],
): T {
  return updater();
}

type ScrollHandler = (event: NativeScrollEvent) => void;
type ScrollHandlerObject = {
  onScroll?: ScrollHandler;
};

export function useAnimatedScrollHandler(
  handlers: ScrollHandler | ScrollHandlerObject,
): (event: NativeSyntheticEvent<NativeScrollEvent>) => void {
  return (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const fn = typeof handlers === 'function' ? handlers : handlers.onScroll;
    if (fn && event?.nativeEvent) {
      fn(event.nativeEvent);
    }
  };
}

export function withSpring<T>(
  toValue: T,
  _config?: Record<string, unknown>,
  callback?: (finished?: boolean) => void,
): T {
  callback?.(true);
  return toValue;
}

export function withTiming<T>(
  toValue: T,
  _config?: Record<string, unknown>,
  callback?: (finished?: boolean) => void,
): T {
  callback?.(true);
  return toValue;
}

export function withDelay<T>(_delayMs: number, delayedAnimation: T): T {
  return delayedAnimation;
}

export function interpolate(
  value: number,
  inputRange: readonly number[],
  outputRange: readonly number[],
  extrapolation: ExtrapolationType = Extrapolation.EXTEND,
): number {
  if (inputRange.length === 0 || outputRange.length === 0) return value;
  if (inputRange.length === 1 || outputRange.length === 1) return outputRange[0] ?? value;

  const firstIn = inputRange[0]!;
  const lastIn = inputRange[inputRange.length - 1]!;
  const firstOut = outputRange[0]!;
  const lastOut = outputRange[outputRange.length - 1]!;

  if (value <= firstIn) {
    if (extrapolation === Extrapolation.CLAMP) return firstOut;
    if (extrapolation === Extrapolation.IDENTITY) return value;
  }
  if (value >= lastIn) {
    if (extrapolation === Extrapolation.CLAMP) return lastOut;
    if (extrapolation === Extrapolation.IDENTITY) return value;
  }

  let segIdx = 0;
  for (let i = 0; i < inputRange.length - 1; i++) {
    if (value >= inputRange[i]! && value <= inputRange[i + 1]!) {
      segIdx = i;
      break;
    }
    if (value > inputRange[i + 1]!) {
      segIdx = i;
    }
  }

  const inStart = inputRange[segIdx]!;
  const inEnd = inputRange[segIdx + 1]!;
  const outStart = outputRange[segIdx]!;
  const outEnd = outputRange[segIdx + 1]!;

  if (inEnd === inStart) return outEnd;
  const ratio = (value - inStart) / (inEnd - inStart);
  return outStart + ratio * (outEnd - outStart);
}

type EasingFn = (t: number) => number;

export const Easing = {
  linear: (t: number): number => t,
  ease: (t: number): number => t,
  quad: (t: number): number => t * t,
  cubic: (t: number): number => t * t * t,
  in: (fn: EasingFn): EasingFn => fn,
  out: (fn: EasingFn): EasingFn => (t: number) => 1 - fn(1 - t),
  inOut: (fn: EasingFn): EasingFn => fn,
  bezier:
    (_x1: number, _y1: number, _x2: number, _y2: number): EasingFn =>
    (t: number) =>
      t,
};

type AnimatedExtraProps = {
  entering?: unknown;
  exiting?: unknown;
  layout?: unknown;
};

function createAnimatedComponent<P extends object>(
  Component: React.ComponentType<P>,
): React.ComponentType<P & AnimatedExtraProps> {
  const Wrapped = forwardRef<unknown, P & AnimatedExtraProps>((props, ref) => {
    const { entering: _entering, exiting: _exiting, layout: _layout, ...rest } = props;
    return React.createElement(Component, { ...(rest as P), ref } as P);
  });
  Wrapped.displayName = `Animated(${Component.displayName ?? Component.name ?? 'Component'})`;
  return Wrapped as unknown as React.ComponentType<P & AnimatedExtraProps>;
}

const AnimatedView = createAnimatedComponent<ViewProps>(View);
const AnimatedText = createAnimatedComponent<TextProps>(Text);
const AnimatedScrollView = createAnimatedComponent<ScrollViewProps>(ScrollView);
const AnimatedFlatList = createAnimatedComponent<FlatListProps<unknown>>(
  FlatList as unknown as React.ComponentType<FlatListProps<unknown>>,
);

const Animated = {
  View: AnimatedView,
  Text: AnimatedText,
  ScrollView: AnimatedScrollView,
  FlatList: AnimatedFlatList,
  createAnimatedComponent,
};

export default Animated;
