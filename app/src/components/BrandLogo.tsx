import React from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { cn } from '~/lib/utils';

export function BrandLogoMark({
  size = 'md',
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const px = size === 'sm' ? 32 : size === 'lg' ? 48 : 38;
  return (
    <View
      className={cn('overflow-hidden rounded-[11px] shadow-sm', className)}
      style={{ width: px, height: px }}
    >
      <Svg width={px} height={px} viewBox="0 0 64 64" fill="none">
        <Defs>
          <LinearGradient id="qcardLogoBg" x1="8" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
            <Stop offset="0%" stopColor="#0ea5e9" />
            <Stop offset="100%" stopColor="#0269a4" />
          </LinearGradient>
        </Defs>
        <Rect width="64" height="64" rx="16" fill="url(#qcardLogoBg)" />
        <Rect x="16" y="13" width="32" height="38" rx="7" stroke="#ffffff" strokeWidth="4.2" fill="none" />
        <Path d="M35 39 L47 50" stroke="#ffffff" strokeWidth="4.8" strokeLinecap="round" />
        <Path
          d="M32 23 L34.2 28.8 L40 31 L34.2 33.2 L32 39 L29.8 33.2 L24 31 L29.8 28.8 Z"
          fill="#ffffff"
        />
      </Svg>
    </View>
  );
}
