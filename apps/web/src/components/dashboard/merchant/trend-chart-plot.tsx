'use client';

import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceDot,
} from 'recharts';
import { useTranslations } from 'next-intl';

import { formatMoney } from '@/lib/format';
import { tokenColor } from '@/lib/token-color';

export interface ChartPoint {
  label: string;
  earned: number;
  bags: number;
}

interface TrendChartPlotProps {
  chartData: ChartPoint[];
  peak: ChartPoint;
  locale: string;
}

function CustomTooltip({
  active,
  payload,
  locale,
  bagsUnit,
  peakLabel,
  isPeak,
}: {
  active?: boolean;
  payload?: Array<{ payload: ChartPoint }>;
  locale: string;
  bagsUnit: string;
  peakLabel: string;
  isPeak: (point: ChartPoint) => boolean;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className='glass rounded-xl px-md py-md shadow-elegant'>
      <div className='text-xs uppercase tracking-wider text-primary-500/60'>{point.label}</div>
      <div className='font-display text-xl text-primary-500'>
        {formatMoney(locale, point.earned, 'TND')}
      </div>
      <div className='mt-xxs text-sm text-primary-500/60'>
        {point.bags} {bagsUnit}
      </div>
      {isPeak(point) && point.earned > 0 && (
        <div className='mt-xs text-sm font-medium text-brand-green'>{peakLabel}</div>
      )}
    </div>
  );
}

/**
 * The Recharts half of `TrendChart`, in its own module so recharts (~197 KB)
 * downloads only when a chart with data is on screen. `trend-chart.tsx` loads
 * it through `next/dynamic`; nothing else should import it directly.
 */
export default function TrendChartPlot({ chartData, peak, locale }: TrendChartPlotProps) {
  const t = useTranslations('dashboard.trendChart');
  // Recharts takes colours as SVG props, not classes: the primary token, read
  // from the page so the curve follows the theme the card around it does.
  const line = tokenColor('primary');
  const peakMark = tokenColor('accent');

  return (
    <ResponsiveContainer width='100%' height='100%'>
      <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id='areaFill' x1='0' y1='0' x2='0' y2='1'>
            <stop offset='0%' stopColor={line} stopOpacity={0.45} />
            <stop offset='100%' stopColor={line} stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis
          dataKey='label'
          tickLine={false}
          axisLine={false}
          tick={{ fill: tokenColor('primary', 0.6), fontSize: 12 }}
        />
        <YAxis hide />
        <Tooltip
          content={
            <CustomTooltip
              locale={locale}
              bagsUnit={t('bagsUnit')}
              peakLabel={t('peakLabel')}
              isPeak={point => point === peak}
            />
          }
          cursor={{ stroke: tokenColor('primary', 0.2), strokeDasharray: '4 4' }}
        />
        <Area
          type='monotone'
          dataKey='earned'
          // No token yet (no document): Recharts keeps its own stroke.
          {...(line === undefined ? {} : { stroke: line })}
          strokeWidth={2.5}
          fill='url(#areaFill)'
        />
        {peak.earned > 0 && (
          <ReferenceDot
            x={peak.label}
            y={peak.earned}
            r={6}
            // The accent token: DESIGN.md keeps coral for marks like this one.
            {...(peakMark === undefined ? {} : { fill: peakMark })}
            stroke='white'
            strokeWidth={2}
          />
        )}
      </AreaChart>
    </ResponsiveContainer>
  );
}
