import * as React from 'react'
import { cn } from '@/lib/utils'

interface BrandLogoMarkProps {
  className?: string
  size?: 'sm' | 'md' | 'lg'
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoMarkProps['size']>, string> = {
  sm: 'h-8 w-8',
  md: 'h-9 w-9',
  lg: 'h-14 w-14',
}

/**
 * Vector QCard brand emblem combining a stacked flashcard deck, geometric Q, and AI spark.
 */
export function BrandLogoMark({ className, size = 'md' }: BrandLogoMarkProps) {
  const uid = React.useId().replace(/:/g, '')
  const tileId = `qcard-tile-${uid}`
  const backId = `qcard-back-${uid}`
  const qId = `qcard-q-${uid}`

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className={cn(SIZE_CLASSES[size], 'shrink-0 select-none', className)}
    >
      <defs>
        <linearGradient id={tileId} x1="48" y1="32" x2="464" y2="480" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0ea5e9" />
          <stop offset="52%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#075985" />
        </linearGradient>
        <linearGradient id={backId} x1="180" y1="90" x2="410" y2="390" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#bae6fd" stopOpacity="0.22" />
        </linearGradient>
        <linearGradient id={qId} x1="168" y1="186" x2="322" y2="348" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#0c4a6e" />
        </linearGradient>
      </defs>

      <rect width="512" height="512" rx="116" fill={`url(#${tileId})`} />
      <rect x="10" y="10" width="492" height="492" rx="108" stroke="#ffffff" strokeOpacity="0.18" strokeWidth="4" />

      <g transform="rotate(11 278 258)">
        <rect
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
      </g>

      <rect x="116" y="128" width="248" height="284" rx="44" fill="#ffffff" />

      <circle cx="236" cy="264" r="62" stroke={`url(#${qId})`} strokeWidth="34" />
      <path d="M278 306 L318 346" stroke={`url(#${qId})`} strokeWidth="34" strokeLinecap="round" />

      <path
        d="M388 82 L397 109 L424 118 L397 127 L388 154 L379 127 L352 118 L379 109 Z"
        fill="#ffffff"
      />
    </svg>
  )
}
