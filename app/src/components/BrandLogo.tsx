import React, { useId } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { cn } from '~/lib/utils';

export function BrandLogoMark({
  size = 'md',
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const px = size === 'sm' ? 32 : size === 'lg' ? 56 : 36;
  const uid = useId().replace(/:/g, '');
  const tileId = `qcard-tile-${uid}`;
  const backId = `qcard-back-${uid}`;
  const qId = `qcard-q-${uid}`;

  return (
    <View
      className={cn('shrink-0 overflow-hidden', className)}
      style={{ width: px, height: px, borderRadius: Math.round(px * 0.23) }}
    >
      <Svg width={px} height={px} viewBox="0 0 512 512" fill="none">
        <Defs>
          <LinearGradient id={tileId} x1="48" y1="32" x2="464" y2="480" gradientUnits="userSpaceOnUse">
            <Stop offset="0%" stopColor="#0ea5e9" />
            <Stop offset="52%" stopColor="#0284c7" />
            <Stop offset="100%" stopColor="#075985" />
          </LinearGradient>
          <LinearGradient id={backId} x1="180" y1="90" x2="410" y2="390" gradientUnits="userSpaceOnUse">
            <Stop offset="0%" stopColor="#e0f2fe" stopOpacity="0.48" />
            <Stop offset="100%" stopColor="#bae6fd" stopOpacity="0.22" />
          </LinearGradient>
          <LinearGradient id={qId} x1="168" y1="186" x2="322" y2="348" gradientUnits="userSpaceOnUse">
            <Stop offset="0%" stopColor="#0284c7" />
            <Stop offset="100%" stopColor="#0c4a6e" />
          </LinearGradient>
        </Defs>

        <Rect width="512" height="512" rx="116" fill={`url(#${tileId})`} />
        <Rect
          x="10"
          y="10"
          width="492"
          height="492"
          rx="108"
          stroke="#ffffff"
          strokeOpacity="0.18"
          strokeWidth="4"
        />

        <G rotation={11} originX={278} originY={258}>
          <Rect
            x="162"
            y="104"
            width="232"
            height="272"
            rx="40"
            fill={`url(#${backId})`}
            stroke="#ffffff"
            strokeOpacity="0.34"
            strokeWidth="6"
          />
        </G>

        <Rect x="116" y="128" width="248" height="284" rx="44" fill="#ffffff" />

        <Circle cx="236" cy="264" r="62" stroke={`url(#${qId})`} strokeWidth="34" />
        <Path
          d="M278 306 L318 346"
          stroke={`url(#${qId})`}
          strokeWidth="34"
          strokeLinecap="round"
        />
      </Svg>
    </View>
  );
}
