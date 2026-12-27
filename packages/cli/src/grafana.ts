const source = { type: 'prometheus', uid: '${DS_PROMETHEUS}' };
const amber = '#FFB224';
const vermilion = '#FF5C39';
const stone = '#A59E92';

type Place = { x: number; y: number; w: number; h: number };
type Target = { expr: string; legendFormat?: string; instant?: boolean; format?: string };

const fixed = (color: string) => ({ mode: 'fixed', fixedColor: color });

function panel(
  id: number,
  type: string,
  title: string,
  gridPos: Place,
  targets: Target[],
  rest: object,
) {
  return {
    id,
    type,
    title,
    gridPos,
    datasource: source,
    targets: targets.map((target, index) => ({
      datasource: source,
      refId: String.fromCharCode(65 + index),
      ...target,
    })),
    ...rest,
  };
}

// An instant query shows a number after the first reading, however long the period on screen is.
const stat = (
  id: number,
  title: string,
  x: number,
  expr: string,
  color: string,
  unit: string,
  w = 5,
) =>
  panel(id, 'stat', title, { x, y: 0, w, h: 5 }, [{ expr, instant: true }], {
    fieldConfig: {
      defaults: { unit, decimals: unit === 'currencyUSD' ? 2 : 0, color: fixed(color) },
      overrides: [],
    },
    options: {
      colorMode: 'value',
      graphMode: 'none',
      justifyMode: 'auto',
      reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
    },
  });

const named = (name: string, color: string) => ({
  matcher: { id: 'byName', options: name },
  properties: [{ id: 'color', value: fixed(color) }],
});

/** A dashboard to import in Grafana. On import, Grafana asks which Prometheus to use. */
export const dashboard = {
  __inputs: [
    {
      name: 'DS_PROMETHEUS',
      label: 'Prometheus',
      type: 'datasource',
      pluginId: 'prometheus',
      pluginName: 'Prometheus',
    },
  ],
  title: 'Revfloor: what each user leaves you',
  uid: 'revfloor',
  tags: ['revfloor'],
  schemaVersion: 39,
  editable: true,
  time: { from: 'now-7d', to: 'now' },
  refresh: '5m',
  panels: [
    stat(1, 'You keep, 30 days', 0, 'revfloor_left_dollars', amber, 'currencyUSD'),
    stat(2, 'AI, 30 days', 5, 'revfloor_ai_cost_dollars', stone, 'currencyUSD'),
    stat(3, 'You lose, 30 days', 10, 'revfloor_lost_dollars', vermilion, 'currencyUSD'),
    stat(4, 'Users you lose money on', 15, 'revfloor_users{state="losing"}', vermilion, 'none'),
    stat(7, 'Pay but use no AI', 20, 'revfloor_paying_users_without_ai', stone, 'none', 4),
    panel(
      5,
      'timeseries',
      'You keep and AI, over 30 days',
      { x: 0, y: 5, w: 14, h: 11 },
      [
        { expr: 'revfloor_left_dollars', legendFormat: 'You keep' },
        { expr: 'revfloor_ai_cost_dollars', legendFormat: 'AI' },
      ],
      {
        fieldConfig: {
          defaults: { unit: 'currencyUSD', min: 0, custom: { lineWidth: 2, fillOpacity: 10 } },
          overrides: [named('You keep', amber), named('AI', stone)],
        },
        options: {
          legend: { displayMode: 'list', placement: 'bottom' },
          tooltip: { mode: 'multi' },
        },
      },
    ),
    panel(
      6,
      'bargauge',
      'What you lose on each user',
      { x: 14, y: 5, w: 10, h: 11 },
      [
        {
          expr: 'sort_desc(topk(10, -revfloor_user_left_dollars))',
          legendFormat: '{{user}}{{customer}}',
          instant: true,
        },
      ],
      {
        fieldConfig: {
          defaults: {
            // Grafana hides the name when there is only one bar, unless it is set here.
            displayName: '${__series.name}',
            unit: 'currencyUSD',
            decimals: 2,
            min: 0,
            color: fixed(vermilion),
          },
          overrides: [],
        },
        options: {
          displayMode: 'basic',
          orientation: 'horizontal',
          showUnfilled: false,
          reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
        },
      },
    ),
  ],
};
