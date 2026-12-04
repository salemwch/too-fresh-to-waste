'use client';

import { useLocale } from 'next-intl';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { formatMoney, MISSING_COUNT } from '@/lib/format';

import type { Series, TrendPoint } from './admin-trend-chart';

interface AdminTrendChartPlotProps {
  chartData: TrendPoint[];
  series: Series;
  title: string;
}

/**
 * The Recharts half of `AdminTrendChart`, in its own module so recharts
 * downloads only when a chart with data is on screen. `admin-trend-chart.tsx`
 * loads it through `next/dynamic`; nothing else should import it directly.
 */
export default function AdminTrendChartPlot({
  chartData,
  series,
  title,
}: AdminTrendChartPlotProps) {
  const locale = useLocale();

  const formatValue = (value: number): string =>
    series === 'revenue' ? formatMoney(locale, value) : new Intl.NumberFormat(locale).format(value);

  return (
    <ResponsiveContainer width='100%' height='100%'>
      <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={`adminTrend-${series}`} x1='0' y1='0' x2='0' y2='1'>
            {/* Brand teal, via the CSS variable rather than a literal, so
                it follows the theme instead of pinning a hex. */}
            <stop offset='0%' stopColor='hsl(var(--primary))' stopOpacity={0.24} />
            <stop offset='100%' stopColor='hsl(var(--primary))' stopOpacity={0} />
          </linearGradient>
        </defs>

        <CartesianGrid strokeDasharray='3 3' stroke='hsl(var(--border))' vertical={false} />

        <XAxis
          dataKey='date'
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
          // Day and month only: a full ISO date per tick is unreadable at
          // this width and forces recharts to drop most of them anyway.
          tickFormatter={(value: string) =>
            new Date(value).toLocaleDateString(locale, { day: 'numeric', month: 'short' })
          }
          minTickGap={24}
        />

        <YAxis
          tickLine={false}
          axisLine={false}
          width={48}
          tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
          tickFormatter={(value: number) =>
            value >= 1000 ? `${(value / 1000).toFixed(0)}k` : String(value)
          }
        />

        <Tooltip
          cursor={{ stroke: 'hsl(var(--border))' }}
          contentStyle={{
            borderRadius: 12,
            border: '1px solid hsl(var(--border))',
            background: 'hsl(var(--card))',
            fontSize: 12,
          }}
          /*
           * Recharts types both callbacks loosely - `labelFormatter`
           * receives `ReactNode` and `formatter` receives
           * `ValueType | undefined`. Narrowing here rather than casting:
           * a tooltip on a gap in the series really can arrive with no
           * value, and formatting `undefined` would print "NaN TND".
           */
          labelFormatter={label =>
            typeof label === 'string' || typeof label === 'number'
              ? new Date(label).toLocaleDateString(locale, {
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                })
              : ''
          }
          formatter={value => [
            typeof value === 'number' ? formatValue(value) : MISSING_COUNT,
            title,
          ]}
        />

        <Area
          type='monotone'
          dataKey={series}
          stroke='hsl(var(--primary))'
          strokeWidth={2}
          fill={`url(#adminTrend-${series})`}
          // The dashboard polls; animating on every refetch is a flicker.
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
