import React from 'react';
import { View, type ViewProps } from 'react-native';

export interface SvgProps extends ViewProps {
  width?: number | string;
  height?: number | string;
  viewBox?: string;
}

export interface PathProps {
  d?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
}

export const Path: React.FC<PathProps> = () => null;

export const Svg: React.FC<SvgProps> = ({ width, height, style, children, ...rest }) => {
  const numericWidth = typeof width === 'number' ? width : 180;
  const numericHeight = typeof height === 'number' ? height : 180;

  const childArray = React.Children.toArray(children) as React.ReactElement<PathProps>[];
  const primaryColor =
    childArray.find((c) => c?.props?.opacity === 1 || c?.props?.opacity === undefined)?.props
      ?.fill ?? '#0F172A';

  return (
    <View
      style={[
        {
          width: numericWidth,
          height: numericHeight,
          borderRadius: numericWidth / 2,
          borderWidth: 28,
          borderColor: primaryColor,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
      {...rest}
    />
  );
};

export default Svg;
