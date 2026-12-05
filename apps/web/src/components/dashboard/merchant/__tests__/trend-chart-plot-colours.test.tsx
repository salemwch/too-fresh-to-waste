import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';

import TrendChartPlot, { type ChartPoint } from '../trend-chart-plot';

/**
 * The sales curve takes its colours from the `--primary` token, as every
 * class on the card around it does, not from a hex copy of it (DESIGN.md hard
 * rule 4, owner 2026-12-04). Recharts takes colours as SVG props, so the mock
 * below hands each colour prop to a data attribute to read.
 */
jest.mock('recharts', () => {
  const colours = (props: Record<string, unknown>) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(props).filter(([key]) =>
          ['stroke', 'fill', 'stopColor', 'tick', 'cursor'].includes(key),
        ),
      ),
    );
  const part = (name: string) => {
    function Part({
      children,
      ...props
    }: Record<string, unknown> & { children?: React.ReactNode }) {
      return (
        <g data-testid={name} data-colours={colours(props)}>
          {children}
        </g>
      );
    }
    Part.displayName = name;
    return Part;
  };
  return {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <svg>{children}</svg>,
    AreaChart: part('chart'),
    Area: part('area'),
    XAxis: part('x-axis'),
    YAxis: () => null,
    // Draws the tooltip it is given, as hovering the peak would.
    Tooltip: ({
      content,
      ...props
    }: Record<string, unknown> & { content: React.ReactElement<Record<string, unknown>> }) => {
      const Tip = part('tooltip');
      return (
        <Tip {...props}>
          <foreignObject>
            {jest
              .requireActual<typeof import('react')>('react')
              .cloneElement(content, { active: true, payload: [{ payload: mockPeak }] })}
          </foreignObject>
        </Tip>
      );
    },
    ReferenceDot: part('peak'),
  };
});

const POINTS: ChartPoint[] = [
  { label: 'Mon', earned: 12, bags: 3 },
  { label: 'Tue', earned: 30, bags: 6 },
];
const PEAK = POINTS[1] as ChartPoint;
const mockPeak = PEAK;
/** A Tailwind class with an arbitrary value, `px-[16px]` or `bg-x/[0.08]`. */
const ARBITRARY = /\S+?[-/]\[[^\]]+\]/gu;

const root = document.documentElement;
afterEach(() => {
  root.style.removeProperty('--primary');
  root.style.removeProperty('--accent');
});

function renderPlot() {
  const { container } = render(
    <NextIntlClientProvider locale='en' messages={en}>
      <TrendChartPlot chartData={POINTS} peak={PEAK} locale='en' />
    </NextIntlClientProvider>,
  );
  return container;
}

const colours = (testId: string) =>
  JSON.parse(screen.getByTestId(testId).getAttribute('data-colours') ?? '{}') as Record<
    string,
    unknown
  >;

describe('the sales curve colours', () => {
  it('draws the line, its fill, the axis and the cursor in the primary token', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    const container = renderPlot();

    expect(colours('area')['stroke']).toBe('hsl(186, 41%, 20%)');
    expect(colours('x-axis')['tick']).toEqual({ fill: 'hsla(186, 41%, 20%, 0.6)', fontSize: 12 });
    expect(colours('tooltip')['cursor']).toEqual({
      stroke: 'hsla(186, 41%, 20%, 0.2)',
      strokeDasharray: '4 4',
    });
    const stops = [...container.querySelectorAll('stop')].map(stop =>
      stop.getAttribute('stop-color'),
    );
    expect(stops).toEqual(['hsl(186, 41%, 20%)', 'hsl(186, 41%, 20%)']);
  });

  it('follows the token in the dark theme, where --primary is lighter', () => {
    root.style.setProperty('--primary', '186 40% 52%');
    renderPlot();

    expect(colours('area')['stroke']).toBe('hsl(186, 40%, 52%)');
  });

  it('marks the peak in the accent token, the coral DESIGN.md keeps for marks', () => {
    root.style.setProperty('--accent', '4 90% 62%');
    renderPlot();

    expect(colours('peak')['fill']).toBe('hsl(4, 90%, 62%)');
  });

  it('sizes the tooltip with DESIGN.md tokens, no arbitrary values', () => {
    const container = renderPlot();

    expect(screen.getByText('Tue')).toBeInTheDocument();
    const classes = [...container.querySelectorAll('[class]')].map(
      n => n.getAttribute('class') ?? '',
    );
    expect(classes.flatMap(name => name.match(ARBITRARY) ?? [])).toEqual([]);
  });

  it('carries no copy of the brand teal or coral', () => {
    root.style.setProperty('--primary', '186 41% 20%');
    const container = renderPlot();

    expect(container.innerHTML).not.toMatch(/1e4448|30,\s*68,\s*72|ff7973/iu);
  });
});
